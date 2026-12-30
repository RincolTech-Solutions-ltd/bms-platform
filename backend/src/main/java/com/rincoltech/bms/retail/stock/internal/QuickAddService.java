package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.ImportedStock;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.NewItem;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.ProductSnapshot;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.QuickAddPurchase;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBooks.Leg;
import com.rincoltech.bms.retail.stock.RetailBooks.Posting;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.StockLedger;
import com.rincoltech.bms.retail.stock.StockLedger.Movement;
import com.rincoltech.bms.retail.stock.internal.StockApi.QuickAdd;
import com.rincoltech.bms.retail.stock.internal.StockApi.QuickAddRequest;
import com.rincoltech.bms.retail.stock.internal.StockApi.ShopAdded;
import com.rincoltech.bms.retail.stock.internal.StockApi.ShopShare;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Quick add (issue #632, ADR-101): a shop owner needed nine steps on four screens to add one item and its stock. One request makes
 * the item through the catalogue's own rules (the code from the category, the name check, General and Piece made when missing)
 * and adds the quantity typed to the item's stock at the branch, in one transaction. The stock goes in as one {@code opening}
 * movement of its own source type, at the branch's average (for a new item, the buying price typed), and posts to inventory
 * against opening balance equity, as the import's opening stock does: starting stock is never profit and never lost or damaged
 * stock, and no other item is touched. An item already in the list (chosen instead of a duplicate) only gets the quantity added.
 * Goods just bought and paid from the branch's cash or mobile money (issue #646) are instead one purchase, recorded by
 * purchasing as Buy stock records it, so the cash goes down and nothing posts to opening balance equity.
 */
@Service
class QuickAddService {

    static final String PATH = "/api/v1/retail/quick-add";
    static final String COUNT = "retail.stocktake.commit";
    static final String BUY = "retail.purchase.create";
    static final String PROFIT = "retail.profit.read";
    static final String SOURCE = "retail.quick_add";
    static final String NOTE = "Quick add";
    /** Issue #870: the words on the movement and the journal entry of stock added by Import items. */
    static final String IMPORT_NOTE = "Import items";

    private final RetailCatalogue catalogue;
    private final StockLedger ledger;
    private final RetailBooks books;
    private final QuickAddPurchase purchases;
    private final RetailBranchContext branches;
    private final Idempotency idempotency;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    private final EntryDates entryDates;
    private final WholesalePrices wholesale;

    QuickAddService(
            RetailCatalogue catalogue,
            StockLedger ledger,
            RetailBooks books,
            QuickAddPurchase purchases,
            RetailBranchContext branches,
            Idempotency idempotency,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            EntryDates entryDates,
            WholesalePrices wholesale) {
        this.wholesale = wholesale;
        this.entryDates = entryDates;
        this.catalogue = catalogue;
        this.ledger = ledger;
        this.books = books;
        this.purchases = purchases;
        this.branches = branches;
        this.idempotency = idempotency;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
    }

    @Transactional
    Outcome<QuickAdd> add(String idempotencyKey, QuickAddRequest r) {
        // The key covers the request without its offline block (issue #1055, ADR-153), so an online request whose
        // answer was
        // lost, sent again from the phone with when it was made, is the same Quick add.
        return idempotency.onceForGood(
                idempotencyKey,
                "POST",
                PATH,
                r.forKey(),
                QuickAdd.class,
                Kept.record(QuickAdd::productId, this::addedBefore),
                () -> addNow(r));
    }

    /**
     * Issue #1740 (ADR-249): a Quick add recorded earlier, answered with its item as it is now. Its temporary id alone kept the
     * item from being made twice, not its stock from being added twice. No quantity is named, as nothing is added.
     */
    private QuickAdd addedBefore(UUID productId) {
        ProductSnapshot item = catalogue.find(productId).orElseThrow(ApiException::notFound);
        return new QuickAdd(
                item.id(),
                item.code(),
                item.description(),
                item.unit(),
                false,
                false,
                false,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    private QuickAdd addNow(QuickAddRequest r) {
        List<FieldProblem> problems = new ArrayList<>();
        // Issue #1161 (ADR-174): the item split across shops, sent as shops instead of qty and branch_id.
        boolean split = r.shops() != null;
        List<ShopShare> shares =
                split ? r.shops().stream().filter(s -> s.qty().signum() > 0).toList() : List.of();
        if (split) {
            if (r.qty() != null || r.branchId() != null) {
                problems.add(new FieldProblem("shops", "invalid", "Send the shops instead of qty and branch_id."));
            }
            if (r.shops().stream().map(ShopShare::branchId).distinct().count()
                    != r.shops().size()) {
                problems.add(new FieldProblem("shops", "duplicate", "Name each shop once."));
            }
            if (shares.isEmpty()) {
                problems.add(new FieldProblem("shops", "required", "Type how many go to at least one shop."));
            }
            // Money and several shops leave a till only online, and so does stock split across shops (ADR-153).
            if (r.offline() != null) {
                problems.add(new FieldProblem("shops", "offline_shops", "Stock for several shops needs the internet."));
            }
        }
        if (r.productId() == null) {
            if (r.description() == null || r.description().isBlank()) {
                problems.add(new FieldProblem("description", "required", "Type the item's name."));
            }
            if (r.sellMinor() == null) {
                problems.add(new FieldProblem("sell_minor", "required", "Type the selling price."));
            }
        } else if (!split && (r.qty() == null || r.qty().signum() <= 0)) {
            problems.add(new FieldProblem("qty", "required", "Type how many you are adding, more than 0."));
        }
        boolean paid = r.paidFrom() != null;
        // Issue #1161 (ADR-174): the one marker of an add kept on a phone before every add needed its buying price,
        // used here and by the catalogue that makes the item.
        boolean keptBeforeCostRule = RetailCatalogue.keptBeforeCostRule(
                r.offline() != null, r.offline() == null ? null : r.offline().rules());
        if (paid
                && !split
                && r.productId() == null
                && (r.qty() == null || r.qty().signum() <= 0)) {
            problems.add(new FieldProblem("qty", "required", "Type how many you bought, more than 0."));
        }
        if (paid && (r.costMinor() == null || r.costMinor() <= 0)) {
            problems.add(new FieldProblem("cost_minor", "required", "Type what you paid for one."));
        } else if (r.productId() == null
                && !keptBeforeCostRule
                && (r.costMinor() == null || r.costMinor() <= 0)
                && CurrentPrincipal.require().hasPermission(PROFIT)) {
            // Issue #1161 (ADR-174): every item comes in bought, so a new item has its buying price. Only a Quick add
            // kept on a phone by a build from before the rule (no rules of RetailCatalogue.COST_RULES in its offline
            // block) is still taken as it was made.
            problems.add(new FieldProblem("cost_minor", "cost_required", "Type what you paid for one."));
        }
        // Issue #1161: on credit the supplier owed is named, and only then.
        if ("credit".equals(r.paidFrom()) && r.supplierId() == null) {
            problems.add(new FieldProblem("supplier_id", "required", "Choose the supplier you owe."));
        } else if (!"credit".equals(r.paidFrom()) && r.supplierId() != null) {
            problems.add(new FieldProblem("supplier_id", "invalid", "A supplier is named only on credit."));
        }
        // Issue #695: the package bought in comes with its price, and only with goods paid for.
        if ((r.paidLevelUnitId() == null) != (r.paidLevelCostMinor() == null)
                || (r.paidLevelUnitId() != null && !paid)) {
            problems.add(new FieldProblem(
                    "paid_level_unit_id",
                    "invalid",
                    "Send the package bought in with its price, and only with paid_from."));
        }
        // Issue #1055 (ADR-153): money leaves a till only online, so a Quick add kept on the phone never pays from one.
        if (paid && r.offline() != null) {
            problems.add(
                    new FieldProblem(
                            "paid_from",
                            "offline_paid_from",
                            "Paying from the till needs the internet. Record what was bought on Buy stock, which keeps its day."));
        }
        // Issue #1613: a wholesale price is one more field of the new item, so with product_id it is ignored as they
        // are.
        boolean priced = r.productId() == null
                && r.wholesalePrices() != null
                && !r.wholesalePrices().isEmpty();
        if (priced) {
            WholesalePrices.check("wholesale_prices", r.wholesalePrices(), problems);
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        // The branch first: someone who may not count stock there is refused before anything is made. Split, every
        // shop that gets some (review of #1163, finding 8: a box left at 0 adds nothing there, so asks nothing there).
        UUID branch = split || r.qty() == null ? null : branches.resolveStocking(COUNT, r.branchId());
        List<UUID> shops = new ArrayList<>();
        for (ShopShare share : shares) {
            shops.add(branches.resolveStocking(COUNT, share.branchId()));
        }
        // Paid from cash: the money leaves under Buy stock's permission at that branch, checked before
        // anything is made. A 403 of its own: the branch is fine for the stock, only the money may not leave.
        if (paid
                && !(split ? shops : List.of(branch))
                        .stream().allMatch(b -> CurrentPrincipal.require().may(BUY, b))) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    split
                            ? "Buying for several shops needs the permission to buy stock at each of them."
                            : "Taking the money from cash needs the permission to buy stock at this branch.");
        }
        // The price list before the item and its stock: the order every write of a price list takes its locks in.
        WholesalePrices.Target prices = priced ? wholesale.open(r.wholesaleListId(), r.wholesaleListRef()) : null;
        ProductSnapshot product;
        boolean categoryMade = false;
        boolean unitMade = false;
        if (r.productId() != null) {
            product = catalogue
                    .find(r.productId())
                    .orElseThrow(() -> ApiException.validation(
                            List.of(new FieldProblem("product_id", "unknown_product", "No such item."))));
            // A switched-off item takes no new stock here: it is switched back on first, on Items.
            if (!product.active()) {
                throw ApiException.validation(List.of(new FieldProblem(
                        "product_id", "inactive_product", "This item is switched off. Switch it on first, on Items.")));
            }
        } else {
            NewItem made = catalogue.createItem(
                    r.description().trim(),
                    r.categoryId(),
                    r.unitId(),
                    r.costMinor() == null ? 0 : r.costMinor(),
                    r.sellMinor(),
                    r.duplicateReason(),
                    r.packs(),
                    // Issue #1055 (ADR-153): Quick add kept on the phone offline names its new item by a temporary id.
                    r.clientRef(),
                    keptBeforeCostRule);
            product = made.product();
            categoryMade = made.categoryMade();
            unitMade = made.unitMade();
        }
        QuickAddPurchase.Level level = r.paidLevelUnitId() == null
                ? null
                : new QuickAddPurchase.Level(r.paidLevelUnitId(), r.paidLevelCostMinor());
        if (split) {
            return withWholesale(splitNow(r, product, shares, level, categoryMade, unitMade), prices, r);
        }
        UUID id = UUID.randomUUID();
        UUID movementId = null;
        String total = null;
        QuickAddPurchase.Bought bought = null;
        if (paid) {
            // The purchase locks the item, then its balance row (ADR-079 lock order); the total is read after it.
            bought = purchases.buy(
                    List.of(new QuickAddPurchase.Share(branch, r.qty())),
                    product.id(),
                    r.costMinor(),
                    r.paidFrom(),
                    r.supplierId(),
                    level);
            total = Quantities.format(ledger.lock(branch, product.id()));
            audited(id, branch, product, r.qty(), r.costMinor(), r.paidFrom(), bought, level);
        } else if (branch != null) {
            // Under the balance row's lock: the quantity typed is added to what the branch holds now, exactly.
            BigDecimal before = ledger.lock(branch, product.id());
            total = Quantities.format(before.add(r.qty()));
            // Kept on the phone offline (issue #1055, ADR-153): dated the day it was made, never the day it arrived, so
            // the
            // sales made after it that day never leave the item short; worked out once (review of #1059).
            LocalDate day = r.offline() == null
                    ? clock.today(tenant.profile().timezone())
                    : OfflineEntry.madeOn(
                            r.offline(), clock.now(), tenant.profile().timezone(), List.of(branch));
            if (r.qty().signum() > 0) {
                movementId = addStock(id, branch, product, r.qty(), day, NOTE);
            }
            // Review of #1058 and #1059: the day the phone kept it is audited, as every entry kept offline (ADR-154),
            // stock
            // or none.
            entryDates.auditOffline(r.offline(), day, "retail.quick_add", id, branch);
        }
        QuickAdd added = new QuickAdd(
                product.id(),
                product.code(),
                product.description(),
                product.unit(),
                r.productId() == null,
                categoryMade,
                unitMade,
                branch,
                r.qty() == null ? null : r.qty().stripTrailingZeros().toPlainString(),
                total == null
                        ? null
                        : new BigDecimal(total).stripTrailingZeros().toPlainString(),
                movementId,
                r.paidFrom(),
                bought == null ? null : bought.purchaseNo(),
                bought == null ? null : bought.totalMinor(),
                null,
                null);
        return withWholesale(added, prices, r);
    }

    /** Issue #1613 (ADR-243): the wholesale prices typed, saved once the item, its packages and its cost are in. */
    private QuickAdd withWholesale(QuickAdd added, WholesalePrices.Target prices, QuickAddRequest r) {
        return prices == null
                ? added
                : added.withWholesale(wholesale.save(
                        prices,
                        List.of(new WholesalePrices.ItemPrices(
                                "wholesale_prices", added.productId(), r.wholesalePrices())),
                        clock.today(tenant.profile().timezone()),
                        r.offline() == null ? null : r.offline().madeAt(clock.now())));
    }

    /**
     * Issue #1161 (ADR-174): the item made once, each shop's quantity added there. Bought, one purchase names every shop's
     * quantity, so each share leaves that shop's own account (or is owed to the supplier); otherwise each shop gets its own
     * opening movement. Shops are taken in id order, so two splits at once lock their balance rows in the same order, and all of
     * them before the first is added (issue #1707): a shop's journal entry holds the numbering of the journal, which a sale at the
     * next shop needs while it holds the item there.
     */
    private QuickAdd splitNow(
            QuickAddRequest r,
            ProductSnapshot product,
            List<ShopShare> shares,
            QuickAddPurchase.Level level,
            boolean categoryMade,
            boolean unitMade) {
        List<ShopShare> ordered = shares.stream()
                .sorted(java.util.Comparator.comparing(ShopShare::branchId))
                .toList();
        BigDecimal sum = ordered.stream().map(ShopShare::qty).reduce(BigDecimal.ZERO, BigDecimal::add);
        QuickAddPurchase.Bought bought = null;
        if (r.paidFrom() != null) {
            bought = purchases.buy(
                    ordered.stream()
                            .map(s -> new QuickAddPurchase.Share(s.branchId(), s.qty()))
                            .toList(),
                    product.id(),
                    r.costMinor(),
                    r.paidFrom(),
                    r.supplierId(),
                    level);
        } else {
            ordered.forEach(share -> ledger.lock(share.branchId(), product.id()));
        }
        LocalDate today = clock.today(tenant.profile().timezone());
        List<ShopAdded> added = new ArrayList<>();
        for (ShopShare share : ordered) {
            UUID id = UUID.randomUUID();
            UUID movementId = null;
            Long paidHere = null;
            if (bought == null) {
                movementId = addStock(id, share.branchId(), product, share.qty(), today, NOTE);
            } else {
                paidHere = bought.paidByBranch().get(share.branchId());
                audited(id, share.branchId(), product, share.qty(), r.costMinor(), r.paidFrom(), bought, level);
            }
            String total = Quantities.format(ledger.lock(share.branchId(), product.id()));
            added.add(new ShopAdded(
                    share.branchId(),
                    plain(share.qty()),
                    new BigDecimal(total).stripTrailingZeros().toPlainString(),
                    movementId,
                    paidHere));
        }
        return new QuickAdd(
                product.id(),
                product.code(),
                product.description(),
                product.unit(),
                r.productId() == null,
                categoryMade,
                unitMade,
                null,
                plain(sum),
                null,
                null,
                r.paidFrom(),
                bought == null ? null : bought.purchaseNo(),
                bought == null ? null : bought.totalMinor(),
                List.copyOf(added),
                null);
    }

    private static String plain(BigDecimal qty) {
        return qty.stripTrailingZeros().toPlainString();
    }

    /**
     * Import items (issue #870, ADR-101 amendment of 6 Nov 2026): how many of an item there are now, added at the branch as Quick
     * add adds it, one opening movement under the balance row's lock, dated {@code made}, the day a list kept on the phone was
     * made, or when that is null today, read once every stock row is locked (ADR-120 decision 8). The branch was checked
     * by {@link ImportedStockAdapter#check} before any item was made.
     *
     * <p>Every balance row is locked before the first is added, in item order as a sale locks them (issue #1704). Row by row an
     * import held one item, and with its journal entry the numbering of the journal, while it waited for the next item; a sale that
     * held that one could then wait for the import.
     *
     * <p>One entry for the whole import, posted last (issue #1710): the numbering of the journal is held from the entry to the
     * commit, and it was held from the first item. Its amount is the sum of the items' values, each rounded by itself.
     */
    void addOpenings(UUID branch, List<ImportedStock.Counted> rows, LocalDate made, UUID importId) {
        rows.stream().map(ImportedStock.Counted::productId).distinct().sorted().forEach(id -> ledger.lock(branch, id));
        LocalDate day = made == null ? entryDates.today() : made;
        long value = 0;
        for (ImportedStock.Counted row : rows) {
            ProductSnapshot product = catalogue
                    .find(row.productId())
                    .orElseThrow(() -> ApiException.validation(
                            List.of(new FieldProblem("product_id", "unknown_product", "No such item."))));
            // Review of #871: every movement and the entry of one import carry its id, so its stock is traced to it.
            value = Math.addExact(
                    value,
                    move(importId, branch, product, row.qty(), day, IMPORT_NOTE).valueMinor());
        }
        long items =
                rows.stream().map(ImportedStock.Counted::productId).distinct().count();
        post(importId, branch, value, day, IMPORT_NOTE, ", " + items + (items == 1 ? " item" : " items"));
    }

    /** One opening movement at the branch's average and its entry against opening balance equity, as the import's opening stock. */
    private UUID addStock(UUID id, UUID branch, ProductSnapshot product, BigDecimal qty, LocalDate today, String from) {
        Moved moved = move(id, branch, product, qty, today, from);
        post(id, branch, moved.valueMinor(), today, from, "");
        return moved.movementId();
    }

    /** An opening movement and what it is worth, rounded, which its entry still has to post. */
    private record Moved(UUID movementId, long valueMinor) {}

    private Moved move(UUID id, UUID branch, ProductSnapshot product, BigDecimal qty, LocalDate today, String from) {
        long cost = ledger.averageCost(branch, product.id());
        UUID movementId = ledger.record(
                        today,
                        List.of(new Movement(branch, product.id(), "opening", qty, cost, SOURCE, id, null, null, from)))
                .getFirst();
        audited(id, branch, product, qty, cost, null, null, null);
        return new Moved(movementId, Quantities.value(qty, cost));
    }

    private void post(UUID id, UUID branch, long value, LocalDate today, String from, String items) {
        books.post(new Posting(
                branch,
                today,
                from + " " + id.toString().substring(0, 8),
                "Opening stock from " + from + items,
                SOURCE,
                id,
                SOURCE + ":" + id,
                List.of(Leg.debit("inventory", value), Leg.credit("opening_balance_equity", value))));
    }

    private void audited(
            UUID id,
            UUID branch,
            ProductSnapshot product,
            BigDecimal qty,
            long cost,
            String paidFrom,
            QuickAddPurchase.Bought bought,
            QuickAddPurchase.Level level) {
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("product_id", product.id());
        after.put("qty", Quantities.format(qty));
        after.put("unit_cost_minor", cost);
        if (paidFrom != null) {
            after.put("paid_from", paidFrom);
            after.put("purchase_id", bought.purchaseId());
            // Issue #724: bought by a package, its level and price, and the cash that left, so the entry reconciles.
            if (level != null) {
                after.put("paid_level_unit_id", level.unitId());
                after.put("paid_level_cost_minor", level.costMinor());
            }
            after.put("paid_minor", bought.paidByBranch().getOrDefault(branch, bought.totalMinor()));
        }
        audit.record(AuditLog.Entry.created("retail.stock.quick_added", SOURCE, id, branch, after));
    }
}
