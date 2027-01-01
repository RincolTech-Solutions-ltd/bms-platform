package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.approvals.Approvals;
import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.purchasing.internal.OrdersRepository.OrderRow;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Purchase orders (issue #1321, slice 3g of #1243, ADR-196): every order under the status and search on screen,
 * newest first as the list, then, with more than one shop, what was ordered from each supplier with every shop in its own
 * column and a Total last. A search is run once, at the request; the orders it found are frozen and the text is kept masked.
 */
@Component
class PurchaseOrdersExport implements ScreenExport {

    static final String KEY = "retail.export.purchase_orders";
    static final String STATUS = "status";

    private final OrdersRepository repo;
    private final Approvals approvals;
    private final RetailBranchContext branches;
    private final RetailCapabilities capabilities;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int matchesHeld;

    PurchaseOrdersExport(
            OrdersRepository repo,
            Approvals approvals,
            RetailBranchContext branches,
            RetailCapabilities capabilities,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.repo = repo;
        this.approvals = approvals;
        this.branches = branches;
        this.capabilities = capabilities;
        this.tenant = tenant;
        this.clock = clock;
        this.matchesHeld = matchesHeld;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Purchase orders";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/purchase-orders";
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
                false,
                List.of(
                        new Param(
                                STATUS,
                                "enum",
                                false,
                                "The status on screen; every order when absent.",
                                OrdersService.STATES),
                        new Param(
                                PurchaseExports.SEARCH, "text", false, "The order number or supplier searched for.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        capabilities.require(RetailCapabilities.PURCHASING);
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        String status = PurchaseExports.choice(params, STATUS, OrdersService.STATES);
        String q = PurchaseExports.search(params);
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        Map<String, Object> scope = new LinkedHashMap<>();
        List<UUID> filter = PurchaseExports.freeze(principal, branches, asked, normal, scope, null, null, today);
        if (status != null) {
            normal.put(STATUS, status);
        }
        PurchaseExports.putSearch(normal, q);
        if (q != null) {
            scope.put(
                    PurchaseExports.MATCHES,
                    PurchaseExports.ids(
                            found(filter, status, Search.parse(q), PurchasingService.ownRecordsOnly(), matchesHeld)));
        }
        return new Prepared(normal, scope, today);
    }

    /** The orders the search finds, as the caller would page through the list now; more than {@code limit} is refused. */
    private List<UUID> found(List<UUID> filter, String status, Search.Query search, UUID own, int limit) {
        List<UUID> out = new ArrayList<>();
        Set<UUID> waiting = approvals.waitingSubjects(PurchaseOrderAction.TYPE);
        Instant after = null;
        UUID afterId = null;
        while (true) {
            List<OrderRow> page = repo.page(
                    filter, null, status, waiting, null, null, search, after, afterId, PurchaseExports.PAGE, own);
            page.forEach(o -> out.add(o.id()));
            if (out.size() > limit) {
                throw PurchaseExports.tooWide("orders");
            }
            if (page.size() < PurchaseExports.PAGE) {
                return out;
            }
            after = page.getLast().createdAt();
            afterId = page.getLast().id();
        }
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        return PurchaseExports.dedupe(run);
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        // The purchasing capability is checked again at download (review of #1323): a business that turned it off sees
        // no
        // file of its screens.
        return capabilities.enabled(RetailCapabilities.PURCHASING)
                && PurchaseExports.stillAllowed(CurrentPrincipal.require(), run);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = PurchaseExports.uuids(run, PurchaseExports.BRANCHES);
        Map<UUID, String> shops = PurchaseExports.shops(run);
        String status = (String) run.params().get(STATUS);
        List<UUID> matches = PurchaseExports.uuids(run, PurchaseExports.MATCHES);
        Set<UUID> wanted = matches == null ? null : new HashSet<>(matches);
        UUID own = PurchaseExports.own(run);
        // Issue #1835: as the list says it, an order that waits for a second person is no longer a draft.
        Set<UUID> waiting = approvals.waitingSubjects(PurchaseOrderAction.TYPE);

        ReportOutput.Table table = out.table(
                "orders",
                "Purchase orders",
                List.of(
                        new Column("ordered_on", "Ordered on", Kind.DATE),
                        new Column("order_no", "Order", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("supplier", "Supplier", Kind.TEXT),
                        new Column("expected_on", "Expected on", Kind.DATE),
                        new Column("lines", "Lines", Kind.COUNT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("total_minor", "Total", Kind.MONEY)));
        Map<String, Map<UUID, Long>> bySupplier = new LinkedHashMap<>();
        Map<String, String> supplierNames = new LinkedHashMap<>();
        Set<UUID> withFigures = new HashSet<>();
        long total = 0;
        Instant after = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<OrderRow> page = repo.page(
                    filter, null, status, waiting, null, null, null, after, afterId, PurchaseExports.PAGE, own);
            for (OrderRow o : page) {
                if (wanted != null && !wanted.contains(o.id())) {
                    continue;
                }
                table.row(
                        o.orderedOn(),
                        PurchaseExports.nonNull(o.orderNo()),
                        shops.getOrDefault(o.branchId(), ""),
                        PurchaseExports.nonNull(o.supplierName()),
                        o.expectedOn(),
                        (long) o.lineCount(),
                        PurchaseExports.words(
                                "draft".equals(o.status()) && waiting.contains(o.id())
                                        ? OrdersService.WAITS
                                        : o.status()),
                        o.totalMinor());
                if (!"cancelled".equals(o.status())) {
                    total += o.totalMinor();
                    String key = String.valueOf(o.supplierId());
                    supplierNames.put(key, PurchaseExports.nonNull(o.supplierName()));
                    bySupplier
                            .computeIfAbsent(key, k -> new LinkedHashMap<>())
                            .merge(o.branchId(), o.totalMinor(), Long::sum);
                    withFigures.add(o.branchId());
                }
            }
            if (page.size() < PurchaseExports.PAGE) {
                break;
            }
            after = page.getLast().createdAt();
            afterId = page.getLast().id();
        }
        table.total(null, "Total of orders not cancelled", null, null, null, null, null, total);

        // ADR-196 decision 4: more than one shop, each its own column, the Total last.
        List<ShopColumns.Shop> columns = columns(shops, PurchaseExports.closed(run), withFigures);
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("supplier", "Supplier", Kind.TEXT)),
                    "Ordered",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            bySupplier.forEach((supplier, each) -> each.forEach((shop, amount) -> {
                if (shops.containsKey(shop)) {
                    byShop.add(supplier, List.of(supplierNames.get(supplier)), shop, amount);
                }
            }));
            byShop.write(out, "ordered_by_shop", "Ordered by supplier and shop", "Total");
        }
        out.note("Cancelled orders are listed and left out of every total.");
    }

    /** The shops as columns: every open shop of the file, and a closed one only with figures (review of #1302). */
    static List<ShopColumns.Shop> columns(Map<UUID, String> shops, Set<UUID> closed, Set<UUID> withFigures) {
        List<ShopColumns.Shop> out = new ArrayList<>();
        shops.forEach((id, name) -> {
            if (!closed.contains(id) || withFigures.contains(id)) {
                out.add(new ShopColumns.Shop(id, name));
            }
        });
        return out;
    }
}
