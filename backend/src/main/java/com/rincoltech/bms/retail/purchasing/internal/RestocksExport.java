package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.LineBranch;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.Purchase;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.PurchaseLine;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.stereotype.Component;

/**
 * Export on Restocks (issue #1321, slice 3g of #1243, ADR-196): every restock of the days, status and shop on screen, oldest
 * first as the list; then every line with each shop's quantity on its own row; then, with more than one shop, what was bought
 * of each item with every shop in its own column. A restock that also stocked shops outside the file shows these shops'
 * quantities and amounts only, as the list does for a caller who sees part of it (review F11). Without
 * {@code retail.profit.read} the file holds the caller's own restocks only, as the list (ADR-055).
 */
@Component
class RestocksExport implements ScreenExport {

    static final String KEY = "retail.export.restocks";
    static final String STATUS = "status";
    static final List<String> STATUSES = List.of("posted", "voided");
    static final Map<String, String> PAID_BY =
            Map.of("cash", "Cash", "mobile_money", "Mobile money", "bank", "Bank", "credit", "On credit");

    /** Issue #1881: one purchase only, in a file for staff. */
    static final String PURCHASE = "purchase_id";

    private final PurchasingRepository repo;
    private final RetailBranchContext branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final StaffPurchases staffFile;

    RestocksExport(PurchasingRepository repo, RetailBranchContext branches, CurrentTenant tenant, BusinessClock clock) {
        this.repo = repo;
        this.staffFile = new StaffPurchases(repo);
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Past purchases";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/restocks";
    }

    // JUSTIFICATION-A3: issue #1885, one purchase sent to staff has its own title and head line.
    /** Issue #1885: one purchase sent to staff is {@code Stock that came in}; every other file is {@code Past purchases}. */
    @Override
    public String title(Map<String, Object> params) {
        return params != null && params.get(PURCHASE) != null ? "Stock that came in" : fileReport();
    }

    /** One purchase says its number and day, {@code Purchase RP00000041, 31 Dec 2026}, after its shop when one was chosen. */
    @Override
    public String headLine(Map<String, Object> params, String shops) {
        Object period = params.get(ScreenExports.PERIOD);
        if (params.get(PURCHASE) == null || period == null || shops == null || !shops.equals("All shops")) {
            return ScreenExports.headLine(shops, params);
        }
        return String.valueOf(period);
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PurchaseExports.PERMISSION;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(),
                true,
                List.of(
                        new Param(STATUS, "enum", false, "Not voided or voided; every purchase when absent.", STATUSES),
                        ScreenExports.forStaffParam(),
                        new Param(PURCHASE, "text", false, "One purchase only, for staff (Send to staff).")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        String status = PurchaseExports.choice(params, STATUS, STATUSES);
        LocalDate from = ReportParams.date(params, ScreenExports.FROM, null);
        LocalDate to = ReportParams.date(params, ScreenExports.TO, null);
        if (from != null && to != null && from.isAfter(to)) {
            throw ReportParams.invalid(ScreenExports.FROM, "from is after to.");
        }
        // JUSTIFICATION-A3: issue #1881's two parameters, for staff and one purchase, each frozen and checked at the
        // request.
        boolean staff = ScreenExports.forStaff(params);
        UUID purchaseId = purchaseOf(params);
        if (purchaseId != null && !staff) {
            throw ReportParams.invalid(PURCHASE, "One purchase is sent for staff only.");
        }
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        Map<String, Object> scope = new LinkedHashMap<>();
        List<UUID> filter = PurchaseExports.freeze(principal, branches, asked, normal, scope, from, to, today);
        if (purchaseId != null) {
            // As the purchase's own page reads it: the caller's shops, and their own purchases without profit read.
            UUID own = PurchaseExports.own(new Prepared(normal, scope, today));
            Purchase one = repo.find(purchaseId, filter)
                    .filter(p -> own == null || own.equals(p.createdBy()))
                    .orElseThrow(ApiException::notFound);
            normal.put(PURCHASE, purchaseId.toString());
            normal.put(
                    ScreenExports.PERIOD,
                    ("Purchase " + PurchaseExports.nonNull(one.purchaseNo())).strip() + ", "
                            + ScreenExports.day(one.purchasedOn()));
        }
        if (staff) {
            normal.put(ScreenExports.FOR_STAFF, "true");
        }
        scope.put(ScreenExports.FOR_STAFF, staff);
        if (from != null) {
            normal.put(ScreenExports.FROM, from.toString());
        }
        if (to != null) {
            normal.put(ScreenExports.TO, to.toString());
        }
        if (status != null) {
            normal.put(STATUS, status);
        }
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = PurchaseExports.dedupe(run);
        out.put(ScreenExports.FOR_STAFF, run.scope().get(ScreenExports.FOR_STAFF));
        return out;
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        return PurchaseExports.stillAllowed(CurrentPrincipal.require(), run);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = PurchaseExports.uuids(run, PurchaseExports.BRANCHES);
        Map<UUID, String> shops = PurchaseExports.shops(run);
        Map<String, Object> p = run.params();
        LocalDate from = date(p.get(ScreenExports.FROM));
        LocalDate to = date(p.get(ScreenExports.TO));
        String status = (String) p.get(STATUS);
        UUID own = PurchaseExports.own(run);
        if (Boolean.TRUE.equals(run.scope().get(ScreenExports.FOR_STAFF))) {
            UUID one = purchaseOf(p);
            if (one != null) {
                List<Purchase> only = repo.find(one, filter)
                        .filter(x -> own == null || own.equals(x.createdBy()))
                        .map(List::of)
                        .orElse(List.of());
                staffFile.write(out, run, only);
            } else {
                staffFile.write(out, run, everyPurchase(out, filter, from, to, status, own));
            }
            return;
        }

        // The report output streams one table at a time, so the restocks are read twice: once for their own sheet and
        // its total, once for their lines.
        Map<UUID, String> suppliers = new LinkedHashMap<>();
        ReportOutput.Table restocks = out.table(
                "restocks",
                "Past purchases",
                List.of(
                        new Column("purchased_on", "Bought on", Kind.DATE),
                        new Column("purchase_no", "Purchase", Kind.TEXT),
                        new Column("supplier", "Supplier", Kind.TEXT),
                        new Column("payment_method", "Paid by", Kind.TEXT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("lines", "Lines", Kind.COUNT),
                        new Column("total_minor", "Total", Kind.MONEY)));
        long[] total = {0};
        boolean[] partial = {false};
        pages(out, filter, from, to, status, own, page -> {
            Set<UUID> unknown = new HashSet<>();
            page.forEach(x -> {
                if (x.supplierId() != null && !suppliers.containsKey(x.supplierId())) {
                    unknown.add(x.supplierId());
                }
            });
            suppliers.putAll(repo.supplierNames(unknown));
            for (Purchase x : page) {
                boolean voided = "voided".equals(x.status());
                partial[0] |= Boolean.TRUE.equals(x.partial());
                restocks.row(
                        x.purchasedOn(),
                        PurchaseExports.nonNull(x.purchaseNo()),
                        x.supplierId() == null ? "" : suppliers.getOrDefault(x.supplierId(), ""),
                        PAID_BY.getOrDefault(x.paymentMethod(), PurchaseExports.words(x.paymentMethod())),
                        voided ? "Voided" : "Recorded",
                        (long) x.lines().size(),
                        x.totalMinor());
                if (!voided) {
                    total[0] += x.totalMinor();
                }
            }
        });
        restocks.total(null, "Total of purchases not voided", null, null, null, null, total[0]);

        ReportOutput.Table lines = out.table(
                "lines",
                "Purchase lines",
                List.of(
                        new Column("purchased_on", "Bought on", Kind.DATE),
                        new Column("purchase_no", "Purchase", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("code", "Code", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("qty", "Quantity", Kind.QUANTITY),
                        new Column("cost_minor", "Buying price", Kind.MONEY),
                        new Column("amount_minor", "Amount", Kind.MONEY),
                        new Column("status", "Status", Kind.TEXT)));
        Map<String, List<Object>> itemLead = new LinkedHashMap<>();
        Map<String, Map<UUID, BigDecimal>> bought = new LinkedHashMap<>();
        Set<UUID> withFigures = new HashSet<>();
        pages(out, filter, from, to, status, own, page -> {
            for (Purchase x : page) {
                boolean voided = "voided".equals(x.status());
                String state = voided ? "Voided" : "Recorded";
                for (PurchaseLine l : x.lines()) {
                    for (LineBranch b : l.qtyByBranch()) {
                        BigDecimal qty = new BigDecimal(b.qty());
                        lines.row(
                                x.purchasedOn(),
                                PurchaseExports.nonNull(x.purchaseNo()),
                                PurchaseExports.nonNull(l.description()),
                                PurchaseExports.nonNull(l.code()),
                                shops.getOrDefault(b.branchId(), ""),
                                PurchaseExports.nonNull(l.baseUnit()),
                                qty,
                                l.costMinor(),
                                amount(qty, l.costMinor()),
                                state);
                        if (!voided && shops.containsKey(b.branchId())) {
                            String key = String.valueOf(l.productId());
                            itemLead.putIfAbsent(
                                    key,
                                    List.of(
                                            PurchaseExports.nonNull(l.description()),
                                            PurchaseExports.nonNull(l.code())));
                            bought.computeIfAbsent(key, k -> new LinkedHashMap<>())
                                    .merge(b.branchId(), qty, BigDecimal::add);
                            withFigures.add(b.branchId());
                        }
                    }
                }
            }
        });

        // ADR-196 decision 4: what was bought of each item, a column per shop and a Total last. Items are in their own
        // units, so the table has no Total row.
        List<ShopColumns.Shop> columns = PurchaseOrdersExport.columns(shops, PurchaseExports.closed(run), withFigures);
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("item", "Item", Kind.TEXT), new Column("code", "Code", Kind.TEXT)),
                    "Bought",
                    Kind.QUANTITY,
                    ShopColumns.HELD_ROWS);
            bought.forEach(
                    (item, each) -> each.forEach((shop, qty) -> byShop.add(item, itemLead.get(item), shop, qty)));
            byShop.writeWithoutTotalRow(out, "bought_by_shop", "Bought by item and shop");
            out.note("Bought by item and shop has no Total row: its items are counted in different units.");
        }
        out.note("Quantities are in each item's usual unit, and the buying price is per that unit. Voided purchases are"
                + " listed and left out of every total.");
        if (partial[0]) {
            out.note(
                    "Some purchases also stocked shops outside this file: their lines and totals here are for these shops"
                            + " only.");
        }
    }

    /** Each page of the restocks of the file, oldest first, as the screen pages them. */
    private void pages(
            ReportOutput out,
            List<UUID> filter,
            LocalDate from,
            LocalDate to,
            String status,
            UUID own,
            Consumer<List<Purchase>> each) {
        Instant after = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<Purchase> page = repo.page(
                    filter,
                    filter,
                    from,
                    to,
                    null,
                    null,
                    null,
                    status,
                    false,
                    after,
                    afterId,
                    PurchaseExports.PAGE,
                    own);
            each.accept(page);
            if (page.size() < PurchaseExports.PAGE) {
                return;
            }
            after = page.getLast().createdAt();
            afterId = page.getLast().id();
        }
    }

    // JUSTIFICATION-A3: issue #1881's reads for the file for staff: every purchase of the file, and the one asked for.
    /** Every restock of the file, oldest first, for the file for staff. */
    private List<Purchase> everyPurchase(
            ReportOutput out, List<UUID> filter, LocalDate from, LocalDate to, String status, UUID own) {
        List<Purchase> all = new ArrayList<>();
        pages(out, filter, from, to, status, own, all::addAll);
        return all;
    }

    /** The one purchase asked for, or null. */
    static UUID purchaseOf(Map<String, Object> params) {
        Object v = params.get(PURCHASE);
        if (v == null || String.valueOf(v).isBlank()) {
            return null;
        }
        try {
            return UUID.fromString(String.valueOf(v).strip());
        } catch (IllegalArgumentException e) {
            throw ReportParams.invalid(PURCHASE, "Give an id.");
        }
    }

    /** The quantity at the buying price, or blank when too large for an amount. */
    static Long amount(BigDecimal qty, long costMinor) {
        try {
            return Quantities.value(qty, costMinor);
        } catch (ArithmeticException e) {
            return null;
        }
    }

    private static LocalDate date(Object v) {
        return v == null ? null : LocalDate.parse(String.valueOf(v));
    }
}
