package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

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
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.CoverRow;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.DeadItem;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.Report;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.Shrinkage;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.SlowItem;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Stock health (issue #1243 slice 3, ADR-196): the shop, days and buying rule on screen. Running low with what to
 * buy, the lowest cover, not selling (no sale in 90 days), the slow movers with the shop where each sells better, and the
 * shrinkage by shop; with more than one shop, the stock of the items running low with each shop in its own column and a
 * Total last. Every row, not only the screen's top rows. Cost and the value of stock go with {@code retail.profit.read} in the
 * row's shop (ADR-055), frozen at the request and checked again at download.
 */
@Component
class StockHealthExport implements ScreenExport {

    static final String KEY = "retail.export.stock_health";
    static final String STOCK_READ = "retail.stock.read";
    static final String LEAD = "lead_days";
    static final String COVER = "cover_days";
    /**
     * Every row of each list, not only the screen's top rows; bounded for the runner's heap at {@code bms.exports.list-rows}
     * (5,000), and the file says when a list was cut there (review of #1309).
     */
    static final int ROWS = 5_000;

    private final StockHealthService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int rows;

    StockHealthExport(
            StockHealthService service,
            ReportShops shops,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value("${bms.exports.list-rows:" + ROWS + "}") int rows) {
        this.service = service;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
        this.rows = rows;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Stock health";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/stock-health";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return STOCK_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(),
                true,
                List.of(
                        new Param(LEAD, "integer", false, "Buy when the cover is under this many days."),
                        new Param(COVER, "integer", false, "Buy enough for this many days.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(STOCK_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Window w = AnalyticsSupport.window(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        int lead = StockHealthService.leadDays(ReportParams.integer(
                params, LEAD, 1, StockHealthService.MAX_DAYS, StockHealthService.DEFAULT_LEAD_DAYS));
        int cover = StockHealthService.coverDays(
                ReportParams.integer(
                        params,
                        COVER,
                        1,
                        StockHealthService.MAX_DAYS,
                        Math.max(lead, StockHealthService.DEFAULT_COVER_DAYS)),
                lead);
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(STOCK_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        normal.put(LEAD, lead);
        normal.put(COVER, cover);
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, shops.closedOf(STOCK_READ, names));
        // ADR-055: the shops whose cost and stock value the caller may see, frozen with the rest of the scope.
        scope.put(
                "cost_in",
                names.keySet().stream()
                        .filter(b -> principal.may(PROFIT_READ, b))
                        .map(UUID::toString)
                        .sorted()
                        .toList());
        scope.put("cost_everywhere", AnalyticsSupport.profitVisible(principal, filter));
        scope.put("admin", principal.scopeOf(PROFIT_READ).map(s -> s.all()).orElse(false));
        List<UUID> stockScope = principal.branchFilter(STOCK_READ, null);
        scope.put(
                "stock_scope",
                stockScope == null
                        ? null
                        : stockScope.stream().map(UUID::toString).toList());
        // The names of every shop "sells better at" may name: the job has no principal to look them up with.
        Map<String, Object> every = new LinkedHashMap<>();
        shops.visible(STOCK_READ, null).forEach((id, name) -> every.put(id.toString(), name));
        scope.put("stock_shops", every);
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Two files of equal parameters made under different cost access are different files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cost_in", run.scope().get("cost_in"));
        out.put("admin", run.scope().get("admin"));
        return out;
    }

    /** The shops still read, and the cost of each shop the file shows it for: else the file is theirs no longer. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        if (!ReportShops.stillCovers(STOCK_READ, ReportShops.branches(run))
                || !ReportShops.stillCovers(STOCK_READ, stockScope(run))) {
            return false;
        }
        if (!costIn(run).stream().allMatch(b -> principal.may(PROFIT_READ, b))) {
            return false;
        }
        return !Boolean.TRUE.equals(run.scope().get("admin"))
                || principal.scopeOf(PROFIT_READ).map(s -> s.all()).orElse(false);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> names = ReportShops.shops(run);
        Map<UUID, String> elsewhere = stockShops(run);
        Set<UUID> costIn = costIn(run);
        boolean anyCost = !costIn.isEmpty();
        Window w = new Window(
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM))),
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO))));
        int lead = ((Number) run.params().get(LEAD)).intValue();
        int cover = ((Number) run.params().get(COVER)).intValue();
        StockHealthService.Sight sight = new StockHealthService.Sight(
                ReportShops.branches(run),
                costIn::contains,
                Boolean.TRUE.equals(run.scope().get("cost_everywhere")),
                Boolean.TRUE.equals(run.scope().get("admin")),
                stockScope(run));
        // As of the export's business day, frozen at the request: the job reads no clock.
        Report report = service.reportOf(sight, w, run.asOf(), rows, lead, cover);

        ReportOutput.Table low = out.table(
                "running_low",
                "Running low",
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("code", "Code", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("in_stock", "In stock", Kind.QUANTITY),
                        new Column("sold_30", "Sold in 30 days", Kind.QUANTITY),
                        new Column("days_of_cover", "Days of cover", Kind.QUANTITY),
                        new Column("minimum", "Minimum", Kind.QUANTITY),
                        new Column("why", "Why low", Kind.TEXT),
                        new Column("buy", "Suggested to buy", Kind.QUANTITY)));
        for (CoverRow r : report.reorder().items()) {
            out.checkpoint();
            low.row(
                    shop(names, r.branchId()),
                    r.code(),
                    r.description(),
                    r.unit(),
                    number(r.qtyOnHand()),
                    number(r.soldLast30()),
                    number(r.daysOfCover()),
                    number(r.minQty()),
                    r.lowWords(),
                    number(r.suggestedQty()));
        }
        runningLowByShop(run, out, report.reorder().items());

        ReportOutput.Table lowest = out.table(
                "lowest_cover",
                "Lowest cover",
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("code", "Code", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("in_stock", "In stock", Kind.QUANTITY),
                        new Column("sold_30", "Sold in 30 days", Kind.QUANTITY),
                        new Column("a_day", "Sold a day", Kind.QUANTITY),
                        new Column("days_of_cover", "Days of cover", Kind.QUANTITY)));
        for (CoverRow r : report.cover().items()) {
            out.checkpoint();
            lowest.row(
                    shop(names, r.branchId()),
                    r.code(),
                    r.description(),
                    r.unit(),
                    number(r.qtyOnHand()),
                    number(r.soldLast30()),
                    number(r.avgDaily()),
                    number(r.daysOfCover()));
        }

        List<Column> deadColumns = new ArrayList<>(List.of(
                new Column("shop", "Shop", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("item", "Item", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("in_stock", "In stock", Kind.QUANTITY)));
        if (anyCost) {
            deadColumns.add(new Column("at_price", "Worth at selling price", Kind.MONEY));
            deadColumns.add(new Column("at_cost", "Worth at cost", Kind.MONEY));
        }
        ReportOutput.Table dead = out.table(
                "not_selling", "Not selling (no sale in " + report.deadStock().days() + " days)", deadColumns);
        long deadPrice = 0;
        long deadCost = 0;
        for (DeadItem d : report.deadStock().items()) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>(Arrays.asList(
                    shop(names, d.branchId()), nz(d.code()), nz(d.description()), nz(d.unit()), number(d.qtyOnHand())));
            if (anyCost) {
                cells.add(d.valueAtPriceMinor());
                cells.add(d.valueAtCostMinor());
                deadPrice += d.valueAtPriceMinor() == null ? 0 : d.valueAtPriceMinor();
                deadCost += d.valueAtCostMinor() == null ? 0 : d.valueAtCostMinor();
            }
            dead.row(cells.toArray());
        }
        if (anyCost) {
            // A list cut at the limit totals every row from the report's own shop totals, never only the rows kept.
            if (report.deadStock().itemsTotal() > report.deadStock().items().size()) {
                deadPrice = 0;
                deadCost = 0;
                for (StockHealthApi.DeadBranch branch : report.deadStock().branches()) {
                    deadPrice += branch.valueAtPriceMinor() == null ? 0 : branch.valueAtPriceMinor();
                    deadCost += branch.valueAtCostMinor() == null ? 0 : branch.valueAtCostMinor();
                }
            }
            dead.total("Total", null, null, null, null, deadPrice, deadCost);
        }

        List<Column> slowColumns = new ArrayList<>(List.of(
                new Column("shop", "Shop", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("item", "Item", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("in_stock", "In stock", Kind.QUANTITY),
                new Column("sold_90", "Sold", Kind.QUANTITY),
                new Column("days_counted", "Over days", Kind.COUNT),
                new Column("last_sold", "Last sold", Kind.DATE),
                new Column("months", "Months of stock", Kind.QUANTITY)));
        if (anyCost) {
            slowColumns.add(new Column("at_cost", "Money tied up at cost", Kind.MONEY));
        }
        slowColumns.add(new Column("better_at", "Sells better at", Kind.TEXT));
        slowColumns.add(new Column("move", "Move there", Kind.QUANTITY));
        ReportOutput.Table slow = out.table("slow_movers", "Slow movers", slowColumns);
        for (SlowItem s : report.slowMovers().items()) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>(Arrays.asList(
                    shop(names, s.branchId()), nz(s.code()), nz(s.description()), nz(s.unit()), number(s.qtyOnHand())));
            cells.add(number(s.soldLast90()));
            cells.add((long) s.daysCounted());
            cells.add(s.lastSoldOn());
            cells.add(number(s.monthsOfStock()));
            if (anyCost) {
                cells.add(s.valueAtCostMinor());
            }
            // "Sells better at" may name a shop outside the file's own: the caller may read stock there (stock_scope).
            cells.add(s.betterAt() == null ? null : shop(elsewhere, s.betterAt().branchId()));
            cells.add(s.betterAt() == null ? null : number(s.betterAt().suggestedQty()));
            slow.row(cells.toArray());
        }

        List<Column> shrinkColumns = new ArrayList<>(List.of(
                new Column("shop", "Shop", Kind.TEXT),
                new Column("used", "Used, reports", Kind.COUNT),
                new Column("damaged", "Damaged, reports", Kind.COUNT),
                new Column("short", "Counts found short, lines", Kind.COUNT),
                new Column("over", "Counts found extra, lines", Kind.COUNT)));
        if (anyCost) {
            shrinkColumns.add(new Column("net_cost", "Cost", Kind.MONEY));
        }
        ReportOutput.Table shrink = out.table("shrinkage", "Shrinkage by shop", shrinkColumns);
        for (Shrinkage s : report.shrinkage()) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>(List.of(
                    shop(names, s.branchId()),
                    (long) s.usedReports(),
                    (long) s.damagedReports(),
                    (long) s.shortLines(),
                    (long) s.overLines()));
            if (anyCost) {
                cells.add(s.netCostMinor());
            }
            shrink.row(cells.toArray());
        }

        ScreenExports.cutNote(
                out,
                "Running low",
                report.reorder().items().size(),
                report.reorder().total());
        ScreenExports.cutNote(
                out,
                "Lowest cover",
                report.cover().items().size(),
                report.cover().total());
        ScreenExports.cutNote(
                out,
                "Not selling",
                report.deadStock().items().size(),
                report.deadStock().itemsTotal());
        ScreenExports.cutNote(
                out,
                "Slow movers",
                report.slowMovers().items().size(),
                report.slowMovers().total());
        out.note("Days of cover above 365 are shown as 365.0; months of stock above 120 as 120.0.");
        out.note("Slow movers: sold over the last 90 days, or over fewer days for an item newer to the shop.");
        out.note("The damaged and used share of the screen is not in this file yet.");
        if (anyCost && costIn.size() < names.size()) {
            out.note("Some figures are blank for the shops whose profit you may not see.");
        }
    }

    /** ADR-196 decision 4: the stock of the items running low, each shop in its own column and a Total last. */
    private static void runningLowByShop(Prepared run, ReportOutput out, List<CoverRow> rows) {
        Set<UUID> withFigures = new HashSet<>();
        rows.forEach(r -> withFigures.add(r.branchId()));
        List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
        if (columns.size() < 2) {
            return;
        }
        ShopColumns byShop = new ShopColumns(
                columns,
                List.of(
                        new Column("code", "Code", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT)),
                "In stock",
                Kind.QUANTITY,
                ShopColumns.HELD_ROWS);
        for (CoverRow r : rows) {
            out.checkpoint();
            BigDecimal qty = number(r.qtyOnHand());
            byShop.add(
                    String.valueOf(r.productId()) + "|" + r.unit(),
                    List.of(nz(r.code()), nz(r.description()), nz(r.unit())),
                    r.branchId(),
                    qty == null ? BigDecimal.ZERO : qty);
        }
        byShop.write(out, "running_low_by_shop", "Running low, in stock by shop", "Total");
    }

    private static String shop(Map<UUID, String> names, UUID id) {
        return names.getOrDefault(id, "Closed shop");
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    /** A quantity or a figure of the report, which the screen reads as text, as a number for the sheet. */
    static BigDecimal number(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return new BigDecimal(text.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    static Set<UUID> costIn(Prepared run) {
        Set<UUID> out = new HashSet<>();
        Object c = run.scope().get("cost_in");
        if (c != null) {
            ((List<Object>) c).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    static Map<UUID, String> stockShops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get("stock_shops");
        if (s != null) {
            ((Map<String, Object>) s).forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    static List<UUID> stockScope(Prepared run) {
        Object s = run.scope().get("stock_scope");
        return s == null
                ? null
                : ((List<Object>) s)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }
}
