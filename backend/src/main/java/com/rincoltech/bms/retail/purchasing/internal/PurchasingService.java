package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.ChangeReasons;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.TenantSequences;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.catalogue.ReceiptPhotos;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.ProductSnapshot;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.BranchQty;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.Purchase;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.PurchaseLineRequest;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.PurchasePage;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.PurchaseRequest;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.Supplier;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.SupplierDetails;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.SupplierRequest;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.UpdateSupplierRequest;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.VoidPurchaseRequest;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingRepository.NewLine;
import com.rincoltech.bms.retail.stock.ClosedTills;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.QuickAddPurchase;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBooks.Leg;
import com.rincoltech.bms.retail.stock.RetailBooks.Posting;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import com.rincoltech.bms.retail.stock.StockLedger;
import com.rincoltech.bms.retail.stock.StockLedger.Movement;
import com.rincoltech.bms.retail.stock.StockLedger.Recorded;
import jakarta.validation.Validator;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Stream;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Suppliers and restocks (FR-RET-06, FR-RET-11, FR-RET-14). A purchase, its prices on the products
 * and their history rows, its movements and its journal entries commit together or not at all.
 */
@Service
class PurchasingService implements QuickAddPurchase {

    static final String PURCHASE = "retail.purchase";
    static final String PERMISSION = "retail.purchase.create";
    static final String PATH = "/api/v1/retail/purchases";
    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 200;

    private final PurchasingRepository repo;
    private final RetailCatalogue catalogue;
    private final StockLedger stock;
    private final RetailBooks books;
    private final Idempotency idempotency;
    private final RetailBranchContext branches;
    private final TenantSequences sequences;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    private final RetailCapabilities capabilities;
    private final Validator validator;
    private final EntryDates entryDates;
    /** Answered by the cash book, which purchasing does not depend on (ADR-067 decision 13). */
    private final ObjectProvider<ClosedTills> closedTills;

    /** Issue #819: which restocks have a receipt photo, through the catalogue's port. */
    private final ReceiptPhotos receiptPhotos;

    private final ChangeReasons reasons;
    private final NewRecordRefs refs;
    private final WholesalePrices wholesale;

    PurchasingService(
            PurchasingRepository repo,
            RetailCatalogue catalogue,
            StockLedger stock,
            RetailBooks books,
            Idempotency idempotency,
            RetailBranchContext branches,
            TenantSequences sequences,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            RetailCapabilities capabilities,
            Validator validator,
            EntryDates entryDates,
            ObjectProvider<ClosedTills> closedTills,
            ReceiptPhotos receiptPhotos,
            ChangeReasons reasons,
            NewRecordRefs refs,
            WholesalePrices wholesale) {
        this.wholesale = wholesale;
        this.refs = refs;
        this.reasons = reasons;
        this.receiptPhotos = receiptPhotos;
        this.entryDates = entryDates;
        this.closedTills = closedTills;
        this.repo = repo;
        this.catalogue = catalogue;
        this.stock = stock;
        this.books = books;
        this.idempotency = idempotency;
        this.branches = branches;
        this.sequences = sequences;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
        this.capabilities = capabilities;
        this.validator = validator;
    }

    static String accountFor(String method) {
        return switch (method) {
            case "cash" -> "cash_on_hand";
            case "mobile_money" -> "mobile_money";
            case "bank" -> "bank";
            case "credit" -> "trade_creditors";
            default -> throw new IllegalArgumentException(method);
        };
    }

    // ---- Suppliers -----------------------------------------------------------------------

    @Transactional
    Outcome<Supplier> createSupplier(SupplierRequest r) {
        // Issue #1055 (ADR-153): a supplier added on a phone with no network is made once under its temporary id.
        if (r.clientRef() != null) {
            Optional<UUID> made = refs.lock(NewRecordRefs.Kind.SUPPLIER, r.clientRef());
            if (made.isPresent()) {
                return new Outcome<>(repo.supplier(made.get()).orElseThrow(), true);
            }
        }
        Supplier s = new Supplier(
                UUID.randomUUID(),
                r.name().trim(),
                blankToNull(r.contact()),
                true,
                null,
                1,
                SuppliersService.merged(null, r.details()),
                null);
        try {
            repo.insertSupplier(s, CurrentPrincipal.require().userId());
        } catch (DuplicateKeyException e) {
            throw new ApiException(
                    HttpStatus.CONFLICT, "duplicate_supplier", "Duplicate", "A supplier with this name exists.");
        }
        audit.record(AuditLog.Entry.created(
                "retail.supplier.created", "retail.supplier", s.id(), null, Map.of("name", s.name())));
        if (r.clientRef() != null) {
            refs.keep(NewRecordRefs.Kind.SUPPLIER, r.clientRef(), s.id());
        }
        return new Outcome<>(repo.supplier(s.id()).orElseThrow(), false);
    }

    /** #146: edit the name or contact, or switch a supplier off; never deleted. Audited without anything but the changes. */
    @Transactional
    Supplier updateSupplier(UUID id, String ifMatch, UpdateSupplierRequest r) {
        int expected = Versions.fromIfMatch(ifMatch);
        Supplier before = repo.supplier(id).orElseThrow(ApiException::notFound);
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        String name = r.name() == null ? before.name() : r.name().trim();
        String contact = r.contact() == null ? before.contact() : blankToNull(r.contact());
        boolean active = r.active() == null ? before.active() : r.active();
        if (name.isEmpty()) {
            throw ApiException.validation(List.of(new FieldProblem("name", "invalid", "The name must not be blank.")));
        }
        SupplierDetails details = SuppliersService.merged(before.details(), r.details());
        Map<String, Object> was = new LinkedHashMap<>();
        Map<String, Object> now = new LinkedHashMap<>();
        change(was, now, "name", before.name(), name);
        change(was, now, "contact_changed", false, !java.util.Objects.equals(before.contact(), contact));
        change(was, now, "active", before.active(), active);
        // Issue #820: which details changed, never what they hold.
        List<String> detailsChanged = SuppliersService.changed(before.details(), details);
        if (!detailsChanged.isEmpty()) {
            was.put("details_changed", List.of());
            now.put("details_changed", detailsChanged);
        }
        if (now.isEmpty()) {
            return before;
        }
        try {
            if (repo.updateSupplier(id, name, contact, active, details, expected) == 0) {
                throw repo.supplier(id).map(s -> Versions.conflict(s.version())).orElseGet(ApiException::notFound);
            }
        } catch (DuplicateKeyException e) {
            throw new ApiException(
                    HttpStatus.CONFLICT, "duplicate_supplier", "Duplicate", "A supplier with this name exists.");
        }
        audit.record(new AuditLog.Entry("retail.supplier.updated", "retail.supplier", id, null, was, now));
        return repo.supplier(id).orElseThrow();
    }

    private static void change(Map<String, Object> was, Map<String, Object> now, String key, Object x, Object y) {
        if (!java.util.Objects.equals(x, y)) {
            was.put(key, x);
            now.put(key, y);
        }
    }

    // ---- Purchases -----------------------------------------------------------------------

    @Transactional
    Outcome<Purchase> create(String idempotencyKey, PurchaseRequest request) {
        // Issue #1055 (ADR-151): a new item added on the phone offline is named by its temporary id until it is
        // recorded.
        PurchaseRequest r = withNewItems(request);
        // A purchase kept on the phone offline is dated the day it was made (ADR-067 decision 13); the key covers the
        // request without its offline block, so an online request whose answer was lost, sent again from the phone with
        // when it was made, is still the same purchase.
        // Issue #821: the stored answer carries no worth, so a replay shows it only to whoever may read profit.
        return shown(idempotency.onceForGood(
                idempotencyKey,
                "POST",
                PATH,
                r.forKey(),
                Purchase.class,
                Kept.record(
                        Purchase::id,
                        id -> withReceiptPhotos(List.of(repo.find(id).orElseThrow()))
                                .getFirst()),
                () -> recorded(r).made()));
    }

    /**
     * Issue #1055 (ADR-151): the request with each temporary id a phone gave a new item replaced by the item it became. A
     * delivery kept offline that names an item the server has not recorded is refused in plain words.
     */
    private PurchaseRequest withNewItems(PurchaseRequest sent) {
        // Issue #1055 (ADR-153): a supplier added on the phone offline is named by its temporary id, resolved first
        // too.
        UUID supplier = refs.resolved(NewRecordRefs.Kind.SUPPLIER, sent.supplierId());
        PurchaseRequest r = java.util.Objects.equals(supplier, sent.supplierId())
                ? sent
                : sent.with(supplier, sent.purchasedOn(), sent.note(), sent.lines(), sent.offline());
        if (r.lines() == null || r.lines().isEmpty()) {
            return r;
        }
        Map<UUID, UUID> refs = catalogue.resolveNewItems(r.lines().stream()
                .filter(java.util.Objects::nonNull)
                .map(PurchaseLineRequest::productId)
                .toList());
        if (refs.isEmpty()) {
            return r;
        }
        List<PurchaseLineRequest> lines = r.lines().stream()
                .map(l -> l == null ? null : l.withProduct(RetailCatalogue.resolved(refs, l.productId())))
                .toList();
        return r.with(r.supplierId(), r.purchasedOn(), r.note(), lines, r.offline());
    }

    /**
     * Issue #646: goods just bought, added through Quick add and paid from cash or mobile money, are one restock dated today,
     * recorded by the same steps as Buy stock, in Quick add's transaction (its key covers a retry). Issue #1161: split across
     * shops, the line names each shop's quantity, so each shop's share leaves that shop's own account.
     */
    @Override
    @Transactional
    public Bought buy(List<Share> shares, UUID productId, long costMinor, String method, UUID supplierId, Level level) {
        // Issue #695: bought by the carton, the whole cartons are one pack line at the carton price, as Buy stock
        // records it, and only the pieces left over are at the piece cost, so the cash that leaves is what the
        // cartons cost. A level that is no active pack of the item is refused, never booked at the piece cost; so is a
        // pack only for selling (issue #724), as Buy stock refuses it.
        BigDecimal factor = level == null
                ? null
                : catalogue
                        .packUnit(productId, level.unitId())
                        .filter(RetailCatalogue.PackUnit::active)
                        .filter(RetailCatalogue.PackUnit::buys)
                        .map(RetailCatalogue.PackUnit::factor)
                        .orElseThrow(() -> ApiException.validation(List.of(new FieldProblem(
                                "paid_level_unit_id",
                                "unknown_pack_unit",
                                "The item has no such package. Choose how you bought it again."))));
        List<BranchQty> loose = new ArrayList<>();
        List<BranchQty> whole = new ArrayList<>();
        for (Share share : shares) {
            BigDecimal packs = factor == null ? BigDecimal.ZERO : share.qty().divideToIntegralValue(factor);
            BigDecimal rest = share.qty().subtract(packs.multiply(factor == null ? BigDecimal.ZERO : factor));
            if (rest.signum() > 0 || packs.signum() == 0) {
                loose.add(new BranchQty(share.branchId(), rest));
            }
            if (packs.signum() > 0) {
                whole.add(new BranchQty(share.branchId(), packs));
            }
        }
        List<PurchaseLineRequest> lines = new ArrayList<>();
        if (!loose.isEmpty()) {
            lines.add(new PurchaseLineRequest(productId, costMinor, null, loose, null, null, null));
        }
        if (!whole.isEmpty()) {
            lines.add(new PurchaseLineRequest(productId, level.costMinor(), null, whole, level.unitId(), null, null));
        }
        // No date: recorded() dates it today under its locks (issue #1637).
        PurchaseRequest r = new PurchaseRequest(supplierId, null, method, "Quick add", lines, null, null);
        // The bounds Buy stock's route checks before record(), so nothing Buy stock refuses is taken here; named by the
        // Quick add field the value came from.
        // Review of #716: a problem on the package line is named by the package fields it came from.
        String packLine = "lines[" + (lines.size() - 1) + "]";
        List<FieldProblem> problems = validator.validate(r).stream()
                .map(v -> {
                    String path = v.getPropertyPath().toString();
                    String field = !whole.isEmpty() && path.startsWith(packLine + ".")
                            ? packLineField(path)
                            : quickAddField(path);
                    return new FieldProblem(field, "invalid", v.getMessage());
                })
                .toList();
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        // Review of #1163: each shop's share is what record() credits that shop's account, the journal's own figure.
        Booked done = recorded(r);
        return new Bought(
                done.made().id(), done.made().purchaseNo(), done.made().totalMinor(), done.paidByBranch());
    }

    /**
     * Issue #1161: Add many with "I just bought these", one purchase of the list at the shop, a line per item at the price
     * typed, recorded by Buy stock's own steps in the import's transaction (its key covers a retry).
     */
    @Override
    @Transactional
    public Bought buyAll(UUID branchId, List<Item> items, String method, UUID supplierId) {
        List<PurchaseLineRequest> lines = items.stream()
                .map(i -> new PurchaseLineRequest(
                        i.productId(),
                        i.costMinor(),
                        null,
                        List.of(new BranchQty(branchId, i.qty())),
                        null,
                        null,
                        null))
                .toList();
        PurchaseRequest r = new PurchaseRequest(supplierId, null, method, "Add many items", lines, null, null);
        List<FieldProblem> problems = validator.validate(r).stream()
                .map(v -> new FieldProblem("paid_from", "invalid", v.getPropertyPath() + ": " + v.getMessage()))
                .toList();
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        Booked done = recorded(r);
        return new Bought(
                done.made().id(), done.made().purchaseNo(), done.made().totalMinor(), done.paidByBranch());
    }

    private static String quickAddField(String path) {
        if (path.endsWith(".qty")) {
            return "qty";
        }
        if (path.endsWith(".costMinor")) {
            return "cost_minor";
        }
        return path.equals("paymentMethod") ? "paid_from" : path;
    }

    /**
     * Issue #724: the package line's own fields. Its count is the whole packages in qty, its price is
     * paid_level_cost_minor, and anything else on it is the package bought in.
     */
    private static String packLineField(String path) {
        if (path.endsWith(".qty")) {
            return "qty";
        }
        return path.endsWith(".costMinor") ? "paid_level_cost_minor" : "paid_level_unit_id";
    }

    /**
     * FR-RET-06: lines are applied in request order, so when two lines name one product the later
     * line's prices are the product's prices afterwards (latest restock wins), each change with its
     * own history row. Products are locked in id order first.
     */
    private Booked recorded(PurchaseRequest r) {
        return recorded(r, null);
    }

    /**
     * Review of #1163: the purchase and what it credits each branch's cash, mobile money or supplier account, the very
     * amounts the journal of each branch posts, so Quick add's split never works them out a second time.
     */
    private record Booked(Purchase made, Map<UUID, Long> paidByBranch) {}

    /**
     * What a purchase takes under its locks (issue #1637): its number, the items that are new to a shop, by shop, and the one
     * reading of the clock it is dated by.
     */
    private record Held(String purchaseNo, Map<UUID, Set<UUID>> newAt, BusinessClock.Reading now) {}

    /**
     * Locks the items of the purchase and then their stock at each shop, both in order, takes the purchase number (one save of
     * the business at a time) and only then reads the clock, so a purchase that waited past midnight is one of the new day. An
     * item new to a shop gets its stock row here, in its turn: left for later, it would be waited for after the rows that come
     * behind it, and a sale of the same items could then wait for this purchase and this purchase for the sale. An item or a
     * shop the business does not have locks nothing; {@link #recorded} refuses it. {@code replaced}: what the purchase that an
     * edit voids added, else empty; its items and its stock are locked with the new ones as one set (issue #1698), since the old
     * set and then the new one is out of order, and a sale of an item of each could wait for the edit and the edit for the sale.
     */
    private Held lockAndRead(PurchaseRequest r, List<Recorded> replaced) {
        lockItems(Stream.concat(
                r.lines().stream().map(PurchaseLineRequest::productId),
                replaced.stream().map(Recorded::productId)));
        String purchaseNo = "RP%08d".formatted(sequences.next("retail_purchase_no"));
        Map<UUID, Set<UUID>> balances = new TreeMap<>();
        for (PurchaseLineRequest l : r.lines()) {
            l.qtyByBranch()
                    .forEach(b -> balances.computeIfAbsent(b.branchId(), k -> new TreeSet<>())
                            .add(l.productId()));
        }
        Map<UUID, Set<UUID>> newAt = lockStock(balances, replaced);
        return new Held(purchaseNo, newAt, clock.read(tenant.profile().timezone()));
    }

    /** The items' own rows, in id order. */
    private void lockItems(Stream<UUID> items) {
        items.distinct().sorted().forEach(catalogue::lock);
    }

    /**
     * The stock rows of {@code balances} (shop, then items) and of {@code moved} as one set, in shop and item order, as a sale
     * and a transfer lock them. Answers the rows it had to make, by shop.
     */
    private Map<UUID, Set<UUID>> lockStock(Map<UUID, Set<UUID>> balances, List<Recorded> moved) {
        moved.forEach(m ->
                balances.computeIfAbsent(m.branchId(), k -> new TreeSet<>()).add(m.productId()));
        Map<UUID, Set<UUID>> newAt = new TreeMap<>();
        balances.forEach((branch, items) -> items.forEach(item -> {
            if (stock.lockOrStart(branch, item)) {
                newAt.computeIfAbsent(branch, k -> new TreeSet<>()).add(item);
            }
        }));
        return newAt;
    }

    /**
     * The purchase with its day: the day it was made for one kept offline (ADR-067 decision 13), today when no date is sent
     * (ADR-120), else the date sent. {@code problems} gets a date in the future.
     */
    private PurchaseRequest dated(PurchaseRequest r, BusinessClock.Reading now, List<FieldProblem> problems) {
        LocalDate on = OfflineEntry.day(
                r.offline(),
                r.purchasedOn(),
                now.at(),
                tenant.profile().timezone(),
                // An old entry is the owner's at every branch the delivery stocks.
                r.lines().stream()
                        .flatMap(l -> l.qtyByBranch().stream().map(BranchQty::branchId))
                        .distinct()
                        .toList());
        if (on != null && on.isAfter(now.today())) {
            problems.addFirst(new FieldProblem("purchased_on", "invalid", "A purchase cannot be dated in the future."));
        }
        return r.dated(on == null ? now.today() : on);
    }

    /** {@code held}: what an edit took before it voided the purchase this one replaces, so both have one day; else null. */
    private Booked recorded(PurchaseRequest r, Held held) {
        List<FieldProblem> problems = new ArrayList<>();
        if (r.supplierId() != null && repo.supplier(r.supplierId()).isEmpty()) {
            problems.add(new FieldProblem("supplier_id", "unknown_supplier", "No such supplier."));
        } else if (r.supplierId() != null
                && !repo.supplier(r.supplierId()).orElseThrow().active()) {
            problems.add(new FieldProblem(
                    "supplier_id", "inactive_supplier", "This supplier is switched off. Choose another one."));
        }
        if (r.paymentMethod().equals("credit") && r.supplierId() == null) {
            problems.add(new FieldProblem("supplier_id", "required", "A credit purchase names its supplier."));
        }
        String currency = tenant.profile().currency();
        // ADR-033: the pack of each line entered in a pack unit, by line index; a base unit line has none.
        Map<Integer, PackUnit> packs = new java.util.HashMap<>();
        for (int i = 0; i < r.lines().size(); i++) {
            PurchaseLineRequest l = r.lines().get(i);
            String field = "lines[" + i + "]";
            WholesalePrices.check(field + ".wholesale_prices", l.wholesalePrices(), problems);
            ProductSnapshot p = catalogue.find(l.productId()).orElse(null);
            if (p == null) {
                problems.add(new FieldProblem(field + ".product_id", "unknown_product", "No such product."));
                continue;
            }
            if (!p.active()) {
                problems.add(
                        new FieldProblem(
                                field + ".product_id",
                                "product_inactive",
                                "This item is inactive, so it cannot be bought. Switch it on again on the Items screen first."));
                continue;
            }
            if (l.unitId() != null && !l.unitId().equals(p.unitId())) {
                if (!capabilities.enabled(RetailCapabilities.UNITS)) {
                    problems.add(new FieldProblem(
                            field + ".unit_id",
                            "capability_not_enabled",
                            "Pack sizes are not enabled for this business."));
                    continue;
                }
                PackUnit pack = catalogue.packUnit(p.id(), l.unitId()).orElse(null);
                // Issue #624: a pack only for selling (a half carton) is never bought.
                if (pack == null || !pack.active() || !pack.buys()) {
                    problems.add(new FieldProblem(
                            field + ".unit_id", "unknown_pack_unit", "This item is not bought in that unit."));
                    continue;
                }
                packs.put(i, pack);
            }
            if (l.packSize() != null) {
                // D23, issue #554: how many each pack held in this delivery, kept on the line only.
                PackUnit sized = PurchaseLines.delivered(field, packs.get(i), l.packSize(), problems);
                if (sized == null) {
                    continue;
                }
                packs.put(i, sized);
            }
            if (!p.currency().equals(currency)) {
                problems.add(new FieldProblem(field + ".product_id", "currency_mismatch", "Priced in " + p.currency()));
            }
            Set<UUID> seen = new HashSet<>();
            for (int j = 0; j < l.qtyByBranch().size(); j++) {
                BranchQty b = l.qtyByBranch().get(j);
                if (!seen.add(b.branchId())) {
                    problems.add(new FieldProblem(
                            field + ".qty_by_branch[" + j + "].branch_id", "duplicate", "Name each branch once."));
                }
                if (!Quantities.exact(b.qty())) {
                    problems.add(new FieldProblem(
                            field + ".qty_by_branch[" + j + "].qty", "invalid", "At most three decimal places."));
                }
            }
        }
        if (!problems.isEmpty()) {
            // Refused in any case: what is wrong with the date is said with the rest.
            dated(r, held == null ? clock.read(tenant.profile().timezone()) : held.now(), problems);
            throw ApiException.validation(problems);
        }
        // ADR-055: a restock sets the selling price only for someone who may change prices. Purchasing given to a
        // seller
        // records what was bought and at what cost; a new selling price, which applies in every shop, stays the owner's
        // (the
        // price the item already has may be sent back unchanged, as the restock form does).
        if (r.lines().stream()
                        .anyMatch(x -> x.sellMinor() != null
                                && catalogue
                                        .find(x.productId())
                                        .map(p -> p.sellMinor() != x.sellMinor())
                                        .orElse(false))
                && !CurrentPrincipal.require().hasPermission("retail.price.edit")) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Setting the selling price needs the permission to change prices. Leave the selling price empty.");
        }
        PurchaseLines.requireUseFromNowOn(r.lines().stream().anyMatch(PurchasingService::usesFromNowOn));
        Set<UUID> into = new TreeSet<>();
        for (PurchaseLineRequest l : r.lines()) {
            for (BranchQty b : l.qtyByBranch()) {
                branches.resolveStocking(PERMISSION, b.branchId());
                into.add(b.branchId());
            }
        }
        WholesalePrices.Target priceList = openWholesale(r);
        Held taken = held == null ? lockAndRead(r, List.of()) : held;
        PurchaseRequest dated = dated(r, taken.now(), problems);
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        return book(dated, packs, into, priceList, taken);
    }

    /** Records a purchase that was checked, dated and has its locks: the rules of its date, then the writing. */
    private Booked book(
            PurchaseRequest r,
            Map<Integer, PackUnit> packs,
            Set<UUID> into,
            WholesalePrices.Target priceList,
            Held held) {
        LocalDate today = held.now().today();
        String currency = tenant.profile().currency();
        // ADR-120: an earlier date needs the owner's permission at every branch the goods go into, and a reason.
        // A delivery kept offline was dated by the phone, not chosen (ADR-067 decision 13): past 7 days OfflineEntry
        // asks for
        // the owner.
        EntryDates.Backdate backdate = r.offline() != null
                ? null
                : entryDates.check(r.purchasedOn(), "purchased_on", r.dateReason(), into, today);
        // Paid in cash or mobile money, it is money out of each branch's till: a closed day is the owner's (review of
        // #839).
        if (r.offline() != null
                && (r.paymentMethod().equals("cash") || r.paymentMethod().equals("mobile_money"))) {
            ClosedTills tills = closedTills.getIfAvailable();
            if (tills != null) {
                tills.requireOpen(r.offline(), r.purchasedOn(), today, into);
            }
        }

        UUID id = UUID.randomUUID();
        UUID by = CurrentPrincipal.require().userId();
        String purchaseNo = held.purchaseNo();
        List<NewLine> lines = new ArrayList<>();
        Map<UUID, Long> valueByBranch = new TreeMap<>();
        // What is owed or paid per branch is the amount as entered; what goes to inventory is the movements at the
        // cost per base unit. They differ only for a pack cost that does not divide exactly (purchase_rounding).
        Map<UUID, Long> stockByBranch = new TreeMap<>();
        // Per line, the quantity of each branch in base units (a base unit line: as entered).
        List<List<BigDecimal>> baseQtys = new ArrayList<>();
        // D23, issue #554: the lines whose size becomes the pack's usual size, by the line's own id.
        Set<UUID> fromNowOn = new HashSet<>();
        for (int i = 0; i < r.lines().size(); i++) {
            PurchaseLineRequest l = r.lines().get(i);
            PackUnit pack = packs.get(i);
            long costBase = pack == null ? l.costMinor() : Quantities.baseCost(l.costMinor(), pack.factor());
            if (costBase > RetailCatalogue.MAX_AMOUNT_MINOR) {
                throw ApiException.rule(
                        "amount_out_of_range", "The cost on line " + (i + 1) + " is too large to compute.");
            }
            long lineTotal = 0;
            BigDecimal qtyTotal = BigDecimal.ZERO;
            BigDecimal unitQtyTotal = BigDecimal.ZERO;
            List<BigDecimal> bases = new ArrayList<>();
            for (BranchQty b : l.qtyByBranch()) {
                BigDecimal base = b.qty();
                if (pack != null) {
                    base = Quantities.toBase(b.qty(), pack.factor())
                            .orElseThrow(() -> PurchaseLines.notInBase(b.qty(), pack));
                    unitQtyTotal = unitQtyTotal.add(b.qty());
                }
                long entered = Quantities.value(b.qty(), l.costMinor());
                long stocked = pack == null ? entered : Quantities.value(base, costBase);
                lineTotal = Math.addExact(lineTotal, entered);
                qtyTotal = qtyTotal.add(base);
                bases.add(base);
                valueByBranch.merge(b.branchId(), entered, Math::addExact);
                stockByBranch.merge(b.branchId(), stocked, Math::addExact);
            }
            if (qtyTotal.compareTo(Quantities.MAX_QTY) > 0) {
                throw ApiException.rule(
                        "quantity_out_of_range",
                        "Line " + (i + 1) + " comes to more than can be recorded. Check the quantities"
                                + (pack == null ? "." : " and how many are in each " + pack.unit() + "."));
            }
            baseQtys.add(bases);
            UUID lineId = UUID.randomUUID();
            if (usesFromNowOn(l)) {
                fromNowOn.add(lineId);
            }
            lines.add(new NewLine(
                    lineId,
                    i + 1,
                    l.productId(),
                    costBase,
                    l.sellMinor(),
                    qtyTotal,
                    lineTotal,
                    pack == null ? null : pack.unitId(),
                    pack == null ? null : pack.factor(),
                    pack == null ? null : unitQtyTotal,
                    pack == null ? null : l.costMinor()));
        }
        long total = lines.stream().mapToLong(NewLine::lineTotalMinor).reduce(0, Math::addExact);
        repo.insertPurchase(new Purchase(
                id,
                purchaseNo,
                r.supplierId(),
                r.purchasedOn(),
                r.paymentMethod(),
                currency,
                total,
                blankToNull(r.note()),
                List.of(),
                null,
                by));
        List<Movement> movements = new ArrayList<>();
        Map<UUID, String> sizesKept = new HashMap<>();
        for (int i = 0; i < lines.size(); i++) {
            NewLine line = lines.get(i);
            repo.insertLine(id, line);
            catalogue.applyPurchasePrices(line.productId(), line.costMinor(), line.sellMinor(), id);
            // Under the locks of the item and its stock, both taken in lockAndRead.
            if (fromNowOn.contains(line.id())
                    && !catalogue.useBuyingSize(line.productId(), line.unitId(), line.unitFactor(), PURCHASE, id)) {
                sizesKept.put(line.id(), PurchaseLines.sizeKeptNote(line.unitFactor()));
            }
            List<BranchQty> entered = r.lines().get(i).qtyByBranch();
            for (int j = 0; j < entered.size(); j++) {
                BranchQty b = entered.get(j);
                movements.add(new Movement(
                        b.branchId(),
                        line.productId(),
                        "purchase",
                        baseQtys.get(i).get(j),
                        line.costMinor(),
                        PURCHASE,
                        id,
                        line.id(),
                        null,
                        null));
            }
        }
        // An item new to a shop starts there at the cost this purchase has just set, not the one it had when it was
        // locked.
        held.newAt().forEach((branch, items) -> items.forEach(item -> stock.startAtLastCost(branch, item)));
        stock.record(r.purchasedOn(), movements);
        valueByBranch.forEach((branch, value) -> {
            Leg pay = Leg.credit(accountFor(r.paymentMethod()), value);
            if (r.paymentMethod().equals("credit")) {
                pay = pay.withSubledger("retail.supplier", r.supplierId());
            }
            long stocked = stockByBranch.get(branch);
            // Zero for every base unit line, so a restock without packs posts exactly as before.
            long rounding = value - stocked;
            List<Leg> legs = new ArrayList<>(List.of(Leg.debit("inventory", stocked), pay));
            if (rounding > 0) {
                legs.add(Leg.debit("purchase_rounding", rounding));
            } else if (rounding < 0) {
                legs.add(Leg.credit("purchase_rounding", -rounding));
            }
            books.post(new Posting(
                    branch,
                    r.purchasedOn(),
                    purchaseNo,
                    "Restock " + purchaseNo,
                    PURCHASE,
                    id,
                    "retail.purchase:" + id + ":" + branch,
                    legs));
        });
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("purchase_no", purchaseNo);
        after.put("supplier_id", r.supplierId());
        after.put("payment_method", r.paymentMethod());
        after.put("lines", lines.size());
        audit.record(AuditLog.Entry.created("retail.purchase.created", PURCHASE, id, null, after));
        entryDates.audit(
                backdate, PURCHASE, id, into.size() == 1 ? into.iterator().next() : null);
        entryDates.auditOffline(
                r.offline(),
                r.purchasedOn(),
                PURCHASE,
                id,
                into.size() == 1 ? into.iterator().next() : null,
                today);
        Purchase made = repo.find(id).orElseThrow();
        if (priceList != null) {
            made = made.withWholesale(wholesale.save(
                    priceList,
                    wholesaleOf(r),
                    today,
                    r.offline() == null ? null : r.offline().madeAt(held.now().at())));
        }
        Map<UUID, Long> paidByBranch = Map.copyOf(valueByBranch);
        if (sizesKept.isEmpty()) {
            return new Booked(made, paidByBranch);
        }
        // Issue #624: the line whose "use from now on" was left out says so, so nobody is told the opposite.
        Purchase kept = made;
        return new Booked(
                kept.withLinesAndTotal(
                        kept.lines().stream()
                                .map(l -> sizesKept.containsKey(l.id()) ? l.withSizeKept(sizesKept.get(l.id())) : l)
                                .toList(),
                        kept.totalMinor(),
                        Boolean.TRUE.equals(kept.partial())),
                paidByBranch);
    }

    /** Issue #1613 (ADR-243): the wholesale prices of each line that has some, named by the line they stand on. */
    private static List<WholesalePrices.ItemPrices> wholesaleOf(PurchaseRequest r) {
        List<WholesalePrices.ItemPrices> priced = new ArrayList<>();
        for (int i = 0; i < r.lines().size(); i++) {
            PurchaseLineRequest l = r.lines().get(i);
            if (l.wholesalePrices() != null && !l.wholesalePrices().isEmpty()) {
                priced.add(new WholesalePrices.ItemPrices(
                        "lines[" + i + "].wholesale_prices", l.productId(), l.wholesalePrices()));
            }
        }
        return priced;
    }

    /** The price list the wholesale prices go in, held for this transaction; null when no line sets one. */
    private WholesalePrices.Target openWholesale(PurchaseRequest r) {
        return wholesaleOf(r).isEmpty() ? null : wholesale.open(r.wholesaleListId(), r.wholesaleListRef());
    }

    /** D23, issue #554: the line asks for its size to become the pack's usual size. */
    private static boolean usesFromNowOn(PurchaseLineRequest l) {
        return Boolean.TRUE.equals(l.useFromNowOn()) && l.packSize() != null;
    }

    @Transactional(readOnly = true)
    PurchasePage list(
            List<UUID> branchIds,
            LocalDate from,
            LocalDate to,
            UUID supplierId,
            UUID categoryId,
            UUID productId,
            String status,
            boolean newestFirst,
            Integer limit,
            String cursor) {
        if (status != null && !status.equals("posted") && !status.equals("voided")) {
            throw ApiException.validation(
                    List.of(new FieldProblem("status", "invalid", "status is posted or voided.")));
        }
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PERMISSION, null);
        // Which restocks are listed follows the branch asked for; what each card shows (and may be corrected from)
        // follows the caller's own scope.
        List<UUID> listed = CurrentPrincipal.require().branchFilter(PERMISSION, branchIds);
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Instant afterCreated = null;
        UUID afterId = null;
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        if (after != null) {
            afterCreated = after.at();
            afterId = after.id();
        }
        List<Purchase> rows = repo.page(
                filter,
                listed,
                from,
                to,
                supplierId,
                categoryId,
                productId,
                status,
                newestFirst,
                afterCreated,
                afterId,
                size + 1,
                ownRecordsOnly());
        boolean more = rows.size() > size;
        List<Purchase> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        items.getLast().createdAt() + "|" + items.getLast().id())
                : null;
        Map<UUID, Long> prices = new HashMap<>();
        return new PurchasePage(
                withReceiptPhotos(items).stream().map(p -> shown(p, prices)).toList(), next);
    }

    /** Issue #819 (ADR-124): marks the restocks that have a receipt photo, in one query. */
    private List<Purchase> withReceiptPhotos(List<Purchase> purchases) {
        Map<UUID, UUID> photos = receiptPhotos.newest(
                ReceiptPhotos.Kind.DELIVERY,
                purchases.stream().map(Purchase::id).toList());
        return purchases.stream()
                .map(p -> photos.containsKey(p.id()) ? p.withReceiptPhoto(true) : p)
                .toList();
    }

    /** One restock with the quantities of the branches the caller may see; absent when it added stock to none of them. */
    @Transactional(readOnly = true)
    Purchase get(UUID id) {
        return visible(id).map(p -> shown(p, new HashMap<>())).orElseThrow(ApiException::notFound);
    }

    /**
     * The check of {@link #get} in the caller's transaction, empty instead of 404, so a caller inside another read (the
     * receipt photo's access rule, ADR-124) never marks that transaction for rollback.
     */
    java.util.Optional<Purchase> visible(UUID id) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PERMISSION, null);
        if (filter != null && filter.isEmpty()) {
            return java.util.Optional.empty();
        }
        UUID own = ownRecordsOnly();
        return repo.find(id, filter)
                .filter(p -> own == null || own.equals(p.createdBy()))
                .map(p -> withReceiptPhotos(List.of(p)).getFirst());
    }

    /**
     * ADR-055: buying prices are seen on the purchases one records oneself. Without {@code retail.profit.read} (the owner's) a
     * caller reads only the restocks, orders and receipts they made; null means everyone's.
     */
    static UUID ownRecordsOnly() {
        Principal principal = CurrentPrincipal.require();
        return principal.hasPermission("retail.profit.read") ? null : principal.userId();
    }

    // JUSTIFICATION-A3: issue #821 adds one computed read to every restock response; no existing method carries it.
    /**
     * Issue #821 (ADR-126): for a holder of {@code retail.profit.read}, the restock with what its goods should sell for (each
     * line's base quantity, as the caller sees it, times the selling price the line set, else the item's current one) and the
     * expected profit; for anyone else the restock as it is, without either field.
     */
    private Outcome<Purchase> shown(Outcome<Purchase> o) {
        return new Outcome<>(shown(o.body(), new HashMap<>()), o.replayed());
    }

    private Purchase shown(Purchase p, Map<UUID, Long> prices) {
        if (!showsWorth(p, CurrentPrincipal.get())) {
            return p;
        }
        return p.withWorth(worth(
                p.lines(),
                id -> prices.computeIfAbsent(
                        id,
                        k -> catalogue.find(k).map(ProductSnapshot::sellMinor).orElse(0L))));
    }

    /**
     * The worth of the lines at the price each line set, else the item's current one ({@code current}, 0 for an item
     * deleted or unknown); null when an item has no selling price yet (review of #850, issue #852).
     */
    static Long worth(List<PurchasingApi.PurchaseLine> lines, java.util.function.Function<UUID, Long> current) {
        long worth = 0;
        for (PurchasingApi.PurchaseLine l : lines) {
            long sell = l.sellMinor() != null ? l.sellMinor() : current.apply(l.productId());
            if (sell <= 0) {
                return null;
            }
            worth = Math.addExact(worth, Quantities.value(new BigDecimal(l.qtyTotal()), sell));
        }
        return worth;
    }

    // JUSTIFICATION-A3: the checks moved out of shown() so a unit test proves the no-principal case (review of #850).
    /**
     * Issue #821: whether the caller sees the worth of {@code p}. Never without a principal (an internal caller), on a voided
     * restock (its stock went back out, so it never sells) or on one the caller sees no line of; otherwise only with
     * {@code retail.profit.read} at every branch the caller sees it stock, as a branch-bound figure needs (ADR-017).
     */
    static boolean showsWorth(Purchase p, Optional<Principal> caller) {
        if (caller.isEmpty() || !"posted".equals(p.status()) || p.lines().isEmpty()) {
            return false;
        }
        Principal principal = caller.get();
        return principal.hasPermission("retail.profit.read")
                && p.lines().stream()
                        .flatMap(l -> l.qtyByBranch().stream())
                        .allMatch(b -> principal.may("retail.profit.read", b.branchId()));
    }

    // ---- Void a restock (issue #351, ADR-044) -----------------------------------------------

    static final int MIN_REASON = 5;
    static final String PURCHASE_VOID = "retail.purchase_void";

    @Transactional
    Outcome<Purchase> voidPurchase(String idempotencyKey, UUID id, VoidPurchaseRequest r) {
        return shown(idempotency.once(idempotencyKey, "POST", PATH + "/" + id + "/void", r, Purchase.class, () -> {
            Voidable purchase = voidable(id, r);
            lockItems(purchase.moved().stream().map(Recorded::productId));
            lockStock(new TreeMap<>(), purchase.moved());
            requireStillInStock(purchase);
            return voidNow(purchase, clock.today(tenant.profile().timezone()));
        }));
    }

    /** The reason an edited restock is voided with (issue #830). */
    static final String EDIT_REASON = "Edited: entered again with the changes";

    /**
     * Edit a delivery, the owner's old app's word (issue #830): in one transaction the restock is voided by {@link #voidNow}
     * (issue #351) and the request is recorded as a new restock whose note names the one it replaces, so a refusal of either
     * (its stock moved, an item switched off, a date not allowed) leaves the old restock as it was.
     * JUSTIFICATION-A3: the review of #830 asks the void and the new restock to be one server call; both steps are reused.
     */
    @Transactional
    Outcome<Purchase> replace(String idempotencyKey, UUID id, PurchaseRequest r) {
        return shown(idempotency.once(idempotencyKey, "POST", PATH + "/" + id + "/replace", r, Purchase.class, () -> {
            // Issue #1613: the price list before the items the void locks, the order every price list write takes.
            openWholesale(r);
            Voidable replaced = voidable(id, new VoidPurchaseRequest(EDIT_REASON));
            // One day for the void and the new purchase: every lock of both first (issue #1637).
            Held held = lockAndRead(r, replaced.moved());
            requireStillInStock(replaced);
            Purchase old = voidNow(replaced, held.now().today());
            String link = "Replaces " + old.purchaseNo() + ", edited";
            String typed = blankToNull(r.note());
            String note = typed == null || typed.equals(link) ? link : typed + ". " + link;
            // ADR-120: the edited delivery is a new entry; an earlier day is the owner's, with a reason. Edits stay
            // online
            // only (issue #812).
            return recorded(
                            r.with(
                                    r.supplierId(),
                                    r.purchasedOn(),
                                    note.length() > 300 ? note.substring(0, 300) : note,
                                    r.lines(),
                                    null),
                            held)
                    .made();
        }));
    }

    /**
     * Undoes a restock as a whole, once, in one transaction: the stock it added is taken out again (refused when some of it
     * was sold, used or moved since), its journal entries are reversed today, the product prices it set go back while it is
     * still the latest price event, and a row records who, when and why. Nothing is deleted: the restock shows as Voided.
     * Needs {@code retail.purchase.create} at every branch the restock added stock to. Locks: the restock, the supplier, the
     * products in id order, then the stock balances in branch and product order, as a restock takes them.
     */
    private Purchase voidNow(Voidable purchase, LocalDate today) {
        Purchase seen = purchase.seen();
        List<Recorded> moved = purchase.moved();
        String reason = purchase.reason();
        UUID id = seen.id();
        Principal principal = CurrentPrincipal.require();
        stock.record(
                today,
                moved.stream()
                        .map(m -> new Movement(
                                m.branchId(),
                                m.productId(),
                                "adjustment",
                                m.qty().negate(),
                                m.unitCostMinor(),
                                PURCHASE_VOID,
                                id,
                                m.sourceLineId(),
                                m.id(),
                                reason))
                        .toList());
        for (UUID entry : repo.entriesOf(id)) {
            books.reverse(entry, today, seen.purchaseNo(), PURCHASE_VOID + ":" + entry);
        }
        for (UUID productId :
                moved.stream().map(Recorded::productId).distinct().sorted().toList()) {
            catalogue.revertPurchasePrices(
                    productId, id, "Restock " + seen.purchaseNo() + " voided", repo.laterPurchase(productId, id));
        }
        repo.insertVoid(id, today, reason, principal.userId());
        audit.record(new AuditLog.Entry(
                "retail.purchase.voided",
                PURCHASE,
                id,
                null,
                Map.of("status", "posted"),
                Map.of("status", "voided", "reason", reason, "purchase_no", seen.purchaseNo())));
        // Review of #846: the answer says whether the restock has a receipt photo, as its read does.
        return withReceiptPhotos(List.of(
                        repo.find(id, principal.branchFilter(PERMISSION, null)).orElseThrow()))
                .getFirst();
    }

    /** A restock that may be voided, once its items and stock are locked and {@link #requireStillInStock} has passed. */
    private record Voidable(Purchase seen, List<Recorded> moved, String reason) {}

    /**
     * The checks of {@link #voidNow}, under the locks of the restock and its supplier. The caller then locks the items and the
     * stock, an edit those of both restocks as one set (issue #1698), and dates the void after them (issue #1637).
     */
    private Voidable voidable(UUID id, VoidPurchaseRequest request) {
        Principal principal = CurrentPrincipal.require();
        String reason = reasons.need(request.reason(), MIN_REASON, ChangeReasons.Fixed.VOIDED, "reason");
        Purchase seen = repo.find(id).orElseThrow(ApiException::notFound);
        List<Recorded> moved = stock.bySource(PURCHASE, id);
        List<UUID> touched =
                moved.stream().map(Recorded::branchId).distinct().sorted().toList();
        if (touched.stream().noneMatch(b -> principal.may(PERMISSION, b))) {
            throw ApiException.notFound();
        }
        if (!touched.stream().allMatch(b -> principal.may(PERMISSION, b))) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "This purchase added stock at a branch you do not manage, so only someone who manages every branch it"
                            + " touched can void it.");
        }
        repo.lockPurchase(id);
        // A closed branch, or one that keeps no goods, takes no stock movement and no entry (issue #329, ADR-041).
        touched.forEach(b -> branches.requireStocks(b, "branch_id"));
        if (seen.supplierId() != null) {
            repo.lockSupplier(seen.supplierId());
        }
        if (repo.voidOf(id).isPresent()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "purchase_voided",
                    "Purchase voided",
                    "This purchase has been voided already.");
        }
        if (repo.historical(id)) {
            throw ApiException.rule(
                    "purchase_historical",
                    "This purchase was imported from the old records, so it cannot be voided here. Use Change on the item"
                            + " in My stock instead.");
        }
        if (repo.paidAgainst(id)) {
            throw ApiException.rule(
                    "purchase_paid",
                    "A payment to the supplier has been recorded against this purchase. Reverse that payment first, then"
                            + " void the purchase.");
        }
        return new Voidable(seen, moved, reason);
    }

    /** Refuses the void when a shop no longer has what the restock added there. Called with those stock rows locked. */
    private void requireStillInStock(Voidable purchase) {
        Map<UUID, Map<UUID, BigDecimal>> added = new TreeMap<>();
        for (Recorded m : purchase.moved()) {
            added.computeIfAbsent(m.branchId(), k -> new TreeMap<>()).merge(m.productId(), m.qty(), BigDecimal::add);
        }
        for (Map.Entry<UUID, Map<UUID, BigDecimal>> branch : added.entrySet()) {
            for (Map.Entry<UUID, BigDecimal> product : branch.getValue().entrySet()) {
                BigDecimal onHand = stock.balance(branch.getKey(), product.getKey());
                if (onHand.compareTo(product.getValue()) < 0) {
                    ProductSnapshot p = catalogue.find(product.getKey()).orElseThrow();
                    throw ApiException.rule(
                            "purchase_stock_moved",
                            p.description() + ": this purchase added " + plain(product.getValue()) + " " + p.unit()
                                    + " but only " + plain(onHand) + " are in stock there now, because some were sold,"
                                    + " used or moved. It cannot be voided. Use Change on the item in My stock,"
                                    + " or count the stock.");
                }
            }
        }
    }

    private static String plain(BigDecimal qty) {
        return qty.stripTrailingZeros().toPlainString();
    }

    static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }
}
