package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.ModuleSettings;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs.Kind;
import com.rincoltech.bms.retail.catalogue.PriceFloorCheckLimiter;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailPricing;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Product;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.Item;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.PriceList;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.TypedPrice;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.WholesaleCheck;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.WholesaleCheckRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.WholesaleCheckResult;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.WholesalePricesRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListRepository.Judged;
import com.rincoltech.bms.retail.catalogue.internal.PriceListRepository.Range;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** {@link WholesalePrices} on the price list tables (issue #1613, ADR-243). */
@Service
class WholesalePriceService implements WholesalePrices {

    static final String MANAGE = "retail.pricelist.manage";

    private final PriceListService lists;
    private final PriceListRepository repo;
    private final CatalogueRepository catalogue;
    private final NewRecordRefs refs;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final ModuleSettings settings;
    private final Idempotency idempotency;
    private final PriceFloorCheckLimiter checks;

    /** A list that is not made yet, or not known to the server: like any list it has no set of bands until it is given one (issue #1787). */
    private static final UUID NOT_MADE = new UUID(0, 0);

    WholesalePriceService(
            PriceListService lists,
            PriceListRepository repo,
            CatalogueRepository catalogue,
            NewRecordRefs refs,
            CurrentTenant tenant,
            BusinessClock clock,
            ModuleSettings settings,
            Idempotency idempotency,
            PriceFloorCheckLimiter checks) {
        this.lists = lists;
        this.repo = repo;
        this.catalogue = catalogue;
        this.refs = refs;
        this.tenant = tenant;
        this.clock = clock;
        this.settings = settings;
        this.idempotency = idempotency;
        this.checks = checks;
    }

    private LocalDate today() {
        return clock.today(tenant.profile().timezone());
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Target open(UUID listId, UUID listRef) {
        if (!CurrentPrincipal.require().hasPermission(MANAGE)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Setting a wholesale price needs the permission to manage price lists.");
        }
        if (!Boolean.TRUE.equals(settings.group("retail").get(RetailPricing.PRICE_LISTS_CAPABILITY))) {
            throw ApiException.rule("capability_not_enabled", "Price lists are not switched on for your business.");
        }
        UUID made = listId != null || listRef == null
                ? null
                : refs.lock(Kind.PRICE_LIST, listRef).orElse(null);
        PriceList list = repo.lockList(
                        listId != null ? listId : made != null ? made : unnamed(listRef != null), today())
                .filter(PriceList::active)
                .orElseThrow(WholesalePriceService::choose);
        if (listId == null && listRef != null && made == null) {
            refs.keep(Kind.PRICE_LIST, listRef, list.id());
        }
        return new Target(list.id(), list.name());
    }

    /** The list Wholesale of a business with no list, made when it is first opened on Price lists; as {@link #open}. */
    @Transactional
    PriceList openDefault() {
        return repo.list(open(null, null).listId(), today()).orElseThrow();
    }

    /**
     * The wholesale prices changed on the item's own page (issue #1628), under the caller's Idempotency-Key: the rules of
     * {@link #open} and {@link #save}, and nothing else of the item is touched.
     */
    @Transactional
    Outcome<Saved> setPrices(String key, UUID productId, WholesalePricesRequest r) {
        lists.requireCapability();
        List<FieldProblem> problems = new ArrayList<>();
        WholesalePrices.check("wholesale_prices", r.wholesalePrices(), problems);
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        return idempotency.once(
                key, "PUT", "/api/v1/retail/products/" + productId + "/wholesale-prices", r, Saved.class, () -> {
                    Target target = open(r.wholesaleListId(), r.wholesaleListRef());
                    if (catalogue.find(productId).isEmpty()) {
                        throw ApiException.notFound();
                    }
                    return save(
                            target,
                            List.of(new ItemPrices("wholesale_prices", productId, r.wholesalePrices())),
                            today(),
                            null);
                });
    }

    /**
     * Whether each price typed would be too low once saved (issue #1628): the rule of the mark a saved price carries, asked
     * before the save. Yes or no to anyone who sets list prices, as Sell answers; the lowest price to a reader of profit.
     * A cost in the request counts only from them too, or the minimum profit could be read off the answers: from anyone else
     * it is answered with nothing, since the cost of before would judge the wrong delivery. Each check counts in the same
     * budget as the one on Sell, for whoever may set list prices but not see profit can still feel a cost out by asking.
     */
    @Transactional(readOnly = true)
    WholesaleCheckResult judge(WholesaleCheckRequest r) {
        lists.requireCapability();
        checks.require();
        Product product =
                r.productId() == null ? null : catalogue.find(r.productId()).orElseThrow(ApiException::notFound);
        boolean mayReadCost = CatalogueService.mayReadCost();
        if (r.costMinor() != null && !mayReadCost) {
            return new WholesaleCheckResult(List.of());
        }
        if (r.costMinor() == null && product == null) {
            throw problem("cost_minor", "required", "Send the buying price of an item that is not saved yet.");
        }
        long cost = r.costMinor() != null ? r.costMinor() : product.costMinor();
        UUID category = product == null ? r.categoryId() : product.categoryId();
        UUID list = r.priceListId() == null ? NOT_MADE : r.priceListId();
        String rule = repo.hasOwnMinimum(list) ? "minimum_profit" : "at_cost";
        List<WholesaleCheck> said = new ArrayList<>();
        for (TypedPrice p : r.prices()) {
            BigDecimal factor = p.factor() == null ? BigDecimal.ONE : p.factor();
            Judged j = repo.judge(p.priceMinor(), factor, cost, category, list);
            BigDecimal lowest = j.lowestMinor();
            said.add(new WholesaleCheck(
                    !j.below(),
                    lowest == null ? "above_cost" : rule,
                    // No price we keep is enough for a package this large: too low, and its lowest price is not said.
                    j.below() && mayReadCost && lowest != null && !tooLarge(lowest) ? lowest.longValueExact() : null));
        }
        return new WholesaleCheckResult(said);
    }

    private static boolean tooLarge(BigDecimal minor) {
        return minor.compareTo(BigDecimal.valueOf(RetailCatalogue.MAX_AMOUNT_MINOR)) > 0;
    }

    /**
     * The list of a request that names none. A business with no list at all, on or off, gets Wholesale here; one that has
     * lists gets nothing new: its list named Wholesale when that is on, else the only one that is on, else the person
     * chooses. A list switched off is never switched on. {@code asWholesale}: a phone showed the prices as going in Wholesale, so
     * no list of another name takes them.
     */
    private UUID unnamed(boolean asWholesale) {
        if (repo.lists(today()).isEmpty()) {
            UUID id = UUID.randomUUID();
            if (repo.insertListIfNew(
                    id,
                    LIST_NAME,
                    tenant.profile().currency(),
                    CurrentPrincipal.require().userId())) {
                lists.auditCreated(id, LIST_NAME, false, true);
                return id;
            }
        }
        List<PriceList> on =
                repo.lists(today()).stream().filter(PriceList::active).toList();
        return on.stream()
                .filter(l -> LIST_NAME.equalsIgnoreCase(l.name()))
                .findFirst()
                .or(() -> on.size() == 1 && !asWholesale ? Optional.of(on.getFirst()) : Optional.empty())
                .map(PriceList::id)
                .orElseThrow(WholesalePriceService::choose);
    }

    private static ApiException choose() {
        return ApiException.validation(List.of(new FieldProblem(
                "wholesale_list_id",
                "unknown_price_list",
                "Choose a price list that is switched on for the wholesale prices.")));
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Saved save(Target target, List<ItemPrices> items, LocalDate today, Instant madeAt) {
        Set<List<UUID>> seen = new HashSet<>();
        List<SavedPrice> saved = new ArrayList<>();
        for (ItemPrices item : items) {
            Product product = catalogue
                    .find(item.productId())
                    .orElseThrow(() -> problem(item.field(), "unknown_product", "No such item."));
            if (!product.currency().equals(tenant.profile().currency())) {
                throw problem(item.field(), "currency_mismatch", "The item is priced in " + product.currency() + ".");
            }
            for (int i = 0; i < item.prices().size(); i++) {
                Price price = item.prices().get(i);
                String field = item.field() + "[" + i + "]";
                // Judged on the unit itself: left out or by its id, and on any line of the item, it is one unit.
                UUID unitId = price.unitId() == null ? product.unitId() : refs.resolved(Kind.UNIT, price.unitId());
                if (!seen.add(List.of(product.id(), unitId))) {
                    throw problem(
                            field + ".unit_id", "duplicate", "Name each unit of " + product.description() + " once.");
                }
                saved.add(set(target, product, unitId, price, field, today, madeAt));
            }
        }
        return new Saved(target.listId(), target.name(), saved);
    }

    private SavedPrice set(
            Target target, Product product, UUID unitId, Price price, String field, LocalDate today, Instant madeAt) {
        boolean clear = Boolean.TRUE.equals(price.clear());
        if (!clear && !lists.soldIn(product, unitId)) {
            throw problem(
                    field + ".unit_id",
                    "unknown_pack_unit",
                    product.description() + " is not sold in that package, so it has no wholesale price.");
        }
        List<Range> now = repo.overlapping(target.listId(), product.id(), unitId, BigDecimal.ZERO, today, null);
        Range open = now.isEmpty() ? null : now.getFirst();
        if (madeAt != null && repo.decidedAfter(target.listId(), product.id(), unitId, madeAt)) {
            // Set or taken off by someone since this was typed with no network: the newer decision stays.
            Item stays = open == null || open.validFrom().isAfter(today) ? null : lists.shown(open.id());
            return new SavedPrice(
                    product.id(),
                    product.description(),
                    unitId,
                    unitName(product, unitId, field),
                    stays == null ? null : stays.priceMinor(),
                    stays == null ? null : stays.belowCost(),
                    stays == null ? null : stays.lowestPriceMinor(),
                    true);
        }
        // One whose last day is today is over anyway, so it gives way; any other date was planned on Price lists.
        if (open != null
                && (now.size() > 1
                        || open.validTo() != null && open.validTo().isAfter(today)
                        || open.validFrom().isAfter(today))) {
            // A price with dates was planned on Price lists: neither this save nor a clear guesses what becomes of it.
            throw problem(
                    field + ".price_minor",
                    "price_item_dated",
                    "The wholesale price of " + product.description() + " has dates. Change it on Price lists.");
        }
        String unit = unitName(product, unitId, field);
        if (clear) {
            if (open != null) {
                // The day before today, so it stops counting now; a price that started today is left with no day at
                // all.
                lists.close(open.id(), today.minusDays(1), madeAt);
            }
            return new SavedPrice(product.id(), product.description(), unitId, unit, null, null, null, null);
        }
        Item item = open == null ? null : lists.shown(open.id());
        if (item == null || item.priceMinor() != price.priceMinor() || item.validTo() != null) {
            item = lists.insert(
                    target.listId(),
                    product.id(),
                    unitId,
                    BigDecimal.ZERO,
                    price.priceMinor(),
                    today,
                    null,
                    open,
                    madeAt);
        }
        return new SavedPrice(
                product.id(),
                product.description(),
                unitId,
                unit,
                item.priceMinor(),
                item.belowCost(),
                item.lowestPriceMinor(),
                null);
    }

    private String unitName(Product product, UUID unitId, String field) {
        return unitId.equals(product.unitId())
                ? product.unit()
                : catalogue
                        .pack(product.id(), unitId)
                        .map(CatalogueApi.Pack::unit)
                        .orElseThrow(() -> problem(
                                field + ".unit_id",
                                "unknown_pack_unit",
                                product.description() + " is not sold in that package, so it has no wholesale price."));
    }

    private static ApiException problem(String field, String code, String message) {
        return ApiException.validation(List.of(new FieldProblem(field, code, message)));
    }
}
