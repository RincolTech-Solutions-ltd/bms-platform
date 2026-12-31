package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Agg;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Dimension;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Order;
import com.rincoltech.bms.retail.stock.Quantities;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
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
    static final String SLOW_DAYS = "slow_days";
    static final String STOCK_BRANCHES = "stock_branches";

    private final SalesAnalysisRepository repo;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final Branches places;
    private final int rows;

    SalesAnalysisExport(
            SalesAnalysisRepository repo,
            ReportShops shops,
            CurrentTenant tenant,
            BusinessClock clock,
            Branches places,
            @Value("${bms.exports.list-rows:" + SalesTables.ROWS + "}") int rows) {
        this.repo = repo;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
        this.places = places;
        this.rows = rows;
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
                List.of(),
                true,
                List.of(
                        new Param(GROUP, "enum", false, "The sales by day, week or month.", GROUPS),
                        new Param(SLOW_DAYS, "integer", false, "Slow means no sale in this many days, 7 to 180.")));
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
        int slowDays = ReportParams.integer(
                params, SLOW_DAYS, SalesAnalysisService.MIN_SLOW_DAYS, SalesAnalysisService.MAX_SLOW_DAYS, 30);
        Map<UUID, String> names = within(shops.visible(SALE_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        normal.put(GROUP, group);
        normal.put(SLOW_DAYS, slowDays);
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, shops.closedOf(SALE_READ, names));
        scope.put("profit", profit);
        // The two stocked lists show stock, so they need stock read too: the shops both permissions cover, as on screen
        // (issue #1316). Absent: the caller reads no stock there and the lists are left out.
        List<UUID> stock = SalesAnalysisService.bothScopes(
                filter, principal.branchFilter(SalesAnalysisService.STOCK_READ, asked.isEmpty() ? null : asked));
        boolean stocked = stock == null || !stock.isEmpty();
        scope.put("stocked", stocked);
        scope.put(
                STOCK_BRANCHES,
                stock == null ? null : stock.stream().map(UUID::toString).toList());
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
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("profit", run.scope().get("profit"));
        out.put("stocked", run.scope().get("stocked"));
        out.put(STOCK_BRANCHES, run.scope().get(STOCK_BRANCHES));
        return out;
    }

    /** Every seller's sales and, for a file with profit, profit read: still held over the shops it covers. */
    @Override
    public boolean stillAllowed(Prepared run) {
        List<UUID> filter = ReportShops.branches(run);
        return ReportShops.stillCovers(SALE_READ, filter)
                && ReportShops.stillHeldEverywhere(ALL_SELLERS, filter)
                && (!Boolean.TRUE.equals(run.scope().get("profit"))
                        || ReportShops.stillHeldEverywhere(PROFIT_READ, filter))
                && (!Boolean.TRUE.equals(run.scope().get("stocked"))
                        || ReportShops.stillCovers(SalesAnalysisService.STOCK_READ, stockBranches(run)));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = ReportShops.branches(run);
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
                run,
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
                run,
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
        writeSoldAs(out, filter, from, to, profit);
        if (Boolean.TRUE.equals(run.scope().get("stocked"))) {
            // As on screen (ADR-041 amendment, issue #1582): a closed branch's sales count as sales, its stock is left
            // out.
            List<UUID> stock = stockBranches(run);
            List<UUID> open = places.withoutClosed(stock);
            int slowDays = ((Number) run.params().get(SLOW_DAYS)).intValue();
            // Counted back from the export's business day, as the screen counts back from today, whatever the dates.
            LocalDate today = run.asOf();
            writeStocked(
                    out,
                    "slow_movers",
                    "Slow movers, no sale in " + slowDays + " days",
                    repo.slowMovers(stock, open, today.minusDays(slowDays - 1L), today, rows),
                    profit);
            writeStocked(
                    out, "not_sold", "Items not sold in the period", repo.noSales(stock, open, from, to, rows), profit);
        }
    }

    /**
     * What was sold at the shop's own price and at each price list, then every item once for each way it was sold (issue #1817).
     * Neither table when nothing was sold at a price list.
     */
    private void writeSoldAs(ReportOutput out, List<UUID> filter, LocalDate from, LocalDate to, boolean profit) {
        List<Agg> ways = repo.soldAs(filter, from, to);
        if (ways.isEmpty()) {
            return;
        }
        SalesTables.write(out, "sold_as", "Retail and price lists", "Sold as", ways, false, profit, null);
        List<Column> columns = new ArrayList<>(List.of(
                new Column("sold_as", "Sold as", Kind.TEXT),
                new Column("name", "Item", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("qty", "Quantity sold", Kind.QUANTITY),
                new Column("sales_minor", "Sales", Kind.MONEY)));
        if (profit) {
            columns.add(new Column("profit_minor", "Gross profit", Kind.MONEY));
            columns.add(new Column("margin_bp", "Margin", Kind.BASIS_POINTS));
        }
        String title = "Items by how they were sold";
        ReportOutput.Table table = out.table("item_sold_as", title, columns);
        for (Agg way : ways) {
            List<Agg> items =
                    repo.itemsSoldAs(new SalesAnalysisRepository.SoldAs(way.id()), filter, from, to, SalesTables.ROWS);
            for (Agg a : items) {
                out.checkpoint();
                List<Object> cells = new ArrayList<>(
                        java.util.Arrays.asList(way.label(), a.label(), a.code(), a.unit(), a.qty(), a.sales()));
                if (profit) {
                    cells.add(a.sales() - a.cost());
                    cells.add(AnalyticsSupport.marginBp(a.sales() - a.cost(), a.sales()));
                }
                table.row(cells.toArray());
            }
            ScreenExports.cutNote(
                    out,
                    title + ", " + way.label(),
                    items.size(),
                    items.isEmpty() ? 0 : items.getFirst().total());
        }
    }

    /** One of the two stocked lists: every item up to the list limit, the rest said; its value at price with profit. */
    private static void writeStocked(
            ReportOutput out, String key, String title, List<SalesAnalysisRepository.Stocked> items, boolean profit) {
        List<Column> columns = new ArrayList<>(List.of(
                new Column("item", "Item", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("qty", "In stock", Kind.QUANTITY)));
        if (profit) {
            columns.add(new Column("stock_at_price_minor", "Stock at selling price", Kind.MONEY));
        }
        ReportOutput.Table table = out.table(key, title, columns);
        boolean outOfRange = false;
        for (SalesAnalysisRepository.Stocked s : items) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>(List.of(
                    s.description() == null ? "" : s.description(),
                    s.code() == null ? "" : s.code(),
                    s.unit() == null ? "" : s.unit(),
                    s.qty()));
            if (profit) {
                Long value = valueAtPrice(s.qty(), s.sellMinor());
                outOfRange |= value == null;
                cells.add(value);
            }
            table.row(cells.toArray());
        }
        ScreenExports.cutNote(
                out, title, items.size(), items.isEmpty() ? 0 : items.getFirst().total());
        if (outOfRange) {
            out.note(title + ": an item's stock is too large to value; its value is blank.");
        }
    }

    /**
     * The stock's value at its selling price, or null when it is too large for an amount: the cell is left blank, as Stock
     * value leaves it (review of #1320), and the file still made.
     */
    static Long valueAtPrice(BigDecimal qty, long sellMinor) {
        try {
            return Quantities.value(qty, sellMinor);
        } catch (ArithmeticException e) {
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    static List<UUID> stockBranches(Prepared run) {
        Object b = run.scope().get(STOCK_BRANCHES);
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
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
        List<Column> columns = new ArrayList<>(List.of(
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
