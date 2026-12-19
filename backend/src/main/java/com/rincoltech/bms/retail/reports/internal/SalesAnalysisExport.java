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
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Agg;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Dimension;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Order;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on the Sales analysis (issue #1243 slice 2, ADR-196): the period, shop and grouping on screen. The totals, the sales
 * by day, week or month, then every shop, category, item and salesperson of the period with their sales, and cost, profit and
 * margin only for a caller who may see profit in every shop covered (ADR-055, as the screen). With more than one shop, the
 * categories and items again with each shop's sales in its own column and a Total last. The screen's rule for every seller's
 * sales holds: a caller who sees their own sales only is refused, as on the screen.
 */
@Component
class SalesAnalysisExport implements ScreenExport {

    static final String KEY = "retail.export.sales_analysis";
    static final String SALE_READ = "retail.sale.read";
    static final String ALL_SELLERS = "retail.sale.all_sellers";
    static final String GROUP = "group";
    static final List<String> GROUPS = List.of("day", "week", "month");

    private final SalesAnalysisRepository repo;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    SalesAnalysisExport(SalesAnalysisRepository repo, ReportShops shops, CurrentTenant tenant, BusinessClock clock) {
        this.repo = repo;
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
        return "Sales analysis";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/sales-analysis";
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
        return ScreenExports.common(
                List.of(), true, List.of(new Param(GROUP, "enum", false, "The sales by day, week or month.", GROUPS)));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        // ADR-055: every seller's sales, as the screen; refused (403) to someone who sees their own sales only.
        List<UUID> filter = AnalyticsSupport.everySellerFilter(principal, asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Window w = AnalyticsSupport.window(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        boolean profit = AnalyticsSupport.profitVisible(principal, filter);
        String group = ReportParams.choice(params, GROUP, GROUPS, "day");
        Map<UUID, String> names = within(shops.visible(SALE_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        normal.put(GROUP, group);
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names);
        scope.put("profit", profit);
        return new Prepared(normal, scope, today);
    }

    /** The shops of {@code names} inside the filter; every one when the filter is every branch. */
    static Map<UUID, String> within(Map<UUID, String> names, List<UUID> filter) {
        if (filter == null) {
            return names;
        }
        Map<UUID, String> out = new LinkedHashMap<>();
        names.forEach((id, name) -> {
            if (filter.contains(id)) {
                out.put(id, name);
            }
        });
        return out;
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        return Map.of("profit", run.scope().get("profit"));
    }

    /** Every seller's sales and, for a file with profit, profit read: still held over the shops it covers. */
    @Override
    public boolean stillAllowed(Prepared run) {
        List<UUID> filter = ReportShops.branches(run);
        return ReportShops.stillCovers(SALE_READ, filter)
                && ReportShops.stillHeldEverywhere(ALL_SELLERS, filter)
                && (!Boolean.TRUE.equals(run.scope().get("profit"))
                        || ReportShops.stillHeldEverywhere(PROFIT_READ, filter));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = ReportShops.branches(run);
        Map<UUID, String> shopNames = ReportShops.shops(run);
        boolean profit = Boolean.TRUE.equals(run.scope().get("profit"));
        LocalDate from = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM)));
        LocalDate to = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO)));
        String group = String.valueOf(run.params().get(GROUP));

        writeSeries(out, filter, from, to, group, profit);
        List<Agg> byShop = repo.grouped(Dimension.BRANCH, filter, from, to, Order.SALES, null, SalesTables.ROWS);
        SalesTables.write(out, "by_shop", "Sales by shop", "Shop", byShop, false, profit, null);
        List<Agg> categories = repo.grouped(Dimension.CATEGORY, filter, from, to, Order.SALES, null, SalesTables.ROWS);
        SalesTables.write(out, "by_category", "Sales by category", "Category", categories, false, profit, null);
        SalesTables.byShop(
                out,
                repo,
                Dimension.CATEGORY,
                Order.SALES,
                shopNames,
                from,
                to,
                categories,
                "category_by_shop",
                "Category sales by shop",
                "Category",
                "Sales",
                Agg::sales);
        List<Agg> items = repo.grouped(Dimension.ITEM, filter, from, to, Order.SALES, null, SalesTables.ROWS);
        SalesTables.write(out, "by_item", "Sales by item", "Item", items, true, profit, null);
        SalesTables.byShop(
                out,
                repo,
                Dimension.ITEM,
                Order.SALES,
                shopNames,
                from,
                to,
                items,
                "item_by_shop",
                "Item sales by shop",
                "Item",
                "Sales",
                Agg::sales);
        List<Agg> sellers = repo.grouped(Dimension.SELLER, filter, from, to, Order.SALES, null, SalesTables.ROWS);
        SalesTables.write(out, "by_seller", "Sales by salesperson", "Salesperson", sellers, false, profit, null);
    }

    private void writeSeries(
            ReportOutput out, List<UUID> filter, LocalDate from, LocalDate to, String group, boolean profit) {
        Map<LocalDate, long[]> buckets = new TreeMap<>();
        for (SalesAnalysisRepository.Day d : repo.days(filter, from, to)) {
            long[] b = buckets.computeIfAbsent(SalesAnalysisService.bucket(d.day(), group), k -> new long[3]);
            b[0] += d.sales();
            b[1] += d.cost();
            b[2] += d.saleCount();
        }
        List<Column> columns = new java.util.ArrayList<>(List.of(
                new Column(
                        "period",
                        group.equals("week") ? "Week of" : group.equals("month") ? "Month" : "Day",
                        Kind.TEXT),
                new Column("sales_minor", "Sales", Kind.MONEY),
                new Column("sale_count", "Sales made", Kind.COUNT)));
        if (profit) {
            columns.add(new Column("profit_minor", "Gross profit", Kind.MONEY));
            columns.add(new Column("margin_bp", "Margin", Kind.BASIS_POINTS));
        }
        ReportOutput.Table table = out.table("series", "Sales by " + group, columns);
        long[] all = new long[3];
        for (Map.Entry<LocalDate, long[]> e : buckets.entrySet()) {
            out.checkpoint();
            long[] b = e.getValue();
            String title = group.equals("month")
                    ? ScreenExports.periodKey("month", e.getKey().toString())
                    : ScreenExports.day(e.getKey());
            table.row(
                    profit
                            ? new Object[] {title, b[0], b[2], b[0] - b[1], AnalyticsSupport.marginBp(b[0] - b[1], b[0])
                            }
                            : new Object[] {title, b[0], b[2]});
            for (int i = 0; i < 3; i++) {
                all[i] += b[i];
            }
        }
        table.total(
                profit
                        ? new Object[] {
                            "Total", all[0], all[2], all[0] - all[1], AnalyticsSupport.marginBp(all[0] - all[1], all[0])
                        }
                        : new Object[] {"Total", all[0], all[2]});
    }
}
