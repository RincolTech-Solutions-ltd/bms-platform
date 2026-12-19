package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Cell;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Item;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Report;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Shop;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/**
 * Export on Item by shop (issue #1243 slice 2, ADR-196, ADR-197): the period and shops on screen, every item up to the
 * matrix's own limit. One table per figure, each with the items as rows, each shop in its own column and a Total column last,
 * as the old master sheet had them: what was sold and its amount for everyone who may read the screen; what was bought, used
 * or spoilt and the profit only with {@code retail.profit.read} in every shop covered; stock only with {@code retail.stock.read}
 * there (ADR-055). The access is frozen at the request and checked again at download.
 */
@Component
class ItemByShopExport implements ScreenExport {

    static final String KEY = "retail.export.item_by_shop";
    static final String SALE_READ = "retail.sale.read";

    private final ItemByShopService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    ItemByShopExport(ItemByShopService service, ReportShops shops, CurrentTenant tenant, BusinessClock clock) {
        this.service = service;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Item by shop";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/evaluation";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return SALE_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(List.of(), true, List.of());
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = AnalyticsSupport.everySellerFilter(principal, asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Window w = AnalyticsSupport.window(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        boolean profit = AnalyticsSupport.profitVisible(principal, filter);
        boolean stock = AnalyticsSupport.heldEverywhere(principal, ItemByShopService.STOCK_READ, filter);
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(SALE_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, shops.closedOf(SALE_READ, names));
        scope.put("profit", profit);
        scope.put("stock", stock);
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        return Map.of("profit", run.scope().get("profit"), "stock", run.scope().get("stock"));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        List<UUID> filter = ReportShops.branches(run);
        return ReportShops.stillCovers(SALE_READ, filter)
                && ReportShops.stillHeldEverywhere(SalesAnalysisExport.ALL_SELLERS, filter)
                && (!Boolean.TRUE.equals(run.scope().get("profit"))
                        || ReportShops.stillHeldEverywhere(PROFIT_READ, filter))
                && (!Boolean.TRUE.equals(run.scope().get("stock"))
                        || ReportShops.stillHeldEverywhere(ItemByShopService.STOCK_READ, filter));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        boolean profit = Boolean.TRUE.equals(run.scope().get("profit"));
        boolean stock = Boolean.TRUE.equals(run.scope().get("stock"));
        Window w = new Window(
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM))),
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO))));
        Report report = service.reportOf(ReportShops.branches(run), w, ItemByShopService.MAX_TOP, profit, stock);

        write(out, report, "qty_sold", "Quantity sold", Kind.QUANTITY, c -> qty(c.qtySold()));
        write(out, report, "sales", "Sales", Kind.MONEY, Cell::salesMinor);
        if (profit) {
            write(out, report, "qty_purchased", "Quantity bought in", Kind.QUANTITY, c -> qty(c.qtyPurchased()));
            write(out, report, "purchases", "Bought in, at buying price", Kind.MONEY, Cell::purchasesMinor);
            write(out, report, "used_or_spoilt", "Used or spoilt, at cost", Kind.MONEY, Cell::usedOrSpoiltCostMinor);
            write(out, report, "gross_profit", "Gross profit", Kind.MONEY, Cell::grossProfitMinor);
            write(
                    out,
                    report,
                    "profit_after_damage",
                    "Profit less damage and use",
                    Kind.MONEY,
                    Cell::profitAfterDamageMinor);
        }
        if (stock) {
            write(out, report, "qty_in_stock", "In stock today", Kind.QUANTITY, c -> qty(c.qtyInStock()));
        }
        if (profit && stock) {
            write(out, report, "stock_at_cost", "Stock at buying price", Kind.MONEY, Cell::stockAtCostMinor);
        }
        if (report.itemsTotal() > report.byProductBranch().size()) {
            out.note("The items with the largest sales, "
                    + report.byProductBranch().size() + " of " + report.itemsTotal()
                    + "; the totals cover every item.");
        }
    }

    /** One figure's table: an item a row, a shop a column, the Total last; the shops' totals in the total row. */
    private static void write(
            ReportOutput out, Report report, String key, String title, Kind kind, Function<Cell, Object> value) {
        List<Shop> shopList = report.branches();
        List<Column> columns = new ArrayList<>(List.of(
                new Column("item", "Item", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT)));
        for (int i = 0; i < shopList.size(); i++) {
            columns.add(new Column("shop_" + (i + 1), shopList.get(i).name(), kind));
        }
        // One shop: its column is the whole, so no Total column (ADR-196 decision 4).
        boolean many = shopList.size() > 1;
        if (many) {
            columns.add(new Column("total", "Total", kind));
        }
        ReportOutput.Table table = out.table(key, title, columns);
        for (Item item : report.byProductBranch()) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>(List.of(
                    item.label() == null ? "" : item.label(),
                    item.code() == null ? "" : item.code(),
                    item.unit() == null ? "" : item.unit()));
            item.shops().forEach(c -> cells.add(value.apply(c)));
            if (many) {
                cells.add(value.apply(item.total()));
            }
            table.row(cells.toArray());
        }
        List<Object> total = new ArrayList<>();
        total.add("Total");
        total.add(null);
        total.add(null);
        report.shopTotals().forEach(c -> total.add(value.apply(c)));
        if (many) {
            total.add(report.total() == null ? null : value.apply(report.total()));
        }
        table.total(total.toArray());
    }

    private static BigDecimal qty(String q) {
        return q == null ? null : new BigDecimal(q);
    }
}
