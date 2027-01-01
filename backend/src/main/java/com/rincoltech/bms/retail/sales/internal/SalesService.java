package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.approvals.ApprovalWaiting;
import com.rincoltech.bms.core.approvals.Approvals;
import com.rincoltech.bms.core.approvals.Approvals.ActionRequest;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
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
import com.rincoltech.bms.kernel.DayWords;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.PushNotice;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.catalogue.PriceFloorCheckLimiter;
import com.rincoltech.bms.retail.catalogue.ReceiptPhotos;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.ProductSnapshot;
import com.rincoltech.bms.retail.catalogue.RetailPricing;
import com.rincoltech.bms.retail.sales.internal.CustomerOrdersRepository.StoredLine;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Customer;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerBalance;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerList;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerPricingRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Device;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Edit;
import com.rincoltech.bms.retail.sales.internal.SalesApi.EditLine;
import com.rincoltech.bms.retail.sales.internal.SalesApi.EditRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.OpenSale;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Payment;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PaymentList;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PaymentRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PaymentResult;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PriceFloorCheckRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PriceFloorCheckResult;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Resolution;
import com.rincoltech.bms.retail.sales.internal.SalesApi.ResolveRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.ResolvedLine;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Sale;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleLine;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleLineRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SalePage;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleWaiting;
import com.rincoltech.bms.retail.sales.internal.SalesApi.UpdateCustomerRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.VoidRequest;
import com.rincoltech.bms.retail.sales.internal.SalesPricing.Chosen;
import com.rincoltech.bms.retail.sales.internal.SalesPricing.Decision;
import com.rincoltech.bms.retail.sales.internal.SalesPricing.Held;
import com.rincoltech.bms.retail.sales.internal.SalesPricing.Sold;
import com.rincoltech.bms.retail.sales.internal.SalesRepository.Header;
import com.rincoltech.bms.retail.sales.internal.SalesRepository.LinePricing;
import com.rincoltech.bms.retail.sales.internal.SalesRepository.NewLine;
import com.rincoltech.bms.retail.sales.internal.SalesRepository.SoldLine;
import com.rincoltech.bms.retail.stock.CreditPeriods;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.EntryLocations;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.Quantities;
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
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Sales and credit buyers (FR-RET-04, FR-RET-05, FR-RET-11, FR-RET-14). A sale and everything it
 * causes (lines with their snapshots, stock movements, two journal entries, the audit row, the
 * idempotency key) commit together or not at all.
 */
@Service
class SalesService {

    static final String SALE = "retail.sale";
    static final String SALE_VOID = "retail.sale_void";
    static final String SALE_CREATE = "retail.sale.create";
    /** Who may see profit, and so be told the lowest price a minimum profit band allows (issue #1064). */
    static final String PROFIT_READ = "retail.profit.read";

    static final String PATH = "/api/v1/retail/sales";
    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 200;

    private final SalesRepository repo;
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
    private final SalesPricing pricing;
    private final RetailPricing priceLists;
    private final AccountsService accounts;
    private final ReturnsRepository returns;
    private final ApplicationEventPublisher events;
    // Lazy: the approvals module holds the void action, which calls back into this service on approval.
    private final Approvals approvals;
    private final EntryLocations locations;
    private final ReceiptPhotos receiptPhotos;
    private final PriceFloorCheckLimiter priceFloorCheckLimiter;
    private final ChangeReasons reasons;
    private final EntryDates entryDates;
    private final NewRecordRefs refs;
    private final Validator validator;

    SalesService(
            SalesRepository repo,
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
            SalesPricing pricing,
            RetailPricing priceLists,
            AccountsService accounts,
            ReturnsRepository returns,
            ApplicationEventPublisher events,
            @Lazy Approvals approvals,
            EntryLocations locations,
            ReceiptPhotos receiptPhotos,
            PriceFloorCheckLimiter priceFloorCheckLimiter,
            ChangeReasons reasons,
            EntryDates entryDates,
            NewRecordRefs refs,
            Validator validator) {
        this.refs = refs;
        this.validator = validator;
        this.reasons = reasons;
        this.entryDates = entryDates;
        this.locations = locations;
        this.receiptPhotos = receiptPhotos;
        this.priceFloorCheckLimiter = priceFloorCheckLimiter;
        this.approvals = approvals;
        this.events = events;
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
        this.pricing = pricing;
        this.priceLists = priceLists;
        this.accounts = accounts;
        this.returns = returns;
    }

    /** The general ledger account a payment method lands in (chapter 6 section 6.11.1). */
    static String accountFor(String method) {
        return switch (method) {
            case "cash" -> "cash_on_hand";
            case "mobile_money" -> "mobile_money";
            case "bank" -> "bank";
            case "credit" -> "trade_debtors";
            default -> throw new IllegalArgumentException(method);
        };
    }

    /** How far ahead of the server a device clock may be and still count as now (ADR-067 decision 6). */
    static final Duration CLOCK_SKEW = Duration.ofMinutes(5);

    /**
     * How far before prices_as_of a sale recorded offline may say it happened and still be dated as it says (ADR-067
     * decision 6); further before, the phone clock was behind.
     */
    static final Duration CLOCK_BEHIND_SKEW = Duration.ofMinutes(2);

    @Transactional
    Outcome<Sale> create(String idempotencyKey, SaleRequest request) {
        // Issue #1055 (ADR-151): a new item added on the phone offline is named by its temporary id until it is
        // recorded.
        // Issue #1055 (ADR-153): so is a customer added on the phone offline, resolved first too.
        SaleRequest r = withNewRecords(withNewItems(request), refs);
        // ADR-067: a sale already recorded with this client sale id is the same sale, whatever key it comes with, so a
        // send after the key expired, or with a new key after a lost answer, answers it again and does nothing.
        // Issue #769: it is looked up before the key, and the key's hash leaves out how the sale was delivered, so an
        // online request that got no answer in time and is sent again from the outbox under the same key with
        // occurred_at, recorded_offline and prices_as_of added is the same request, also while the first holds the key.
        if (r.clientSaleId() != null && idempotencyKey != null && !idempotencyKey.isBlank()) {
            Optional<Sale> found = recordedAs(r);
            if (found.isPresent()) {
                return new Outcome<>(found.get(), true);
            }
        }
        boolean[] earlier = {false};
        Outcome<Sale> outcome = idempotency.once(idempotencyKey, "POST", PATH, keyed(r), Sale.class, () -> {
            if (r.clientSaleId() != null) {
                Optional<Sale> found = recordedAs(r);
                if (found.isPresent()) {
                    earlier[0] = true;
                    return found.get();
                }
            }
            return record(r);
        });
        return earlier[0] ? new Outcome<>(outcome.body(), true) : outcome;
    }

    /**
     * Issue #1055 (ADR-151): the request with each temporary id a phone gave a new item replaced by the item it became. A sale
     * kept offline that names an item the server has not recorded is refused in plain words (new_item_not_recorded).
     */
    private SaleRequest withNewItems(SaleRequest r) {
        if (r.lines() == null || r.lines().isEmpty()) {
            return r;
        }
        return withRefs(r, catalogue.resolveNewItems(productIds(r)));
    }

    /**
     * The request naming the customer (issue #1055, ADR-153) and the price list (issue #1613, ADR-243) a temporary id became,
     * or the request itself.
     */
    static SaleRequest withNewRecords(SaleRequest r, NewRecordRefs refs) {
        UUID customer = refs.resolved(NewRecordRefs.Kind.CUSTOMER, r.customerId());
        UUID priceList = refs.resolved(NewRecordRefs.Kind.PRICE_LIST, r.priceListId());
        if (Objects.equals(customer, r.customerId()) && Objects.equals(priceList, r.priceListId())) {
            return r;
        }
        return new SaleRequest(
                r.branchId(),
                r.saleDate(),
                r.paymentMethod(),
                customer,
                r.buyerName(),
                r.buyerContact(),
                r.dueDate(),
                priceList,
                r.creditOverrideReason(),
                r.lines(),
                r.clientSaleId(),
                r.occurredAt(),
                r.recordedOffline(),
                r.pricesAsOf(),
                r.location(),
                r.creditOverConfirmed());
    }

    /** The product ids the lines of a request name. */
    static List<UUID> productIds(SaleRequest r) {
        return r.lines() == null
                ? List.of()
                : r.lines().stream()
                        .filter(Objects::nonNull)
                        .map(SaleLineRequest::productId)
                        .toList();
    }

    /** The request with each temporary id among {@code refs} replaced by the item it became (issue #1055). */
    static SaleRequest withRefs(SaleRequest r, Map<UUID, UUID> refs) {
        if (refs.isEmpty() || r.lines() == null) {
            return r;
        }
        List<SaleLineRequest> lines = r.lines().stream()
                .map(l -> l == null
                        ? null
                        : new SaleLineRequest(
                                RetailCatalogue.resolved(refs, l.productId()),
                                l.qty(),
                                l.unitPriceMinor(),
                                l.unitId(),
                                l.priceOverrideReason()))
                .toList();
        return new SaleRequest(
                r.branchId(),
                r.saleDate(),
                r.paymentMethod(),
                r.customerId(),
                r.buyerName(),
                r.buyerContact(),
                r.dueDate(),
                r.priceListId(),
                r.creditOverrideReason(),
                lines,
                r.clientSaleId(),
                r.occurredAt(),
                r.recordedOffline(),
                r.pricesAsOf(),
                r.location(),
                r.creditOverConfirmed());
    }

    /**
     * What the Idempotency-Key covers: a request with a client sale id without its delivery fields (issue #769), and never
     * where the phone was (ADR-122), so a retry from a phone that has moved is the same request.
     */
    static SaleRequest keyed(SaleRequest r) {
        boolean device = r.clientSaleId() != null;
        return new SaleRequest(
                r.branchId(),
                r.saleDate(),
                r.paymentMethod(),
                r.customerId(),
                r.buyerName(),
                r.buyerContact(),
                r.dueDate(),
                r.priceListId(),
                r.creditOverrideReason(),
                r.lines(),
                r.clientSaleId(),
                device ? null : r.occurredAt(),
                device ? null : r.recordedOffline(),
                device ? null : r.pricesAsOf(),
                null,
                r.creditOverConfirmed());
    }

    /**
     * The sale recorded with this request's client sale id, when the caller made it with the same request; 422 when someone
     * else did, or when the request differs from the one recorded (a changed sale is never answered with the old one). One that
     * is only written otherwise, with the price that was charged or without it, is the same sale (issue #1801).
     */
    private Optional<Sale> recordedAs(SaleRequest r) {
        Optional<SalesRepository.ByClient> found = repo.byClientSaleId(r.clientSaleId());
        if (found.isEmpty()) {
            return Optional.empty();
        }
        if (!found.get().createdBy().equals(CurrentPrincipal.require().userId())) {
            throw ApiException.rule(
                    "client_sale_id_reused", "This client sale id belongs to a sale someone else recorded.");
        }
        Sale sale = repo.find(found.get().saleId(), false).orElseThrow().sale();
        String hash = found.get().requestHash();
        if (hash != null && !hash.equals(requestHash(r)) && !asCharged(sale, r)) {
            throw ApiException.rule(
                    "client_sale_conflict",
                    "A different sale was already recorded with this client sale id. Start a new sale for the changes.");
        }
        return Optional.of(visible(sale));
    }

    private boolean asCharged(Sale sale, SaleRequest request) {
        SaleRequest r = SameSale.inOwnUnits(request, this::ownUnit);
        return SameSale.asCharged(sale, r, l -> priceNow(r, l));
    }

    private UUID ownUnit(UUID productId) {
        return catalogue.find(productId).map(ProductSnapshot::unitId).orElse(null);
    }

    /**
     * The sale of this request, recorded by another copy of it while this one waited for the key (issue #1803): two copies of
     * one sale that are written otherwise have two hashes, so to the key they are two requests, and only the sale itself can
     * say that they are one. Asked in a transaction of its own, after the refused one is rolled back.
     */
    @Transactional(readOnly = true)
    Optional<Sale> recordedMeanwhile(SaleRequest request) {
        return request.clientSaleId() == null
                ? Optional.empty()
                : recordedAs(withNewRecords(withNewItems(request), refs));
    }

    /**
     * What a sale of this request would charge now for a line it sends without a price, by the same list and rules as {@link
     * #priceLines}; null when the sale would be refused for it.
     */
    private Long priceNow(SaleRequest r, SaleLineRequest l) {
        ProductSnapshot p = catalogue.find(l.productId()).orElse(null);
        if (p == null) {
            return null;
        }
        PackUnit pack = null;
        BigDecimal baseQty = l.qty();
        if (l.unitId() != null) {
            pack = catalogue.packUnit(p.id(), l.unitId()).orElse(null);
            baseQty = pack == null
                    ? null
                    : Quantities.toBase(l.qty(), pack.factor()).orElse(null);
            if (baseQty == null) {
                return null;
            }
        }
        long own = walkInPrice(p, pack);
        if (!pricing.on()) {
            return r.priceListId() == null ? own : null;
        }
        Customer buyer =
                r.customerId() == null ? null : repo.customer(r.customerId()).orElse(null);
        if (r.priceListId() != null && !pricing.usable(r.branchId(), r.priceListId(), buyer)) {
            return null;
        }
        Chosen list = pricing.choose(r.branchId(), r.priceListId(), buyer, new ArrayList<>());
        LocalDate day = r.saleDate() != null
                ? r.saleDate()
                : clock.today(tenant.profile().timezone());
        Decision d = pricing.decide(list, new Sold(p.id(), p.unitId(), pack, l.qty(), baseQty, own), day);
        return d.refused() ? null : d.priceMinor();
    }

    /**
     * The fingerprint of a request with a client sale id (ADR-067 decision 5): the SHA-256 of a fixed canonical text of what
     * the sale is (the branch, the payment method, the credit buyer, and per line the item, the pack, the quantity and the
     * price), never of how it was delivered or worded, so a sale whose answer was lost and that is sent again from the outbox
     * is the same request, a new field on the request changes nothing, and a changed sale is not the same.
     */
    static String requestHash(SaleRequest r) {
        StringBuilder text = new StringBuilder("v1")
                .append('|')
                .append(r.branchId())
                .append('|')
                .append(r.paymentMethod())
                .append('|')
                .append(r.customerId());
        for (SaleLineRequest l : r.lines()) {
            text.append("|line:")
                    .append(l.productId())
                    .append(',')
                    .append(l.unitId())
                    .append(',')
                    .append(
                            l.qty() == null
                                    ? null
                                    : l.qty().stripTrailingZeros().toPlainString())
                    .append(',')
                    .append(l.unitPriceMinor());
        }
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256")
                            .digest(text.toString().getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A clash found while recording a sale made offline, written once the sale exists (ADR-067 decision 7). */
    record PendingClash(Integer lineNo, UUID productId, String kind, String words, Long leastTotalMinor) {

        PendingClash(Integer lineNo, UUID productId, String kind, String words) {
            this(lineNo, productId, kind, words, null);
        }
    }

    /** FR-RET-04, FR-RET-05, FR-RET-11. */
    Sale record(SaleRequest r) {
        return record(r, null, null);
    }

    /**
     * A line sold at a price agreed before: how that price was chosen ({@code source}, and for a changed price who changed it).
     * {@code kept}, when not null, is written on the sale line as it is, so a changed price is measured from the price it was
     * changed from and never from today's (issue #1660). {@code needsNoListPrice}: a strict list without a price for the item
     * does not refuse the line (issue #1656). {@code qtyChanged}: the price was agreed for another quantity, so it is held as a
     * new one is, unless the owner had it for the new quantity on that day (issue #1787). {@code savedCostMinor}: the
     * buying price saved when the price was given, null for none; the price is enough when that one or today's allows it (issues #1790, #1804).
     * {@code ordered}: how the price was chosen when a customer order was taken, null for a line of no order. Its list goes on the sale line, whatever the list says at delivery (issue #1820).
     */
    record Agreement(
            String source,
            UUID overriddenBy,
            LinePricing kept,
            boolean needsNoListPrice,
            boolean qtyChanged,
            Long savedCostMinor,
            LinePricing ordered) {

        /** A line of a sale being corrected, whose price stays. */
        Agreement(String source, UUID overriddenBy, LinePricing kept, boolean qtyChanged, Long savedCostMinor) {
            this(source, overriddenBy, kept, false, qtyChanged, savedCostMinor, null);
        }

        /**
         * A line of a customer order, as stored; {@code inPieces} when it is sold in the item's own unit because pack sizes were
         * turned off since. A stored price of 0 is an agreed one only when a list held it or somebody changed the price to it
         * (issue #1660). Any other was not priced yet, or the line does not say who set it: it is refused as a new one is.
         */
        static Agreement ofOrder(StoredLine l, boolean inPieces) {
            boolean changed = "override".equals(l.priceSource());
            // Taken while price lists were off, it was the price of no list.
            LinePricing ordered = l.pricing() == null
                    ? new LinePricing(null, null, null, l.unitPriceMinor(), null, null)
                    : inPieces ? perPiece(l) : l.pricing();
            return new Agreement(
                    l.priceSource(),
                    l.overriddenBy(),
                    changed ? ordered : null,
                    l.unitPriceMinor() > 0 || changed || "list".equals(l.priceSource()),
                    false,
                    null,
                    ordered);
        }

        /** Its price came from another list than {@code today}'s, null being the normal price (issue #1820). */
        boolean fromAnotherList(UUID today) {
            return ordered != null && !Objects.equals(ordered.priceListId(), today);
        }

        /** How a line ordered in a pack was priced, per piece: worked out as its own price per piece is. */
        private static LinePricing perPiece(StoredLine l) {
            LinePricing p = l.pricing();
            return new LinePricing(
                    p.source(),
                    p.priceListId(),
                    p.breakMinQty() == null
                            ? null
                            : p.breakMinQty().multiply(l.baseQty()).divide(l.qty(), 3, RoundingMode.HALF_UP),
                    Quantities.perBase(Quantities.value(l.qty(), p.resolvedUnitPriceMinor()), l.baseQty()),
                    p.overrideReason(),
                    p.overriddenBy());
        }
    }

    /**
     * As {@link #record(SaleRequest)}, for the delivery of a customer order (issue #385, ADR-052): {@code creditDelta}, when not
     * null, is added to the sale's total to give what actually goes on the buyer's credit (less the part paid at the door, plus a
     * delivery fee left on the account), the amount the credit limit is checked against; {@code agreements}, one per line, means
     * the lines carry the prices agreed when the order was taken, already checked then, so the price floor, the price override
     * permission and the inactive product are not checked again (the stock is). A price changed when the order was taken stays an
     * override, for the person who changed it, with the price it was changed from; an agreed price that today's price list would
     * price otherwise, or has no price for, is order_agreed, which the Controls page does not count again. The sale line names the
     * list the price was agreed at, or none when it was the normal price (issue #1820). Every other rule of a sale holds.
     */
    Sale record(SaleRequest r, Long creditDelta, List<Agreement> agreements) {
        return record(r, creditDelta, agreements, null, null);
    }

    /**
     * As above; {@code replaces}, when not null, is the voided sale this one corrects (issue #1010): it keeps the date the
     * request names and the original's seller, so the seller's own figures and reports do not move, and its stock
     * movements, journal entries and cash book money are dated today, the day of the edit. An edit is a correction, not
     * the entry of an earlier day, so it asks for no backdate permission (ADR-120): recording a sale never checks one.
     * {@code numbered}: the sale number an edit took before its void (issue #1716), else null and it is taken here.
     */
    private Sale record(SaleRequest r, Long creditDelta, List<Agreement> agreements, Sale replaces, String numbered) {
        // ADR-067 decision 8: the refused offline sale's row is locked to the commit, so a manager's discard running
        // now
        // either finishes first and refuses this sale, or waits and finds it recorded. A discarded one is never
        // recorded.
        if (r.clientSaleId() != null
                && repo.lockFailure(r.clientSaleId())
                        .filter("discarded"::equals)
                        .isPresent()) {
            throw ApiException.rule(
                    "offline_sale_discarded",
                    "A manager discarded this sale, so it is not recorded. It is removed from the phone.");
        }
        boolean agreed = agreements != null;
        UUID branch = branches.resolveStocking("retail.sale.create", r.branchId());
        // A store never sells (ADR-048, ADR-104).
        branches.requireSells(branch, "branch_id");
        LocalDate today = clock.today(tenant.profile().timezone());
        boolean offline = r.offline();
        boolean credit = r.paymentMethod().equals("credit");
        List<PendingClash> clashes = offline ? new ArrayList<>() : null;
        // A phone clock ahead of the server cannot date its prices in the future: they are as of now at the latest.
        Instant pricesAsOf =
                r.pricesAsOf() == null || r.pricesAsOf().isBefore(clock.now()) ? r.pricesAsOf() : clock.now();
        Instant occurredAt = occurredAt(r, pricesAsOf, clashes);
        LocalDate occurredOn = occurredAt == null
                ? null
                : LocalDate.ofInstant(occurredAt, tenant.profile().timezone());
        if (occurredOn != null && r.saleDate() != null && !r.saleDate().equals(occurredOn)) {
            throw ApiException.rule(
                    "sale_date_mismatch",
                    "The sale date is not the day the sale happened (" + DayWords.of(occurredOn) + ").");
        }
        LocalDate saleDate = occurredOn != null ? occurredOn : r.saleDate() == null ? today : r.saleDate();
        // Issue #1010: an edit keeps the sale's day for its reports, but never writes into a day already counted.
        LocalDate bookDate = replaces == null ? saleDate : today;
        List<FieldProblem> problems = new ArrayList<>();
        if (saleDate.isAfter(today)) {
            problems.add(new FieldProblem("sale_date", "invalid", "A sale cannot be dated in the future."));
        }
        if (offline && credit) {
            // ADR-067 decision 1: the buyer's limit cannot be checked on a phone with no network.
            throw ApiException.rule(
                    "offline_credit_sale", "A credit sale cannot be made offline. Record it again when online.");
        }
        String buyerName = blankToNull(r.buyerName());
        Customer buyer =
                r.customerId() == null ? null : repo.customer(r.customerId()).orElse(null);
        if (r.customerId() != null && buyer == null) {
            problems.add(new FieldProblem("customer_id", "unknown_customer", "No such customer."));
        }
        // ADR-033, issue #196: with customer accounts on, a credit sale names a customer record. A typed name alone
        // would
        // dodge every limit (V11 allowed it), so it is refused.
        boolean accountsOn = credit && accounts.on();
        if (accountsOn && r.customerId() == null) {
            throw ApiException.rule(
                    "customer_required", "A credit sale names a customer from the list; a typed name is not enough.");
        }
        if (credit && r.customerId() == null && buyerName == null) {
            problems.add(new FieldProblem("customer_id", "required", "A credit sale names its buyer."));
        }
        if (!credit && r.dueDate() != null) {
            problems.add(new FieldProblem("due_date", "invalid", "Only a credit sale has a payment date."));
        }
        if (r.dueDate() != null && r.dueDate().isBefore(saleDate)) {
            problems.add(new FieldProblem("due_date", "invalid", "The payment date cannot be before the sale."));
        }
        // The buyer's row is locked before any stock balance is (spec 5.2), so that two shops selling to one buyer
        // queue
        // here and the limit is checked against what the first one sold.
        AccountsService.SaleAccount account = accountsOn && buyer != null ? accounts.lockForSale(buyer.id()) : null;
        LocalDate dueDate = r.dueDate() != null || account == null ? r.dueDate() : account.dueDate(saleDate);
        String currency = tenant.profile().currency();
        Principal principal = CurrentPrincipal.require();
        // ADR-079: the balance rows are locked, in product order, before the lines read the branch's average cost, so a
        // delivery committing meanwhile cannot leave the sale costed at the average it replaced.
        lockStock(branch, r.lines());
        Priced priced = priceLines(
                branch,
                saleDate,
                buyer,
                r.priceListId(),
                r.lines(),
                problems,
                agreements,
                clashes,
                pricesAsOf,
                occurredAt);
        Chosen list = priced.list();
        List<NewLine> lines = priced.lines();
        long total = lines.stream().mapToLong(NewLine::lineTotalMinor).reduce(0, Math::addExact);
        long cost = lines.stream().mapToLong(NewLine::lineCostMinor).reduce(0, Math::addExact);
        AccountsService.Override creditOverride = account == null
                ? null
                : accounts.enforceLimit(
                        buyer.id(),
                        account,
                        creditDelta == null ? total : Math.addExact(total, creditDelta),
                        branch,
                        r.creditOverrideReason(),
                        Boolean.TRUE.equals(r.creditOverConfirmed()));
        UUID id = UUID.randomUUID();
        UUID by = principal.userId();
        String saleNo = numbered == null ? nextSaleNo() : numbered;
        Sale header = new Sale(
                id,
                saleNo,
                branch,
                saleDate,
                r.paymentMethod(),
                r.customerId(),
                buyerName,
                blankToNull(r.buyerContact()),
                dueDate,
                "completed",
                currency,
                total,
                credit ? 0 : total,
                credit ? total : 0,
                cost,
                total - cost,
                list == null ? null : list.id(),
                list == null ? null : list.name(),
                List.of(),
                false,
                null,
                replaces == null ? by : replaces.createdBy(),
                null,
                null,
                null,
                1,
                null,
                false,
                null,
                r.clientSaleId() == null ? null : new Device(r.clientSaleId(), occurredAt, offline, List.of()),
                false,
                replaces == null ? null : new Edit(replaces.id(), null, null, null, today),
                null,
                null);
        try {
            repo.insert(header, r.clientSaleId() == null ? null : requestHash(r));
        } catch (DuplicateKeyException e) {
            // ADR-067: another send of the same client sale id is being recorded right now; its retry finds the sale.
            // Any other unique violation is not that race and keeps its own error.
            if (r.clientSaleId() == null || !String.valueOf(e.getMessage()).contains("retail_sales_client_sale_id")) {
                throw e;
            }
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "client_sale_in_progress",
                    "Sale in progress",
                    "This sale is being recorded by another request; try again shortly.");
        }
        lines.forEach(l -> repo.insertLine(id, l));
        // ADR-122: where the phone was, online or offline, when it said; never in the audit entry or the request hash.
        locations.record(EntryLocations.SALE, id, branch, r.location());
        List<Movement> movements = lines.stream()
                .map(l -> new Movement(
                        branch,
                        l.productId(),
                        "sale",
                        l.qty().negate(),
                        l.unitCostMinor(),
                        SALE,
                        id,
                        l.id(),
                        null,
                        null))
                .toList();
        if (offline) {
            // ADR-067 decision 7: the money was taken, so stock the branch did not have is written and flagged.
            for (StockLedger.Shortfall f : stock.recordAllowingShortfall(bookDate, movements)) {
                NewLine l = lines.get(f.index());
                clashes.add(new PendingClash(l.lineNo(), l.productId(), "stock_short", shortWords(f, l.qty())));
            }
        } else {
            stock.record(bookDate, movements);
        }
        Leg receivable = Leg.debit(accountFor(r.paymentMethod()), total);
        if (credit) {
            receivable = receivable.withSubledger(SALE, id);
        }
        UUID saleEntry = books.post(new Posting(
                        branch,
                        bookDate,
                        saleNo,
                        "Sale " + saleNo,
                        SALE,
                        id,
                        "retail.sale:" + id,
                        List.of(receivable, Leg.credit("sales_revenue", total))))
                .map(PostedEntry::entryId)
                .orElse(null);
        UUID costEntry = books.post(new Posting(
                        branch,
                        bookDate,
                        saleNo,
                        "Cost of sale " + saleNo,
                        SALE,
                        id,
                        "retail.sale_cost:" + id,
                        List.of(Leg.debit("cost_of_goods_sold", cost), Leg.credit("inventory", cost))))
                .map(PostedEntry::entryId)
                .orElse(null);
        repo.setEntries(id, saleEntry, costEntry);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("sale_no", saleNo);
        after.put("payment_method", r.paymentMethod());
        after.put("total_minor", total);
        after.put("lines", lines.size());
        if (list != null) {
            after.put("price_list_id", list.id());
        }
        // Issue #195: every changed price is in the audit entry of the sale, with the price the list resolved and why.
        List<Map<String, Object>> overrides = lines.stream()
                .filter(l -> l.pricing() != null && l.pricing().source().equals("override"))
                .map(l -> {
                    Map<String, Object> o = new LinkedHashMap<>();
                    o.put("line_no", l.lineNo());
                    o.put("product_id", l.productId());
                    if (l.pricing().priceListId() != null) {
                        o.put("price_list_id", l.pricing().priceListId());
                    }
                    o.put("resolved_unit_price_minor", l.pricing().resolvedUnitPriceMinor());
                    o.put("unit_price_minor", l.saleUnitId() == null ? l.unitPriceMinor() : l.saleUnitPriceMinor());
                    o.put("reason", l.pricing().overrideReason());
                    return o;
                })
                .toList();
        if (!overrides.isEmpty()) {
            after.put("price_overrides", overrides);
        }
        if (creditOverride != null) {
            // The sale went above the buyer's limit with a reason, by someone who may: said in the sale's own entry and
            // in an entry of its own that a search for overrides finds.
            after.put("credit_override", creditOverride.asMap());
            audit.record(
                    AuditLog.Entry.created("retail.credit.limit_overridden", SALE, id, branch, creditOverride.asMap()));
        }
        if (r.clientSaleId() != null) {
            after.put("client_sale_id", r.clientSaleId());
            // A refused offline sale reported earlier (ADR-067 decision 8) is closed by the sale it became.
            repo.closeFailure(r.clientSaleId(), id);
        }
        if (offline) {
            after.put("recorded_offline", true);
            after.put("occurred_at", occurredAt.toString());
            if (!clashes.isEmpty()) {
                after.put(
                        "clashes",
                        clashes.stream().map(PendingClash::kind).distinct().toList());
            }
        }
        audit.record(AuditLog.Entry.created("retail.sale.created", SALE, id, branch, after));
        if (offline && !clashes.isEmpty()) {
            clashes.forEach(c ->
                    repo.insertClash(id, branch, c.lineNo(), c.productId(), c.kind(), c.words(), c.leastTotalMinor()));
            // The administrators and the branch's managers with a device are told, once per sale (ADR-050, ADR-067).
            events.publishEvent(new PushNotice(
                    "retail.sale_clash",
                    id.toString(),
                    new PushNotice.Holders(OfflineSalesService.RESOLVE, branch, null),
                    Map.of("branch_id", branch.toString(), "path", "/staff/retail/sales")));
        }
        return visible(repo.find(id, false).orElseThrow().sale());
    }

    /** The balance rows of the lines' items, in item order; every sale takes them before its number. */
    private void lockStock(UUID branch, List<SaleLineRequest> lines) {
        lines.stream()
                .map(SaleLineRequest::productId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .sorted()
                .filter(id -> catalogue.find(id).isPresent())
                .forEach(id -> stock.lock(branch, id));
    }

    /** The next sale number. Nobody else gets one until this transaction ends; one that is refused gives it back. */
    private String nextSaleNo() {
        return "RS%08d".formatted(sequences.next("retail_sale_no"));
    }

    /**
     * When the sale happened (ADR-067 decision 6): null when the request does not say; up to {@link #CLOCK_SKEW} ahead is now;
     * further ahead an online request is refused and a sale recorded offline is dated now with a clock_ahead clash. A sale
     * recorded offline that says it happened before prices_as_of (the server's time when the phone last saved its prices)
     * had a phone clock behind: it is dated now with a clock_behind clash, never refused for a closed period because of it.
     */
    private Instant occurredAt(SaleRequest r, Instant pricesAsOf, List<PendingClash> clashes) {
        List<FieldProblem> problems = new ArrayList<>();
        if (r.offline() && r.clientSaleId() == null) {
            problems.add(
                    new FieldProblem("client_sale_id", "required", "A sale recorded offline carries its client id."));
        }
        if (r.offline() && r.occurredAt() == null) {
            problems.add(new FieldProblem("occurred_at", "required", "A sale recorded offline says when it happened."));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        if (r.occurredAt() == null) {
            return null;
        }
        Instant now = clock.now();
        // Within CLOCK_BEHIND_SKEW of prices_as_of is the ordinary gap between two clocks, not a phone clock behind.
        if (clashes != null && pricesAsOf != null && r.occurredAt().isBefore(pricesAsOf.minus(CLOCK_BEHIND_SKEW))) {
            clashes.add(new PendingClash(
                    null,
                    null,
                    "clock_behind",
                    "The phone's clock was behind: the sale said it happened before the phone last saved its prices"
                            + " from the server, so it is dated when it reached the server."));
            return now;
        }
        if (!r.occurredAt().isAfter(now.plus(CLOCK_SKEW))) {
            return r.occurredAt().isAfter(now) ? now : r.occurredAt();
        }
        if (clashes == null) {
            throw ApiException.rule("occurred_at_in_future", "The time of the sale is in the future. Check the clock.");
        }
        long minutes = Duration.between(now, r.occurredAt()).toMinutes();
        clashes.add(new PendingClash(
                null,
                null,
                "clock_ahead",
                "The phone's clock was " + minutes
                        + " minutes ahead, so the sale is dated when it reached the server."));
        return now;
    }

    /** The words of a stock clash: what the branch had, what the sale took, and what it has now. Never a cost. */
    private String shortWords(StockLedger.Shortfall f, BigDecimal qty) {
        String item =
                catalogue.find(f.productId()).map(ProductSnapshot::description).orElse("An item");
        String kept = f.reserved().signum() > 0
                ? ", of which " + Quantities.format(f.reserved()) + " were kept for customer orders"
                : "";
        return item + " had " + Quantities.format(f.before()) + " in stock at this branch" + kept + " when this offline"
                + " sale reached the server; it took " + Quantities.format(qty) + ", so the stock is now "
                + Quantities.format(f.before().subtract(qty)) + ". Count it and correct it.";
    }

    /** The lines of a sale or a quotation, priced and checked, and the list that priced them (null when none applied). */
    record Priced(Chosen list, List<NewLine> lines) {}

    /**
     * The server side of pricing a set of lines for {@code buyer} (ADR-033, issues #194 and #195): pack units, the
     * resolved price and any override, the price floor. A sale takes this before it moves stock; a quotation takes it
     * to offer the same prices a sale would take. Field problems are thrown as one validation error.
     */
    Priced priceLines(
            UUID branch,
            LocalDate saleDate,
            Customer buyer,
            UUID priceListId,
            List<SaleLineRequest> requests,
            List<FieldProblem> problems) {
        return priceLines(branch, saleDate, buyer, priceListId, requests, problems, null);
    }

    Priced priceLines(
            UUID branch,
            LocalDate saleDate,
            Customer buyer,
            UUID priceListId,
            List<SaleLineRequest> requests,
            List<FieldProblem> problems,
            List<Agreement> agreements) {
        return priceLines(branch, saleDate, buyer, priceListId, requests, problems, agreements, null, null, null);
    }

    /**
     * As above; {@code agreements} prices lines a customer order agreed on (issue #385): see {@link #record(SaleRequest, Long, List)}.
     * An entry may be null: that line is priced as a new one with every rule checked (a change of an order's items, issue #393,
     * where only the lines left as they were carry an agreement). With {@code clashes} not null the lines are those of a sale
     * recorded offline (ADR-067 decision 7): an item switched off, a price that changed and a price not above cost are added
     * there instead of refused, and the line keeps the price the device charged. {@code occurredAt} is when that sale was made.
     */
    Priced priceLines(
            UUID branch,
            LocalDate saleDate,
            Customer buyer,
            UUID priceListId,
            List<SaleLineRequest> requests,
            List<FieldProblem> problems,
            List<Agreement> agreements,
            List<PendingClash> clashes,
            Instant pricesAsOf,
            Instant occurredAt) {
        boolean offline = clashes != null;
        String offlineReason = offline ? offlineReason(pricesAsOf) : null;
        String currency = tenant.profile().currency();
        Principal principal = CurrentPrincipal.require();
        boolean priced = pricing.on();
        // Issue #1613 (ADR-243): goods sold with no network are gone, so a list that is off, unknown or not this
        // seller's by
        // now never refuses the sale: it is recorded as charged and marked, as an item switched off meanwhile is. What
        // the
        // phone charged is still held against that list, so a figure it never had is a typed one.
        boolean listGone = offline && priceListId != null && (!priced || !pricing.usable(branch, priceListId, buyer));
        boolean listUnknown = listGone && !pricing.known(priceListId);
        UUID asked = listGone ? null : priceListId;
        if (!priced && asked != null) {
            problems.add(new FieldProblem(
                    "price_list_id", "capability_not_enabled", "Price lists are not enabled for this business."));
        }
        Chosen list = priced ? pricing.choose(branch, asked, buyer, problems) : null;
        List<NewLine> lines = new ArrayList<>();
        List<ToHold> toHold = new ArrayList<>();
        for (int i = 0; i < requests.size(); i++) {
            SaleLineRequest l = requests.get(i);
            Agreement agreement = agreements == null ? null : agreements.get(i);
            boolean agreed = agreement != null;
            String field = "lines[" + i + "]";
            ProductSnapshot p = catalogue.find(l.productId()).orElse(null);
            if (p == null) {
                problems.add(new FieldProblem(field + ".product_id", "unknown_product", "No such product."));
                continue;
            }
            if (!p.active() && !agreed && offline) {
                clashes.add(new PendingClash(
                        i + 1,
                        p.id(),
                        "item_inactive",
                        p.description() + " was switched off while this sale was offline; it is recorded as sold."));
            } else if (!p.active() && !agreed) {
                problems.add(new FieldProblem(
                        field + ".product_id",
                        "product_inactive",
                        "This item is inactive, so it cannot be sold. Switch it on again on the Items screen first."));
                continue;
            }
            if (!p.currency().equals(currency)) {
                problems.add(new FieldProblem(field + ".product_id", "currency_mismatch", "Priced in " + p.currency()));
                continue;
            }
            if (!Quantities.exact(l.qty())) {
                problems.add(new FieldProblem(field + ".qty", "invalid", "At most three decimal places."));
                continue;
            }
            SaleUnit unit = saleUnit(field, p, l.unitId(), l.qty(), problems, agreed, clashes, i + 1);
            if (unit == null) {
                continue;
            }
            PackUnit pack = unit.pack();
            long defaultPrice = walkInPrice(p, pack);
            long price = l.unitPriceMinor() == null ? defaultPrice : l.unitPriceMinor();
            // ADR-067 decision 11: offline, the price rules of an online sale. A device price stands when it is the
            // catalogue or pack price in force when the phone saved its prices (or today's), or when the seller may
            // change prices and gave a reason; any other is recorded as charged with a price_typed clash.
            Sold sold = new Sold(p.id(), p.unitId(), pack, l.qty(), unit.baseQty(), defaultPrice);
            OfflinePrice offlinePrice = offline && l.unitPriceMinor() != null
                    ? offlinePrice(p, pack, l, defaultPrice, pricesAsOf, branch, principal)
                    : null;
            // Issue #1613: a price of the list chosen on the phone is one the phone had saved, as the item's own is.
            // Where changed prices need no reason, one that says none may be either, so it is looked up all the same.
            if ((offlinePrice == OfflinePrice.TYPED
                            || offlinePrice == OfflinePrice.ALLOWED && blankToNull(l.priceOverrideReason()) == null)
                    && pricing.hadPrice(
                            listGone ? priceListId : list == null ? null : list.id(),
                            sold,
                            l.unitPriceMinor(),
                            pricesAsOf)) {
                offlinePrice = OfflinePrice.PHONE;
            } else if (listUnknown && offlinePrice != OfflinePrice.PHONE && offlinePrice != null) {
                // Nobody can say what that list held, so the price is not passed as one the seller may give either.
                offlinePrice = OfflinePrice.TYPED;
            }
            if (!priced && offlinePrice == OfflinePrice.TYPED) {
                clashes.add(typedClash(i + 1, p, listUnknown));
            } else if (!priced && offlinePrice == OfflinePrice.PHONE && l.unitPriceMinor() != defaultPrice) {
                clashes.add(priceClash(i + 1, p, "its price is different now"));
            }
            LinePricing linePricing = null;
            Decision decided = null;
            if (priced) {
                // ADR-033, issue #195: the server resolves the price; a different typed price is an override.
                boolean devicePrice = offline && l.unitPriceMinor() != null;
                Decision d = devicePrice
                        ? pricing.decideOffline(list, sold, saleDate, l.unitPriceMinor())
                        : pricing.decide(list, sold, saleDate);
                decided = d;
                if (d.refused() && !devicePrice && !(agreed && agreement.needsNoListPrice())) {
                    throw ApiException.rule(
                            "no_price_in_list",
                            "The price list " + list.name() + " has no price for " + p.description() + " on line "
                                    + (i + 1) + ".");
                }
                price = d.priceMinor();
                String source = d.source();
                String reason = null;
                UUID overriddenBy = null;
                UUID fromList = d.listId();
                BigDecimal fromBreak = d.breakMinQty();
                if (agreement != null && "override".equals(agreement.source()) && l.unitPriceMinor() != null) {
                    // A price changed when the customer order was taken (issue #385): an override once, for whoever
                    // changed it.
                    price = l.unitPriceMinor();
                    source = "override";
                    reason = blankToNull(l.priceOverrideReason());
                    overriddenBy = agreement.overriddenBy();
                } else if (agreed
                        && l.unitPriceMinor() != null
                        && (d.refused()
                                || l.unitPriceMinor() != d.priceMinor()
                                || agreement.fromAnotherList(d.listId()))) {
                    // The price agreed on the order, which today's list would price otherwise or has no price for: it
                    // is
                    // kept, and is not a new change. So is the list it was agreed at, or none for the normal price.
                    price = l.unitPriceMinor();
                    source = "order_agreed";
                    reason = blankToNull(l.priceOverrideReason());
                    if (agreement.ordered() != null) {
                        fromList = agreement.ordered().priceListId();
                        fromBreak = agreement.ordered().breakMinQty();
                    }
                } else if (devicePrice && (d.refused() || l.unitPriceMinor() != d.priceMinor())) {
                    // ADR-067 decision 11: the price the customer paid on the phone stands, as an override that names
                    // the offline sale; it is never repriced. A price typed as online allows is an override with its
                    // reason and no clash; the saved price that the list prices otherwise is price_changed; any other
                    // typed price is price_typed.
                    if (offlinePrice == OfflinePrice.TYPED) {
                        clashes.add(typedClash(i + 1, p, listUnknown));
                    } else if (offlinePrice == OfflinePrice.PHONE || d.refused()) {
                        clashes.add(priceClash(
                                i + 1,
                                p,
                                d.refused()
                                        ? "the price list " + list.name() + " has no price for it now"
                                        : "its price is" + " different now"));
                    }
                    price = l.unitPriceMinor();
                    source = "override";
                    reason = offlinePrice == OfflinePrice.ALLOWED
                            ? clip(pricing.overrideReason(l.priceOverrideReason()))
                            : blankToNull(l.priceOverrideReason()) == null
                                    ? offlineReason
                                    : clip(l.priceOverrideReason().trim() + " (" + offlineReason + ")");
                } else if (l.unitPriceMinor() != null && l.unitPriceMinor() != d.priceMinor()) {
                    if (!principal.may(SalesPricing.OVERRIDE, branch)) {
                        throw new ApiException(
                                HttpStatus.FORBIDDEN,
                                "permission_denied",
                                "Permission denied",
                                "You do not have permission to change the price on line " + (i + 1) + ".");
                    }
                    reason = pricing.overrideReason(l.priceOverrideReason());
                    if (reason == null) {
                        throw ApiException.rule(
                                "override_reason_required",
                                "Give a reason of at least " + SalesPricing.MIN_REASON
                                        + " characters for changing the price on line " + (i + 1) + ". Where the"
                                        + " form has no box for it (a new order or quotation), keep the list price"
                                        + " and change it on Sell, or the owner can stop asking for reasons in"
                                        + " Business set-up.");
                    }
                    price = l.unitPriceMinor();
                    source = "override";
                }
                linePricing = agreement != null && agreement.kept() != null
                        ? agreement.kept()
                        : new LinePricing(source, fromList, fromBreak, d.priceMinor(), reason, overriddenBy);
            } else if (agreed
                    && agreement.ordered() != null
                    && agreement.ordered().priceListId() != null) {
                // Issue #1820: price lists were switched off since the order. The line says all the same which list its
                // price was agreed at, and a price changed by hand who changed it.
                linePricing = agreement.kept() != null
                        ? agreement.kept()
                        : new LinePricing(
                                "order_agreed",
                                agreement.ordered().priceListId(),
                                agreement.ordered().breakMinQty(),
                                defaultPrice,
                                blankToNull(l.priceOverrideReason()),
                                null);
            }
            // ADR-079: the line keeps the branch's average cost per base unit at the moment of sale.
            long cost = stock.averageCost(branch, p.id());
            if (!agreed
                    || agreement.qtyChanged()
                            && !"retail".equals(agreement.source())
                            && !pricing.stoodThen(
                                    list, decided, sold, price, saleDate, ownPriceOn(p, pack, saleDate))) {
                Long savedCost = agreed ? agreement.savedCostMinor() : null;
                toHold.add(new ToHold(
                        i + 1, p, sold, price, cost, savedCost, decided, offlinePrice == OfflinePrice.PHONE));
            }
            if (pack != null) {
                BigDecimal baseQty = unit.baseQty();
                long total = Quantities.value(l.qty(), price);
                long perBase = Quantities.perBase(total, baseQty);
                // The column CHECKs bound a price at 10^13 (review F7); a defaulted pack price or the derived price per
                // base unit can exceed it.
                if (price > RetailCatalogue.MAX_AMOUNT_MINOR || perBase > RetailCatalogue.MAX_AMOUNT_MINOR) {
                    throw ApiException.rule(
                            "amount_out_of_range", "The price on " + field + " is too large to compute.");
                }
                lines.add(new NewLine(
                        UUID.randomUUID(),
                        i + 1,
                        p.id(),
                        baseQty,
                        perBase,
                        cost,
                        total,
                        Quantities.value(baseQty, cost),
                        pack.unitId(),
                        l.qty(),
                        price,
                        pack.factor(),
                        linePricing));
                continue;
            }
            lines.add(new NewLine(
                    UUID.randomUUID(),
                    i + 1,
                    p.id(),
                    l.qty(),
                    price,
                    cost,
                    Quantities.value(l.qty(), price),
                    Quantities.value(l.qty(), cost),
                    null,
                    null,
                    null,
                    null,
                    linePricing));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        // ADR-020 decision 5 as amended (issue #1022): the message never carries the cost or the minimum profit,
        // which a sales caller cannot read. The prices of a customer order were held to the floor when it was
        // taken; a cost that rose since does not block its delivery (issue #385). Issue #1064: the floor is that of
        // the set the line resolves to (the price list's set when the line is priced from that list, else the item's
        // category's, else the general bands), and the lowest price allowed is named only to a reader of profit
        // (retail.profit.read). A line on a list sale that falls back to the item's own selling price is not priced
        // from the list, so it keeps the item's own rule (the decision of 12 Dec 2026 on #1067). Issue #1787: a line
        // priced from a list with no bands of its own is held to the price in that list, and a price typed off a list
        // to
        // the lowest the owner's lists have as well (SalesPricing#hold).
        if (!principal.may("retail.price.below_cost", branch)) {
            for (ToHold l : toHold) {
                Held held = offline
                        ? pricing.hold(
                                branch,
                                l.sold(),
                                l.priceMinor(),
                                l.costMinor(),
                                l.decided(),
                                l.asSaved(),
                                saleDate,
                                null)
                        : pricing.holdKept(
                                branch,
                                l.sold(),
                                l.priceMinor(),
                                l.costMinor(),
                                l.savedCostMinor(),
                                l.decided(),
                                saleDate);
                if (held.ok() && !offline && agreements == null) {
                    // Issue #1789: a new sale only; a correction keeps the day of its sale, and its prices.
                    Held today = pricing.holdToday(branch, list, l.sold(), l.priceMinor(), l.costMinor(), saleDate);
                    held = today == null ? held : today;
                }
                if (held.ok()) {
                    continue;
                }
                if (offline) {
                    // Issue #1790: marked only when too low at the moment of the sale as well, and by the lower limit.
                    HeldThen then = heldWhenSold(branch, list, l, saleDate, occurredAt);
                    if (then.held().ok()) {
                        continue;
                    }
                    held = SalesPricing.lower(l.sold(), held, l.costMinor(), then.held(), then.costMinor());
                    clashes.add(new PendingClash(
                            l.lineNo(),
                            l.sold().productId(),
                            "below_cost",
                            "The price on line " + l.lineNo()
                                    + switch (held.rule()) {
                                        case SalesPricing.MINIMUM_PROFIT ->
                                            " is below the minimum profit set by the owner";
                                        case SalesPricing.LIST_PRICE -> " is below the price in " + list.name();
                                        case SalesPricing.OWNER_PRICE -> " is below the lowest price the owner allows";
                                        default -> " is too low";
                                    }
                                    + "; the offline sale is recorded at the price the customer paid.",
                            // What the line comes to at the owner's price, for Where money is leaking; never a figure
                            // of the cost.
                            List.of(SalesPricing.LIST_PRICE, SalesPricing.OWNER_PRICE)
                                            .contains(held.rule())
                                    ? Quantities.value(l.sold().qty(), held.lowestMinor())
                                    : null));
                } else {
                    throw ApiException.rule(
                            "price_below_cost",
                            floorRefusal(
                                    l.lineNo(),
                                    held,
                                    list == null ? null : list.name(),
                                    principal.may(PROFIT_READ, branch),
                                    currency));
                }
            }
        }
        return new Priced(list, lines);
    }

    /** What a price was held to at the moment of its sale, and the buying price of then. */
    private record HeldThen(Held held, long costMinor) {}

    /**
     * What the price of a sale made with no network was held to at the moment of that sale (issue #1790): the buying price of
     * the branch, the owner's lists and the item's own price as they were then. The sale can arrive after all three rose.
     */
    private HeldThen heldWhenSold(UUID branch, Chosen list, ToHold l, LocalDate day, Instant at) {
        Sold s = l.sold();
        Sold then = new Sold(
                s.productId(), s.pieceUnitId(), s.pack(), s.qty(), s.baseQty(), ownPriceAt(l.product(), s.pack(), at));
        long cost = stock.averageCostAt(branch, s.productId(), at).orElse(l.costMinor());
        Decision decided = pricing.decideAt(list, l.decided(), then, day, at);
        return new HeldThen(pricing.hold(branch, then, l.priceMinor(), cost, decided, l.asSaved(), day, at), cost);
    }

    /** The item's own selling price of this unit at the end of a day, for a line sold on it. */
    private long ownPriceOn(ProductSnapshot p, PackUnit pack, LocalDate day) {
        return ownPriceAt(
                p,
                pack,
                day.plusDays(1).atStartOfDay(tenant.profile().timezone()).toInstant());
    }

    private long ownPriceAt(ProductSnapshot p, PackUnit pack, Instant at) {
        long then = catalogue.sellMinorAt(p.id(), at);
        return pack == null ? then : walkInPrice(then, pack);
    }

    /**
     * A line whose price is held to the rules: not one whose price was agreed before. {@code asSaved}: as the phone had it.
     * {@code costMinor}: today's buying price; {@code savedCostMinor}: the one saved on the line of a kept price, null for none.
     */
    private record ToHold(
            int lineNo,
            ProductSnapshot product,
            Sold sold,
            long priceMinor,
            long costMinor,
            Long savedCostMinor,
            Decision decided,
            boolean asSaved) {}

    /**
     * The price of the line's unit for a walk-in sale (issue #624, ADR-099): the item's selling price, or for a pack its
     * own selling price, else the piece price times the size, rounded half up once. A price list wins over it.
     */
    static long walkInPrice(ProductSnapshot p, PackUnit pack) {
        return pack == null ? p.sellMinor() : walkInPrice(p.sellMinor(), pack);
    }

    private static long walkInPrice(long pieceSellMinor, PackUnit pack) {
        return pack.sellMinor() != null ? pack.sellMinor() : Quantities.packPrice(pieceSellMinor, pack.factor());
    }

    /**
     * How the device price of an offline line stands against the online price rules (ADR-067 decision 11): PHONE, the
     * catalogue or pack price in force at prices_as_of or today's; ALLOWED, another price typed by a holder of
     * retail.price.override with a reason; TYPED, any other.
     */
    enum OfflinePrice {
        PHONE,
        ALLOWED,
        TYPED
    }

    private OfflinePrice offlinePrice(
            ProductSnapshot p,
            PackUnit pack,
            SaleLineRequest l,
            long defaultPrice,
            Instant pricesAsOf,
            UUID branch,
            Principal principal) {
        long device = l.unitPriceMinor();
        if (device == defaultPrice) {
            return OfflinePrice.PHONE;
        }
        long saved = catalogue.sellMinorAt(p.id(), pricesAsOf == null ? clock.now() : pricesAsOf);
        if (device == (pack == null ? saved : walkInPrice(saved, pack))) {
            return OfflinePrice.PHONE;
        }
        return principal.may(SalesPricing.OVERRIDE, branch) && pricing.overrideReason(l.priceOverrideReason()) != null
                ? OfflinePrice.ALLOWED
                : OfflinePrice.TYPED;
    }

    private static PendingClash typedClash(int lineNo, ProductSnapshot p, boolean listUnknown) {
        if (listUnknown) {
            return new PendingClash(
                    lineNo,
                    p.id(),
                    "price_typed",
                    "The sale names a price list that is not here, so the price of " + p.description() + " on line "
                            + lineNo + " could not be checked. The sale keeps the price the customer paid; check it.");
        }
        return new PendingClash(
                lineNo,
                p.id(),
                "price_typed",
                "The price of " + p.description() + " on line " + lineNo
                        + " was typed on the phone while offline, and is not the price the phone had saved, by someone who"
                        + " may not change prices or without a reason. The sale keeps the price the customer paid; check"
                        + " it.");
    }

    /** The override reason of a line whose price the device charged (ADR-067). */
    private static String offlineReason(Instant pricesAsOf) {
        return pricesAsOf == null
                ? "Price on the phone during an offline sale"
                : "Price on the phone during an offline sale (prices as of " + DayWords.utc(pricesAsOf) + ")";
    }

    private static PendingClash priceClash(int lineNo, ProductSnapshot p, String why) {
        return new PendingClash(
                lineNo,
                p.id(),
                "price_changed",
                "The price of " + p.description() + " on line " + lineNo
                        + " was taken from the phone while offline, and " + why
                        + ". The sale keeps the price the customer paid.");
    }

    private static String clip(String s) {
        return s.length() <= 300 ? s : s.substring(0, 300);
    }

    /**
     * The words of a refused line, by the rule that refused it. With no band the price must be above cost. Under a band never
     * "above the buying price", which is not the rule: the lowest price allowed in the unit sold to a caller who may see
     * profit, otherwise only that the price is below the owner's minimum profit, since the floor less the band is the cost
     * (issue #1064). A price of a list is named to anyone, who sees it on the line already (issue #1787).
     */
    private static String floorRefusal(int lineNo, Held held, String list, boolean mayCost, String currency) {
        String line = "The selling price on line " + lineNo;
        return switch (held.rule()) {
            case SalesPricing.ABOVE_COST ->
                "The price on line " + lineNo + " is too low: it must be above the product's cost.";
            case SalesPricing.LIST_PRICE ->
                line + " is too low. The lowest price allowed is " + money(held.lowestMinor(), currency)
                        + ", the price in " + list + ".";
            case SalesPricing.OWNER_PRICE ->
                held.named()
                        ? line + " is too low. The lowest price allowed is " + money(held.lowestMinor(), currency) + "."
                        : line + " is below the lowest price the owner allows.";
            default ->
                mayCost
                        ? line + " is too low. The lowest price allowed is " + money(held.lowestMinor(), currency) + "."
                        : SalesPricing.AT_COST.equals(held.rule())
                                ? line + " is below the buying price."
                                : line + " is below the minimum profit set by the owner.";
        };
    }

    /** An amount as people write it: "UGX 12,500"; a currency with cents shows two decimals. */
    static String money(long minor, String currency) {
        if ("UGX".equals(currency)) {
            return String.format(Locale.ROOT, "UGX %,d", minor);
        }
        return currency + " " + String.format(Locale.ROOT, "%,.2f", BigDecimal.valueOf(minor, 2));
    }

    /** What a sale line's unit comes to: the pack (null for the base unit) and the quantity in base units. */
    private record SaleUnit(PackUnit pack, BigDecimal baseQty) {}

    /**
     * ADR-033: a pack. Stock moves in base units; the entered unit, quantity and price are kept on the line. Returns null
     * (with a field problem added) when the unit cannot be used; a quantity that does not convert exactly is refused.
     */
    private SaleUnit saleUnit(
            String field, ProductSnapshot p, UUID unitId, BigDecimal qty, List<FieldProblem> problems) {
        return saleUnit(field, p, unitId, qty, problems, false, null, 0);
    }

    /**
     * As above; {@code agreed} keeps a pack switched off since a customer order was taken (issue #385). With {@code clashes}
     * not null (a sale recorded offline, ADR-067 decision 7) a pack switched off, or pack sizes turned off for the business,
     * since the phone saved its copy records the line in that pack with a pack_inactive clash instead of refusing it.
     */
    private SaleUnit saleUnit(
            String field,
            ProductSnapshot p,
            UUID unitId,
            BigDecimal qty,
            List<FieldProblem> problems,
            boolean agreed,
            List<PendingClash> clashes,
            int lineNo) {
        if (unitId == null || unitId.equals(p.unitId())) {
            return new SaleUnit(null, qty);
        }
        boolean unitsOff = !capabilities.enabled(RetailCapabilities.UNITS);
        if (unitsOff && clashes == null) {
            problems.add(new FieldProblem(
                    field + ".unit_id", "capability_not_enabled", "Pack sizes are not enabled for this business."));
            return null;
        }
        PackUnit pack = catalogue.packUnit(p.id(), unitId).orElse(null);
        // Issue #624: a pack only for buying is not sold, as a pack switched off is not.
        boolean sold = pack != null && pack.active() && pack.sells();
        if (pack == null || !sold && !agreed && clashes == null) {
            problems.add(
                    new FieldProblem(field + ".unit_id", "unknown_pack_unit", "This item is not sold in that unit."));
            return null;
        }
        if (clashes != null && (unitsOff || !sold && !agreed)) {
            clashes.add(new PendingClash(
                    lineNo,
                    p.id(),
                    "pack_inactive",
                    (unitsOff
                                    ? "Pack sizes were turned off for the business"
                                    : "The pack size " + pack.unit() + " of " + p.description()
                                            + (pack.active() ? " was made for buying only" : " was switched off"))
                            + " while this sale was offline; line " + lineNo + " is recorded as sold in " + pack.unit()
                            + "."));
        }
        BigDecimal baseQty = Quantities.toBase(qty, pack.factor())
                .orElseThrow(() -> ApiException.rule(
                        "quantity_not_representable",
                        qty + " " + pack.unit() + " does not convert exactly to thousandths of " + p.unit()
                                + ". Change the quantity."));
        return new SaleUnit(pack, baseQty);
    }

    /**
     * Issue #195: the price and its source for each line, as the sale would take them, without making a sale. The
     * cost is never in the answer. A strict list with no price for a line is reported on the line, not refused.
     */
    @Transactional(readOnly = true)
    Resolution resolve(ResolveRequest r) {
        // Issue #1216: asked by Record a sale (retail.sale.create) and by New quotation (retail.document.issue),
        // so a person who may quote at the branch but not sell sees the price the quotation will be saved at.
        // The scope is the one held at the requested branch, the sale's first.
        Principal principal = CurrentPrincipal.require();
        String asker = r.branchId() != null
                        && !principal.may(SALE_CREATE, r.branchId())
                        && principal.may(DocumentsService.ISSUE, r.branchId())
                ? DocumentsService.ISSUE
                : principal.hasPermission(SALE_CREATE) ? SALE_CREATE : DocumentsService.ISSUE;
        // Neither permission at the branch (or anywhere, with no branch named): 403 before anything else is looked at,
        // the request's own fields included, as a route that declares its permission refuses (review of #1225).
        boolean allowed = r.branchId() != null
                ? principal.may(SALE_CREATE, r.branchId()) || principal.may(DocumentsService.ISSUE, r.branchId())
                : principal.hasPermission(SALE_CREATE) || principal.hasPermission(DocumentsService.ISSUE);
        if (!allowed) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "You do not have permission to perform this action.");
        }
        // The body is checked here, after the permission, not by @Valid on the route (which runs before it).
        List<FieldProblem> invalid = validator.validate(r).stream()
                .map(v -> new FieldProblem(
                        v.getPropertyPath()
                                .toString()
                                .replaceAll("([a-z0-9])([A-Z])", "$1_$2")
                                .toLowerCase(Locale.ROOT),
                        "invalid",
                        v.getMessage()))
                .toList();
        if (!invalid.isEmpty()) {
            throw ApiException.validation(invalid);
        }
        capabilities.require(RetailCapabilities.PRICE_LISTS);
        UUID branch = branches.resolveStocking(asker, r.branchId());
        // The same refusal as the sale: a store never sells, so it is not priced either (ADR-048, ADR-104).
        branches.requireSells(branch, "branch_id");
        LocalDate today = clock.today(tenant.profile().timezone());
        LocalDate saleDate = r.saleDate() == null ? today : r.saleDate();
        List<FieldProblem> problems = new ArrayList<>();
        if (saleDate.isAfter(today)) {
            problems.add(new FieldProblem("sale_date", "invalid", "A sale cannot be dated in the future."));
        }
        Customer buyer =
                r.customerId() == null ? null : repo.customer(r.customerId()).orElse(null);
        if (r.customerId() != null && buyer == null) {
            problems.add(new FieldProblem("customer_id", "unknown_customer", "No such customer."));
        }
        Chosen list = pricing.choose(branch, r.priceListId(), buyer, problems);
        List<ResolvedLine> out = new ArrayList<>();
        for (int i = 0; i < r.lines().size(); i++) {
            SalesApi.ResolveLineRequest l = r.lines().get(i);
            String field = "lines[" + i + "]";
            ProductSnapshot p = catalogue.find(l.productId()).orElse(null);
            if (p == null) {
                problems.add(new FieldProblem(field + ".product_id", "unknown_product", "No such product."));
                continue;
            }
            if (!p.active()) {
                problems.add(new FieldProblem(
                        field + ".product_id",
                        "product_inactive",
                        "This item is inactive, so it cannot be sold. Switch it on again on the Items screen first."));
                continue;
            }
            if (!Quantities.exact(l.qty())) {
                problems.add(new FieldProblem(field + ".qty", "invalid", "At most three decimal places."));
                continue;
            }
            SaleUnit unit = saleUnit(field, p, l.unitId(), l.qty(), problems);
            if (unit == null) {
                continue;
            }
            PackUnit pack = unit.pack();
            Decision d = pricing.decide(
                    list, new Sold(p.id(), p.unitId(), pack, l.qty(), unit.baseQty(), walkInPrice(p, pack)), saleDate);
            out.add(new ResolvedLine(
                    p.id(),
                    pack == null ? null : pack.unitId(),
                    Quantities.format(l.qty()),
                    d.priceMinor(),
                    Quantities.value(l.qty(), d.priceMinor()),
                    d.source(),
                    d.listId(),
                    d.breakMinQty() == null ? null : Quantities.format(d.breakMinQty()),
                    d.pieceMinor(),
                    d.pieceMinor() == null ? null : Quantities.format(pack.factor()),
                    d.refused() ? "no_price_in_list" : null));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        return new Resolution(
                list == null ? null : list.id(),
                list == null ? null : list.name(),
                list == null ? null : list.origin(),
                out);
    }

    // JUSTIFICATION-A3: a new route of issue #1022, the live counterpart of the refusal priceLines already throws;
    // it checks one line with no sale built around it, so it needs its own small method.
    /**
     * Issue #1022, ADR-020 decision 5 as amended: the Sell screen's live yes or no check, debounced about every
     * 300ms while a price is typed. Answers whether the line clears the floor and which rule applied; never the cost
     * or the profit table. A holder of {@code retail.price.below_cost} is answered by the rule too and the
     * screen decides what to do with it. Issue #1787: on a line priced from a list, staff are held to the price in the
     * list and whoever sets prices to the cost. Issue #1064: a caller who may see profit is also told the lowest price
     * allowed when a band refuses the price, so the screen can say it. Rate limited
     * (429 {@code rate_limited}); needs only {@code retail.sale.create} at the branch.
     */
    @Transactional(readOnly = true)
    PriceFloorCheckResult checkPriceFloor(PriceFloorCheckRequest r) {
        UUID branch = branches.resolveStocking("retail.sale.create", r.branchId());
        branches.requireSells(branch, "branch_id");
        priceFloorCheckLimiter.require();
        ProductSnapshot p = catalogue.find(r.productId()).orElseThrow(ApiException::notFound);
        List<FieldProblem> problems = new ArrayList<>();
        SaleUnit unit = saleUnit("product_id", p, r.unitId(), r.qty(), problems);
        if (unit == null || !problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        // Issue #1073: the day the line is priced at, as the sale prices it; Edit this sale sends the sale's own date.
        LocalDate today = clock.today(tenant.profile().timezone());
        LocalDate pricedOn = r.saleDate() == null ? today : r.saleDate();
        if (pricedOn.isAfter(today)) {
            problems.add(new FieldProblem("sale_date", "invalid", "A sale cannot be dated in the future."));
        }
        Customer buyer =
                r.customerId() == null ? null : repo.customer(r.customerId()).orElse(null);
        // #1087 review: an unknown buyer is refused as resolve and the sale refuse it, never checked as no buyer.
        if (r.customerId() != null && buyer == null) {
            problems.add(new FieldProblem("customer_id", "unknown_customer", "No such customer."));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        long cost = stock.averageCost(branch, p.id());
        // Issue #1064: the line is judged as the sale itself judges it. A list is passed over, as the sale
        // passes it over, while price lists are off or the list is switched off or unknown, and when the list has no
        // price for this item in this unit, its own or one that follows the piece (issue #1621), at this quantity on
        // the day the line is priced: such a line takes the
        // item's own selling price, so it is not priced from the list (the decision
        // of 12 Dec 2026 on #1067). Issue #1073: also unless the caller may price from it (retail.pricelist.use at
        // the branch, or it is the buyer's own or group's list), since the sale refuses any other list.
        Sold sold = new Sold(p.id(), p.unitId(), unit.pack(), r.qty(), unit.baseQty(), walkInPrice(p, unit.pack()));
        Decision decided = r.priceListId() != null && pricing.on() && pricing.usable(branch, r.priceListId(), buyer)
                ? pricing.priceIn(r.priceListId(), sold, pricedOn)
                : null;
        Held held = pricing.holdKept(branch, sold, r.priceMinor(), cost, savedCost(r, branch), decided, pricedOn);
        // Issue #1787: a line being corrected keeps a price the owner had for the new quantity on the day of the sale.
        if (!held.ok()
                && Boolean.TRUE.equals(r.keptPrice())
                && pricing.stoodThen(
                        decided == null ? null : pricing.named(r.priceListId()),
                        decided,
                        sold,
                        r.priceMinor(),
                        pricedOn,
                        ownPriceOn(p, unit.pack(), pricedOn))) {
            return new PriceFloorCheckResult(true, held.rule(), null);
        }
        // The lowest price allowed only to a caller who may see profit, and only when the price fails: it is the cost
        // plus the band, so anyone who knows the band could work the cost out from it. A price of the owner's is named
        // to
        // whoever may see it (issue #1787).
        boolean name = !held.ok() && held.mayName(CurrentPrincipal.require().may(PROFIT_READ, branch));
        return new PriceFloorCheckResult(held.ok(), held.rule(), name ? held.lowestMinor() : null);
    }

    /**
     * Issue #1790: the buying price saved on the line being corrected, as {@link #editNow} finds it, or null for none: also when the caller may not correct that sale, or the line is another item, unit or price than the one asked.
     */
    private Long savedCost(PriceFloorCheckRequest r, UUID branch) {
        if (!Boolean.TRUE.equals(r.keptPrice())
                || r.saleId() == null
                || r.lineNo() == null
                || !CurrentPrincipal.require().may("retail.sale.void", branch)
                || repo.find(r.saleId(), false)
                        .filter(h -> h.sale().branchId().equals(branch))
                        .isEmpty()) {
            return null;
        }
        SoldLine l = repo.soldLines(r.saleId()).get(r.lineNo());
        return l != null
                        && l.productId().equals(r.productId())
                        && java.util.Objects.equals(l.unitId(), r.unitId())
                        && l.priceMinor() == r.priceMinor()
                ? l.costMinor()
                : null;
    }

    /** Issue #195: the group and the own price list of a credit buyer, replaced under If-Match. */
    @Transactional
    Customer setCustomerPricing(UUID id, String ifMatch, CustomerPricingRequest r) {
        capabilities.require(RetailCapabilities.PRICE_LISTS);
        int expected = Versions.fromIfMatch(ifMatch);
        Customer before = repo.customer(id).orElseThrow(ApiException::notFound);
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        List<FieldProblem> problems = new ArrayList<>();
        // What the customer holds already may stay even if it was switched off since; a new choice must be on.
        if (r.customerGroupId() != null
                && !r.customerGroupId().equals(before.customerGroupId())
                && priceLists
                        .customerGroup(r.customerGroupId())
                        .filter(g -> g.active())
                        .isEmpty()) {
            problems.add(new FieldProblem(
                    "customer_group_id", "unknown_customer_group", "Choose a group that exists and is switched on."));
        }
        if (r.priceListId() != null
                && !r.priceListId().equals(before.priceListId())
                && priceLists.priceList(r.priceListId()).filter(l -> l.active()).isEmpty()) {
            problems.add(new FieldProblem(
                    "price_list_id", "unknown_price_list", "Choose a price list that exists and is switched on."));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        Map<String, Object> was = new LinkedHashMap<>();
        Map<String, Object> now = new LinkedHashMap<>();
        if (!java.util.Objects.equals(before.customerGroupId(), r.customerGroupId())) {
            was.put("customer_group_id", before.customerGroupId());
            now.put("customer_group_id", r.customerGroupId());
        }
        if (!java.util.Objects.equals(before.priceListId(), r.priceListId())) {
            was.put("price_list_id", before.priceListId());
            now.put("price_list_id", r.priceListId());
        }
        if (now.isEmpty()) {
            return forCaller(before);
        }
        if (repo.updateCustomerPricing(id, r.customerGroupId(), r.priceListId(), expected) == 0) {
            throw repo.customer(id).map(c -> Versions.conflict(c.version())).orElseGet(ApiException::notFound);
        }
        audit.record(new AuditLog.Entry("retail.customer.pricing_changed", "retail.customer", id, null, was, now));
        return forCaller(repo.customer(id).orElseThrow());
    }

    static final java.util.Set<String> OWING_FILTERS =
            java.util.Set.of("owing", SalesRepository.OPEN, "overdue", "paid");

    static final java.util.Set<String> PAYMENT_METHODS = java.util.Set.of("cash", "mobile_money", "bank", "credit");

    @Transactional(readOnly = true)
    SalePage list(
            List<UUID> branchIds,
            LocalDate from,
            LocalDate to,
            UUID customerId,
            String paymentMethod,
            UUID productId,
            String buyer,
            String status,
            String owing,
            UUID sellerId,
            UUID categoryId,
            boolean newestFirst,
            Integer limit,
            String cursor) {
        if (owing != null && !OWING_FILTERS.contains(owing)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("owing", "invalid", "owing is owing, open, overdue or paid.")));
        }
        if (paymentMethod != null && !PAYMENT_METHODS.contains(paymentMethod)) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "payment_method", "invalid", "payment_method is cash, mobile_money, bank or credit.")));
        }
        if (status != null && !status.equals("completed") && !status.equals("voided")) {
            throw ApiException.validation(
                    List.of(new FieldProblem("status", "invalid", "status is completed or voided.")));
        }
        Principal principal = CurrentPrincipal.require();
        List<UUID> filter = principal.branchFilter("retail.sale.read", branchIds);
        // ADR-055: without retail.sale.all_sellers in every branch shown, a seller's list is their own sales only.
        UUID own = SalesSummaryService.debtsOnly(owing)
                ? null
                : SalesSummaryService.ownSellerOnly(principal, filter, sellerId);
        if (own == null
                && sellerId != null
                && !sellerId.equals(principal.userId())
                && !SalesSummaryService.profitVisible(principal, filter)) {
            // A person's takings are management information, as in the salesperson level of the summary.
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Listing a salesperson's sales is for people who may read profit in every branch shown.");
        }
        if (own != null) {
            sellerId = own;
        }
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Instant afterCreated = null;
        UUID afterId = null;
        // The list keeps its time order, so no rank travels, but the cursor still belongs to its search text.
        Search.Query search = Search.parse(buyer);
        Cursor.Key after =
                Cursor.decodeKey(Search.unwrap(search, cursor).cursor()).orElse(null);
        if (after != null) {
            String direction = newestFirst ? "desc:" : "asc:";
            if (!after.sortKey().startsWith("desc:") && !after.sortKey().startsWith("asc:")) {
                throw new ApiException(
                        HttpStatus.BAD_REQUEST, "malformed_request", "Malformed request", "Invalid cursor.");
            }
            if (!after.sortKey().startsWith(direction)) {
                throw ApiException.validation(List.of(new FieldProblem(
                        "cursor", "invalid", "The cursor was issued for the other newest_first direction.")));
            }
            afterCreated = new Cursor.Key(after.sortKey().substring(direction.length()), after.id()).at();
            afterId = after.id();
        }
        LocalDate today = owing == null ? null : clock.today(tenant.profile().timezone());
        List<Sale> rows = repo.page(
                filter,
                from,
                to,
                customerId,
                paymentMethod,
                productId,
                search,
                status,
                owing,
                today,
                sellerId,
                categoryId,
                newestFirst,
                afterCreated,
                afterId,
                size + 1);
        boolean more = rows.size() > size;
        List<Sale> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Search.wrap(
                        search,
                        0,
                        Cursor.encode((newestFirst ? "desc:" : "asc:")
                                + items.getLast().createdAt() + "|"
                                + items.getLast().id()))
                : null;
        CreditPeriods periods = capabilities.onPaymentPeriods();
        return new SalePage(
                withSellers(withReceiptPhotos(
                        items.stream().map(x -> visible(x, periods)).toList())),
                next);
    }

    /** Issue #1509: names who made each sale, in one query, only where the caller may know it ({@link #visible}). */
    private List<Sale> withSellers(List<Sale> sales) {
        Map<UUID, String> names = repo.sellerNames(
                sales.stream().filter(s -> s.createdBy() != null).map(Sale::id).toList());
        return sales.stream()
                .map(s -> names.containsKey(s.id()) ? s.withSellerName(names.get(s.id())) : s)
                .toList();
    }

    /** Issue #819 (ADR-124): marks the sales that have a receipt photo, through the catalogue's port, in one query. */
    private List<Sale> withReceiptPhotos(List<Sale> sales) {
        Map<UUID, UUID> photos = receiptPhotos.newest(
                ReceiptPhotos.Kind.SALE, sales.stream().map(Sale::id).toList());
        return sales.stream()
                .map(s -> photos.containsKey(s.id()) ? s.withReceiptPhoto(true) : s)
                .toList();
    }

    @Transactional(readOnly = true)
    Sale get(UUID id) {
        Principal principal = CurrentPrincipal.require();
        return repo.find(id, false)
                .map(Header::sale)
                .filter(s -> principal.may("retail.sale.read", s.branchId()))
                // ADR-055: someone else's sale is not found by a seller who sees only their own figures.
                .filter(s -> principal.may(SalesSummaryService.ALL_SELLERS, s.branchId())
                        || java.util.Objects.equals(principal.userId(), s.createdBy())
                        || SalesSummaryService.stillOwed(s))
                .map(this::visible)
                .map(s -> withSellers(withReceiptPhotos(List.of(s))).getFirst())
                .map(s -> withLeftAfter(s, principal))
                .map(this::withWaiting)
                .orElseThrow(ApiException::notFound);
    }

    /** Issue #1850: on the read of one sale, what was asked for on it and waits for approval, so nobody asks for it twice. */
    private Sale withWaiting(Sale s) {
        List<SaleWaiting> asked = new ArrayList<>();
        for (String type : List.of(SaleVoidAction.TYPE, ReturnAction.TYPE, SaleWriteOffAction.TYPE)) {
            UUID request = approvals.waiting(type, List.of(s.id())).get(s.id());
            if (request != null) {
                asked.add(
                        new SaleWaiting(request, type, approvals.reader(request).canCancel()));
            }
        }
        return asked.isEmpty() ? s : s.withWaiting(asked);
    }

    /**
     * Issue #1277: on the read of one sale, each line says the stock of its item left in the branch just after it, for a
     * reader of that branch's stock; the lists never carry it (one running sum per line).
     */
    private Sale withLeftAfter(Sale s, Principal principal) {
        if (!principal.may("retail.stock.read", s.branchId())) {
            return s;
        }
        Map<UUID, BigDecimal> left = stock.balancesAfter(SALE, s.id());
        return s.withLines(s.lines().stream()
                .map(l -> left.containsKey(l.id()) ? l.withLeftAfter(Quantities.format(left.get(l.id()))) : l)
                .toList());
    }

    /** A void that ran at once, or the request that now waits for an administrator (ADR-091). */
    record VoidOutcome(Sale sale, ApprovalWaiting waiting) {}

    /**
     * FR-RET-04, FR-RET-11: a void reverses each stock movement with a {@code return} movement and
     * each journal entry with its reversal, under the sale's row lock. A credit sale that has taken
     * a payment is not voided. While sale voids ask for approval (ADR-091) and the sale's total reaches the amount, the void
     * waits for an administrator instead, with the reason, and nothing changes until it is approved.
     */
    @Transactional
    VoidOutcome voidSale(UUID id, VoidRequest r) {
        Principal principal = CurrentPrincipal.require();
        Header h = repo.find(id, true)
                .filter(x -> principal.may("retail.sale.void", x.sale().branchId()))
                .orElseThrow(ApiException::notFound);
        refuseVoid(h);
        Sale s = h.sale();
        // ADR-148: the reason only; the permission and the approval rule below stay as they are.
        String reason = reasons.need(r.reason(), 1, ChangeReasons.Fixed.VOIDED, "reason");
        Approvals.Rule rule = approvals.rule(SaleVoidAction.TYPE);
        if (rule.asks(s.totalMinor())) {
            Approvals.Outcome o = approvals.request(
                    new ActionRequest(
                            SaleVoidAction.TYPE,
                            s.branchId(),
                            id,
                            s.version(),
                            s.totalMinor(),
                            s.currency(),
                            Map.of(SaleVoidAction.REASON, reason)),
                    rule);
            if (o.executed()) {
                return new VoidOutcome(
                        withReceiptPhotos(List.of(visible(
                                        repo.find(id, false).orElseThrow().sale())))
                                .getFirst(),
                        null);
            }
            return new VoidOutcome(
                    null, new ApprovalWaiting(o.approvalId(), SaleVoidAction.TYPE, s.totalMinor(), s.currency()));
        }
        // Review of #846: the answer says whether the sale has a receipt photo, as its read does.
        return new VoidOutcome(
                withReceiptPhotos(List.of(voidNow(h, reason, principal.userId())))
                        .getFirst(),
                null);
    }

    /** On approval (ADR-091): the sale as it is now, checked again, voided in the name of the person who asked. */
    void voidApproved(UUID id, String reason, UUID makerId) {
        Header h = repo.find(id, true).orElseThrow(ApiException::notFound);
        refuseVoid(h);
        voidNow(h, reason, makerId);
    }

    // JUSTIFICATION-A3: the issue asks for one server call that voids and re-records; both steps are reused (voidNow,
    // record).
    /** The words the voided original of an edit carries as its reason, kept inside the column's 300 characters. */
    static String editVoidReason(String reason) {
        String words = "Edited: " + reason;
        return words.length() > 300 ? words.substring(0, 300) : words;
    }

    /**
     * Edit a sale (issue #1010, ADR-044 amendment, FR-RET-04): in one transaction the sale is voided as {@link #voidNow} voids
     * it and a corrected one is recorded by {@link #record(SaleRequest, Long, List, UUID)}, so a refusal of either (not enough
     * stock, a price under cost, an item switched off) leaves the sale as it was. The corrected sale keeps the original's
     * date, so the sale reports and the profit of that day show the right figures, while its stock movements, journal entries
     * and cash book money are dated today: a day already counted and banked is never rewritten. What the void refuses an
     * edit refuses too, and so do sales made from a customer order, imported sales, and a sale whose void asks for approval
     * (ADR-091), which is voided and entered again instead.
     */
    @Transactional
    Outcome<Sale> edit(String idempotencyKey, UUID id, EditRequest r) {
        return idempotency.once(idempotencyKey, "POST", PATH + "/" + id + "/edit", r, Sale.class, () -> editNow(id, r));
    }

    private Sale editNow(UUID id, EditRequest r) {
        Principal principal = CurrentPrincipal.require();
        // Issue #1723: the buyer of a credit sale is locked before the sale, as a payment on account and its reversal
        // do, and before any stock balance, as a sale does (spec 5.2). The sale is read first only to learn its buyer,
        // which the database never lets change; everything else is read and checked again below, under the locks.
        Sale seen = editable(id, false, principal).sale();
        if (seen.paymentMethod().equals("credit") && seen.customerId() != null && accounts.on()) {
            accounts.lockForSale(seen.customerId());
        }
        Header h = editable(id, true, principal);
        Sale s = h.sale();
        if (!principal.may("retail.sale.create", s.branchId())) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Editing a sale needs the permission to make sales as well as the permission to delete them.");
        }
        String reason = reasons.need(r.reason(), 5, ChangeReasons.Fixed.EDITED, "reason");
        refuseVoid(h);
        if (s.historical()) {
            throw ApiException.rule("sale_imported", "A sale brought in from the old records cannot be edited.");
        }
        if (repo.orderFee(id).isPresent()) {
            throw ApiException.rule(
                    "sale_from_order", "A sale made from a customer order cannot be edited. Change the order instead.");
        }
        if (approvals.rule(SaleVoidAction.TYPE).asks(s.totalMinor())) {
            throw ApiException.rule(
                    "edit_needs_approval",
                    "Voiding a sale this size needs an administrator's approval, so it cannot be edited in one step."
                            + " Void it and enter it again.");
        }
        boolean credit = s.paymentMethod().equals("credit");
        if (credit && r.paymentMethod() != null) {
            throw ApiException.rule("credit_method_fixed", "A credit sale stays a credit sale when it is edited.");
        }
        String method = r.paymentMethod() == null ? s.paymentMethod() : r.paymentMethod();
        Map<Integer, EditLine> asked = new LinkedHashMap<>();
        List<FieldProblem> problems = new ArrayList<>();
        for (int i = 0; i < r.lines().size(); i++) {
            EditLine c = r.lines().get(i);
            if (s.lines().stream().noneMatch(l -> l.lineNo() == c.lineNo())) {
                problems.add(
                        new FieldProblem("lines[" + i + "].line_no", "unknown_line", "The sale has no such line."));
            } else if (asked.put(c.lineNo(), c) != null) {
                problems.add(new FieldProblem("lines[" + i + "].line_no", "duplicate", "This line is named twice."));
            }
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        List<SaleLineRequest> requests = new ArrayList<>();
        List<Agreement> agreements = new ArrayList<>();
        List<Map<String, Object>> before = new ArrayList<>();
        List<Map<String, Object>> after = new ArrayList<>();
        boolean changed = !method.equals(s.paymentMethod());
        Map<Integer, LinePricing> kept = repo.linePricing(id);
        Map<Integer, SoldLine> sold = repo.soldLines(id);
        for (SaleLine l : s.lines()) {
            EditLine c = asked.get(l.lineNo());
            boolean packed = l.saleUnitId() != null;
            BigDecimal oldQty = new BigDecimal(packed ? l.saleQty() : l.qty());
            long oldPrice = packed ? l.saleUnitPriceMinor() : l.unitPriceMinor();
            BigDecimal qty = c == null || c.qty() == null ? oldQty : c.qty();
            long price = c == null || c.unitPriceMinor() == null ? oldPrice : c.unitPriceMinor();
            boolean priceChanged = price != oldPrice;
            changed |= priceChanged || qty.compareTo(oldQty) != 0;
            // A line whose price stays is the price already agreed: it is not priced as a new one again, but its stock
            // is
            // checked, and when its quantity changed the least it may be sold at (issue #1787), by today's buying
            // price or the one saved on the line (issues #1790, #1804). A line whose price
            // changes meets every rule of a sale, with the edit's reason as its reason.
            requests.add(new SaleLineRequest(l.productId(), qty, price, l.saleUnitId(), priceChanged ? reason : null));
            // A line whose price stays keeps how it was priced: the override, its reason and who made it (issue #1010).
            LinePricing how = kept.get(l.lineNo());
            agreements.add(
                    priceChanged
                            ? null
                            : new Agreement(
                                    how == null ? null : how.source(),
                                    how == null ? null : how.overriddenBy(),
                                    how,
                                    qty.compareTo(oldQty) != 0,
                                    sold.containsKey(l.lineNo())
                                            ? sold.get(l.lineNo()).costMinor()
                                            : null));
            before.add(editLineAudit(l.lineNo(), l.productId(), oldQty, oldPrice));
            after.add(editLineAudit(l.lineNo(), l.productId(), qty, price));
        }
        if (!changed) {
            throw ApiException.rule(
                    "nothing_changed",
                    "Nothing is different from the sale as it is. Change a price,"
                            + " a quantity or the way it was paid.");
        }
        // Issue #1716: the stock and the sale number are taken now, before the void, whose entries take the journal's
        // numbering. That is the order of every sale. With the number after the void, an edit and any other sale could
        // each wait for the other.
        lockStock(s.branchId(), requests);
        String saleNo = nextSaleNo();
        voidNow(h, editVoidReason(reason), principal.userId());
        Sale made = record(
                new SaleRequest(
                        s.branchId(),
                        s.saleDate(),
                        method,
                        s.customerId(),
                        s.buyerName(),
                        s.buyerContact(),
                        s.dueDate(),
                        pricing.on() ? s.priceListId() : null,
                        null,
                        requests),
                null,
                agreements,
                s,
                saleNo);
        Map<String, Object> was = new LinkedHashMap<>();
        was.put("sale_no", s.saleNo());
        was.put("payment_method", s.paymentMethod());
        was.put("total_minor", s.totalMinor());
        was.put("lines", before);
        Map<String, Object> now = new LinkedHashMap<>();
        now.put("sale_no", made.saleNo());
        now.put("payment_method", made.paymentMethod());
        now.put("total_minor", made.totalMinor());
        now.put("lines", after);
        now.put("sale_date", s.saleDate().toString());
        now.put("replaces_sale_id", id);
        now.put("reason", reason);
        audit.record(new AuditLog.Entry("retail.sale.edited", SALE, made.id(), s.branchId(), was, now));
        return withReceiptPhotos(List.of(made)).getFirst();
    }

    /** The sale to edit, or 404 when there is none in a branch where the caller may void sales. */
    private Header editable(UUID id, boolean lock, Principal principal) {
        return repo.find(id, lock)
                .filter(x -> principal.may("retail.sale.void", x.sale().branchId()))
                .orElseThrow(ApiException::notFound);
    }

    private static Map<String, Object> editLineAudit(int lineNo, UUID productId, BigDecimal qty, long unitPriceMinor) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("line_no", lineNo);
        m.put("product_id", productId);
        m.put("qty", qty.stripTrailingZeros().toPlainString());
        m.put("unit_price_minor", unitPriceMinor);
        return m;
    }

    private void refuseVoid(Header h) {
        Sale s = h.sale();
        if (s.status().equals("voided")) {
            throw new ApiException(
                    HttpStatus.CONFLICT, "sale_voided", "Sale voided", "This sale has been voided already.");
        }
        if (s.writeOff() != null) {
            throw writtenOff("The unpaid part of this sale was written off, so it cannot be voided.");
        }
        if (s.paymentMethod().equals("credit") && s.paidMinor() > 0) {
            throw ApiException.rule("sale_has_payments", "A credit sale with payments against it cannot be voided.");
        }
        // Customer returns (issue #201) put part of the sale back already; a void would take it back a second time.
        // Void the
        // returns first.
        if (returns.hasCompleted(s.id())) {
            throw ApiException.rule(
                            "sale_has_returns",
                            "A sale with returns against it cannot be voided. Void its returns first.")
                    .withFact("A sale with returns against it cannot be voided.");
        }
        SalesRepository.OrderFee order = repo.orderFee(s.id()).orElse(null);
        if (order != null && order.feePaidLater()) {
            throw ApiException.rule(
                            "order_fee_paid",
                            "This sale came from order " + order.orderNo()
                                    + ", whose delivery fee was paid on the account later. It"
                                    + " cannot be voided here; ask your accountant to correct it.")
                    .withFact("This sale came from order " + order.orderNo()
                            + ", whose delivery fee was paid on the account later.");
        }
    }

    private Sale voidNow(Header h, String reason, UUID by) {
        Sale s = h.sale();
        UUID id = s.id();
        SalesRepository.OrderFee order = repo.orderFee(id).orElse(null);
        List<Recorded> moved = stock.bySource(SALE, id);
        LocalDate today = clock.today(tenant.profile().timezone());
        stock.record(
                today,
                moved.stream()
                        .map(m -> new Movement(
                                m.branchId(),
                                m.productId(),
                                "return",
                                m.qty().negate(),
                                m.unitCostMinor(),
                                SALE_VOID,
                                id,
                                m.sourceLineId(),
                                m.id(),
                                reason))
                        .toList());
        if (h.saleEntryId() != null) {
            books.reverse(h.saleEntryId(), today, "Void " + s.saleNo(), "retail.sale_void:" + id);
        }
        if (h.costEntryId() != null) {
            books.reverse(h.costEntryId(), today, "Void " + s.saleNo(), "retail.sale_cost_void:" + id);
        }
        // Issue #385, ADR-052: the delivery fee of the customer order this sale came from is reversed with it.
        SalesRepository.OrderFee fee = order;
        if (fee != null && fee.feeEntryId() != null) {
            books.reverse(fee.feeEntryId(), today, "Void " + s.saleNo(), "retail.order_fee_void:" + fee.orderId());
            repo.orderEvent(
                    fee.orderId(),
                    "sale_voided",
                    "Sale " + s.saleNo() + " voided; the delivery fee of " + fee.feeMinor() + " was reversed.",
                    by);
        }
        repo.markVoided(id, by, reason);
        audit.record(new AuditLog.Entry(
                "retail.sale.voided",
                SALE,
                id,
                s.branchId(),
                Map.of("status", "completed"),
                Map.of("status", "voided", "reason", reason)));
        // The administrators with a device are told (ADR-050); the person who voided it is not. A push never fails the
        // void.
        events.publishEvent(new PushNotice(
                "retail.sale_voided",
                id.toString(),
                new PushNotice.Holders("core.settings.manage", null, by),
                Map.of("branch_id", s.branchId().toString(), "path", "/staff/retail/sales")));
        return visible(repo.find(id, false).orElseThrow().sale());
    }

    // ---- Payments against a credit sale ------------------------------------------------------

    @Transactional
    Outcome<PaymentResult> pay(String idempotencyKey, UUID saleId, PaymentRequest r) {
        return idempotency.onceForGood(
                idempotencyKey,
                "POST",
                PATH + "/" + saleId + "/payments",
                // The key covers the request without its offline block (ADR-067 decision 13, issue #1055).
                r.forKey(),
                PaymentResult.class,
                Kept.record(p -> p.payment().id(), id -> asItIsNow(saleId, id)),
                () -> recordPayment(saleId, r));
    }

    /** Issue #1740 (ADR-249): a payment recorded earlier, with what its sale has been paid and owes now. */
    private PaymentResult asItIsNow(UUID saleId, UUID paymentId) {
        Sale s = repo.find(saleId, false).orElseThrow().sale();
        return new PaymentResult(repo.payment(paymentId).orElseThrow(), s.paidMinor(), s.totalMinor() - s.paidMinor());
    }

    /**
     * FR-RET-05, FR-RET-11: a payment, partial allowed, under the sale's row lock; it never takes
     * the paid amount past the total. Debits the payment method's account and credits trade
     * debtors with the sale as subledger, in the sale's branch.
     */
    PaymentResult recordPayment(UUID saleId, PaymentRequest r) {
        Principal principal = CurrentPrincipal.require();
        Sale s = repo.find(saleId, true)
                .map(Header::sale)
                .filter(x -> principal.may("retail.sale.create", x.branchId()))
                .orElseThrow(ApiException::notFound);
        branches.requireSells(s.branchId(), "branch_id");
        if (s.writeOff() != null) {
            throw writtenOff("The unpaid part of this sale was written off, so it takes no payment.");
        }
        if (!s.paymentMethod().equals("credit") || !s.status().equals("completed")) {
            throw ApiException.rule("sale_not_payable", "Only a completed credit sale takes payments.");
        }
        if (s.historical()) {
            // Issue #338: an imported credit sale has no debtor in the books (import runbook), so cash against it
            // would credit trade debtors for an amount that was never recorded. Same code as the account path.
            throw ApiException.rule(
                    "sale_historical",
                    "An imported sale cannot be paid from here. Record this payment with your accountant.");
        }
        long balance = s.totalMinor() - s.paidMinor();
        if (r.amountMinor() > balance) {
            throw ApiException.rule(
                    "payment_exceeds_balance", "The sale's balance is " + balance + "; the payment is larger.");
        }
        // One read of the business clock: the day and the moment the payment is entered come from the same instant
        // (ADR-043).
        Instant now = clock.now();
        LocalDate today = now.atZone(tenant.profile().timezone()).toLocalDate();
        // Issue #1055 (ADR-152): kept on the phone offline, the payment counts from the day it was taken, never
        // re-dated.
        LocalDate madeOn =
                OfflineEntry.madeOn(r.offline(), now, tenant.profile().timezone(), List.of(s.branchId()));
        LocalDate paidOn = r.paidOn() == null ? madeOn : r.paidOn();
        // ADR-152 decision 2: the offline day counts for the "when the buyer pays" rule only one day back, or for the
        // owner.
        LocalDate countsFrom =
                OfflineEntry.countsFrom(r.offline(), now, tenant.profile().timezone(), List.of(s.branchId()));
        if (paidOn.isAfter(today) || paidOn.isBefore(s.saleDate())) {
            throw ApiException.validation(
                    List.of(new FieldProblem("paid_on", "invalid", "A payment is dated between the sale and today.")));
        }
        // A sale counted when the buyer pays (its counting day, the later of its date and its entry day, is on or after
        // the start) is paid on the day the payment
        // counts on, so the
        // payment carries that day (ADR-043). A sale dated before the rule started is paid as it always was.
        if (!s.historical()
                && capabilities.onPaymentPeriods().counts(s.saleDate(), s.createdAt())
                && !paidOn.equals(countsFrom)) {
            throw ApiException.validation(
                    List.of(
                            new FieldProblem(
                                    "paid_on",
                                    "backdated_payment",
                                    "Under the 'when the buyer pays' rule a payment is dated today. If you took the money earlier, ask your administrator.")));
        }
        UUID id = UUID.randomUUID();
        PostedEntry entry = books.post(new Posting(
                        s.branchId(),
                        paidOn,
                        s.saleNo(),
                        "Payment on " + s.saleNo(),
                        "retail.sale_payment",
                        id,
                        "retail.sale_payment:" + id,
                        List.of(
                                Leg.debit(accountFor(r.method()), r.amountMinor()),
                                Leg.credit("trade_debtors", r.amountMinor()).withSubledger(SALE, saleId))))
                .orElseThrow();
        Payment payment = new Payment(
                id,
                saleId,
                r.amountMinor(),
                s.currency(),
                r.method(),
                paidOn,
                entry.entryId(),
                now,
                principal.userId());
        repo.insertPayment(payment);
        repo.addPaid(saleId, r.amountMinor());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("payment_id", id);
        after.put("amount_minor", r.amountMinor());
        after.put("method", r.method());
        after.put("paid_minor", s.paidMinor() + r.amountMinor());
        audit.record(new AuditLog.Entry(
                "retail.sale.payment_recorded",
                SALE,
                saleId,
                s.branchId(),
                Map.of("paid_minor", s.paidMinor()),
                after));
        entryDates.auditOffline(r.offline(), paidOn, "retail.sale_payment", id, s.branchId());
        return new PaymentResult(payment, s.paidMinor() + r.amountMinor(), balance - r.amountMinor());
    }

    @Transactional(readOnly = true)
    PaymentList payments(UUID saleId) {
        Sale s = get(saleId);
        // ADR-055 (the owner's decision of 21 October 2026): a debt is open to every seller of the branch, but who took
        // each
        // payment is shown only to the owner (profit read there) or to the person who took it.
        Principal principal = CurrentPrincipal.require();
        boolean everyone = principal.may("retail.profit.read", s.branchId());
        return new PaymentList(repo.payments(s.id()).stream()
                .map(p -> everyone || principal.userId().equals(p.createdBy())
                        ? p
                        : new Payment(
                                p.id(),
                                p.saleId(),
                                p.amountMinor(),
                                p.currency(),
                                p.method(),
                                p.paidOn(),
                                p.journalEntryId(),
                                p.createdAt(),
                                null))
                .toList());
    }

    // ---- Customers -------------------------------------------------------------------------

    @Transactional
    Outcome<Customer> createCustomer(CustomerRequest r) {
        // Issue #1055 (ADR-153): a customer added on a phone with no network is made once under its temporary id.
        if (r.clientRef() != null) {
            Optional<UUID> made = refs.lock(NewRecordRefs.Kind.CUSTOMER, r.clientRef());
            if (made.isPresent()) {
                return new Outcome<>(forCaller(repo.customer(made.get()).orElseThrow()), true);
            }
        }
        Customer c = new Customer(
                UUID.randomUUID(), r.name().trim(), blankToNull(r.contact()), null, null, null, null, null, null, 1);
        repo.insertCustomer(c, CurrentPrincipal.require().userId());
        audit.record(AuditLog.Entry.created(
                "retail.customer.created", "retail.customer", c.id(), null, Map.of("name", c.name())));
        if (r.clientRef() != null) {
            refs.keep(NewRecordRefs.Kind.CUSTOMER, r.clientRef(), c.id());
        }
        return new Outcome<>(forCaller(repo.customer(c.id()).orElseThrow()), false);
    }

    /**
     * The group and list of a buyer are shown only while the capability is on and only to retail.pricelist.manage (they
     * say what the buyer pays); otherwise the buyer reads as before price lists.
     */
    private Customer forCaller(Customer c) {
        // The credit limit and the terms travel only while customer accounts are on (issue #196); off, the buyer reads
        // exactly as it did before them.
        boolean accountsOn = accounts.on();
        boolean showPricing = c.customerGroupId() == null && c.priceListId() == null
                || pricing.on() && CurrentPrincipal.require().hasPermission("retail.pricelist.manage");
        boolean showAccount = accountsOn || c.creditLimitMinor() == null && c.termsDays() == null;
        if (showPricing && showAccount) {
            return c;
        }
        return new Customer(
                c.id(),
                c.name(),
                c.contact(),
                c.createdAt(),
                c.balanceMinor(),
                showPricing ? c.customerGroupId() : null,
                showPricing ? c.priceListId() : null,
                accountsOn ? c.creditLimitMinor() : null,
                accountsOn ? c.termsDays() : null,
                c.version());
    }

    /** #146: edit a credit buyer's name or contact. Nothing else about a buyer changes, and none is deleted. */
    @Transactional
    Customer updateCustomer(UUID id, String ifMatch, UpdateCustomerRequest r) {
        int expected = Versions.fromIfMatch(ifMatch);
        Customer before = repo.customer(id).orElseThrow(ApiException::notFound);
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        String name = r.name() == null ? before.name() : r.name().trim();
        String contact = r.contact() == null ? before.contact() : blankToNull(r.contact());
        if (name.isEmpty()) {
            throw ApiException.validation(
                    List.of(new ApiException.FieldProblem("name", "invalid", "The name must not be blank.")));
        }
        Map<String, Object> was = new java.util.LinkedHashMap<>();
        Map<String, Object> now = new java.util.LinkedHashMap<>();
        if (!name.equals(before.name())) {
            was.put("name", before.name());
            now.put("name", name);
        }
        if (!java.util.Objects.equals(contact, before.contact())) {
            now.put("contact_changed", true);
        }
        if (now.isEmpty()) {
            return forCaller(before);
        }
        if (repo.updateCustomer(id, name, contact, expected) == 0) {
            throw repo.customer(id).map(c -> Versions.conflict(c.version())).orElseGet(ApiException::notFound);
        }
        audit.record(new AuditLog.Entry("retail.customer.updated", "retail.customer", id, null, was, now));
        return forCaller(repo.customer(id).orElseThrow());
    }

    @Transactional(readOnly = true)
    CustomerList customers(String query, Integer limit, String cursor) {
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Search.Query search = Search.parse(query);
        Search.After position = Search.unwrap(search, cursor);
        com.rincoltech.bms.kernel.Cursor.Key after =
                com.rincoltech.bms.kernel.Cursor.decodeKey(position.cursor()).orElse(null);
        List<SalesRepository.CustomerRow> rows = repo.customers(
                search,
                size + 1,
                CurrentPrincipal.require().branchFilter("retail.sale.read", null),
                position.rank(),
                after);
        boolean more = rows.size() > size;
        List<SalesRepository.CustomerRow> page = more ? rows.subList(0, size) : rows;
        // The key is the database's own lower(name), so the cursor agrees with the ORDER BY.
        String next = more
                ? Search.wrap(
                        search,
                        page.getLast().rank(),
                        com.rincoltech.bms.kernel.Cursor.encode(page.getLast().sortKey() + "|"
                                + page.getLast().customer().id()))
                : null;
        return new CustomerList(
                page.stream()
                        .map(SalesRepository.CustomerRow::customer)
                        .map(this::forCaller)
                        .toList(),
                next);
    }

    /** FR-RET-05: what the customer owes on credit sales in the caller's branch scope. */
    @Transactional(readOnly = true)
    CustomerBalance balance(UUID customerId) {
        Customer customer = repo.customer(customerId).orElseThrow(ApiException::notFound);
        List<UUID> filter = CurrentPrincipal.require().branchFilter("retail.sale.read", null);
        List<SalesRepository.OpenRow> rows = repo.openSaleRows(customerId, filter);
        long owed = rows.stream().mapToLong(r -> r.sale().balanceMinor()).reduce(0, Math::addExact);
        // Which sales are imported, and which are counted when the buyer pays (their payments are dated today), is said
        // only
        // while customer accounts are on (issue #196, ADR-043); off, the answer is as before.
        boolean accountsOn = accounts.on();
        CreditPeriods periods = capabilities.onPaymentPeriods();
        List<OpenSale> open = rows.stream()
                .map(r -> {
                    OpenSale s = r.sale();
                    boolean imported = Boolean.TRUE.equals(s.historical());
                    return new OpenSale(
                            s.saleId(),
                            s.saleNo(),
                            s.branchId(),
                            s.saleDate(),
                            s.dueDate(),
                            s.totalMinor(),
                            s.paidMinor(),
                            s.balanceMinor(),
                            accountsOn ? s.historical() : null,
                            accountsOn && !imported && periods.counts(s.saleDate(), r.createdAt())
                                    ? Boolean.TRUE
                                    : null);
                })
                .toList();
        List<SalesApi.FeeOwed> fees = repo.unpaidOrderFees(customerId, filter);
        long feesOwed = fees.stream().mapToLong(SalesApi.FeeOwed::feeMinor).reduce(0, Math::addExact);
        return new CustomerBalance(
                customerId,
                customer.name(),
                tenant.profile().currency(),
                owed,
                open,
                fees.isEmpty() ? null : feesOwed,
                fees.isEmpty() ? null : fees);
    }

    /**
     * Cost and profit need {@code retail.profit.read} in the sale's branch (ADR-017; review F5). While the
     * {@code price_lists} capability is off a sale says nothing about price lists, whatever it was made with: the list
     * and the way each line was priced are left out (issue #195), so the capability off reads exactly as before.
     */
    Sale visible(Sale s) {
        return visible(s, capabilities.onPaymentPeriods());
    }

    /** As above, with the rule's start read once by a caller that shows a list. */
    Sale visible(Sale s, CreditPeriods periods) {
        return visible(s, periods, CurrentPrincipal.require());
    }

    /** A sale read for its receipt link (issue #760, ADR-116), where nobody is signed in: as a reader without cost sees it. */
    Optional<Sale> forReceiptLink(UUID id) {
        return repo.find(id, false).map(Header::sale).map(s -> visible(s, capabilities.onPaymentPeriods(), null));
    }

    /** As above for this caller, or for nobody ({@code null}): then cost, profit and who made the sale are left out. */
    private Sale visible(Sale s, CreditPeriods periods, Principal principal) {
        boolean hideCost = principal == null || !principal.may("retail.profit.read", s.branchId());
        UUID me = principal == null ? null : principal.userId();
        // Who made or voided a sale is shown to those who may read profit there, and to the person themselves.
        UUID createdBy = hideCost && !java.util.Objects.equals(me, s.createdBy()) ? null : s.createdBy();
        UUID voidedBy = hideCost && !java.util.Objects.equals(me, s.voidedBy()) ? null : s.voidedBy();
        boolean hidePricing = !pricing.on();
        // A credit sale whose counting day (the later of its date and its entry day) is on or after the first day of
        // the rule "when the buyer pays" is paid on the day the payment
        // counts on (ADR-043).
        boolean counted =
                s.paymentMethod().equals("credit") && !s.historical() && periods.counts(s.saleDate(), s.createdAt());
        if (!hideCost && !hidePricing && counted == s.countedWhenPaid()) {
            return s;
        }
        return new Sale(
                s.id(),
                s.saleNo(),
                s.branchId(),
                s.saleDate(),
                s.paymentMethod(),
                s.customerId(),
                s.buyerName(),
                s.buyerContact(),
                s.dueDate(),
                s.status(),
                s.currency(),
                s.totalMinor(),
                s.paidMinor(),
                s.balanceMinor(),
                hideCost ? null : s.costTotalMinor(),
                hideCost ? null : s.profitMinor(),
                hidePricing ? null : s.priceListId(),
                hidePricing ? null : s.priceList(),
                s.lines().stream()
                        .map(l -> new SaleLine(
                                l.id(),
                                l.lineNo(),
                                l.productId(),
                                l.code(),
                                l.description(),
                                l.qty(),
                                l.unitPriceMinor(),
                                l.lineTotalMinor(),
                                hideCost ? null : l.unitCostMinor(),
                                hideCost ? null : l.lineCostMinor(),
                                l.saleUnitId(),
                                l.saleUnit(),
                                l.saleQty(),
                                l.saleUnitPriceMinor(),
                                l.unitFactor(),
                                hidePricing ? null : l.price(),
                                l.leftAfterQty()))
                        .toList(),
                s.historical(),
                s.createdAt(),
                createdBy,
                s.voidedAt(),
                voidedBy,
                s.voidReason(),
                s.version(),
                s.writeOff(),
                counted,
                s.deliveryFeeOwedMinor(),
                s.device(),
                s.hasReceiptPhoto(),
                s.edit(),
                s.sellerName(),
                s.waiting());
    }

    /** 409 {@code sale_written_off}: what a sale whose unpaid part was written off refuses (ADR-043). */
    static ApiException writtenOff(String words) {
        return new ApiException(HttpStatus.CONFLICT, "sale_written_off", "Sale written off", words);
    }

    static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }
}
