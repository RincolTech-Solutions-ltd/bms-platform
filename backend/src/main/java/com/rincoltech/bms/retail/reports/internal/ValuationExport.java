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
import com.rincoltech.bms.retail.reports.internal.ReportsApi.BranchTotal;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.CategoryTotal;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.Valuation;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.ValuationRow;
import com.rincoltech.bms.retail.reports.internal.ReportsService.ValuationSight;
import java.math.BigDecimal;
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
 * Export on Stock value (issue #1311, slice 3c of #1243, ADR-196): the shop on screen, read by the same figures as {@code GET
 * /retail/valuation} as of the export's business day. With more than one shop, each shop's totals; then each category; then
 * every item in each shop, cut at {@code bms.exports.list-rows} with a note, its Total the report's own; then, when the caller
 * may see profit in every shop of the file, each category's stock at selling price with every shop in its own column and
 * a Total last. As on screen, the buying price and the value at it only in the shops where the caller may see buying prices
 * (ADR-247), the value at the selling price and the profit only where the caller holds {@code retail.profit.read}
 * (ADR-055), the selling price only to whoever sells, sets prices or sees the profit. That sight is frozen at the request and
 * checked again at download. A closed shop is in the file only with {@code include_closed}, as on screen; else the file is
 * named All open shops and says how many closed shops with stock it does not count (ADR-041 amendment, issue #1582).
 */
@Component
class ValuationExport implements ScreenExport {

    static final String KEY = "retail.export.valuation";
    static final String STOCK_READ = "retail.stock.read";

    /** "yes" while Show closed shops is ticked on screen (ADR-041 amendment, issue #1582). */
    static final String INCLUDE_CLOSED = "include_closed";

    /** The most item rows in the file; the rest are said in a note (review of #1309). */
    static final int ROWS = 5_000;

    private final ReportsService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int rows;

    ValuationExport(
            ReportsService service,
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
        return "Stock value";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/valuation";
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
                false,
                List.of(new Param(INCLUDE_CLOSED, "enum", false, "Closed shops that hold stock too.", List.of("yes"))));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(STOCK_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        // ADR-041 amendment (issue #1582): closed shops only when the screen shows them; the file says which it holds.
        boolean includeClosed = ReportParams.choice(params, INCLUDE_CLOSED, List.of("yes"), null) != null;
        Map<UUID, String> inScope = SalesAnalysisExport.within(shops.visible(STOCK_READ, asked), filter);
        List<UUID> closed = shops.closedOf(STOCK_READ, inScope);
        Map<UUID, String> names = new LinkedHashMap<>();
        inScope.forEach((id, name) -> {
            if (!closed.contains(id)) {
                names.put(id, name);
            } else if (includeClosed) {
                names.put(id, name + " (closed)");
            }
        });
        Map<String, Object> normal = new LinkedHashMap<>();
        if (includeClosed) {
            normal.put(INCLUDE_CLOSED, "yes");
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        ScreenExports.stamp(
                normal, shopWords(names, asked.isEmpty(), !includeClosed && !closed.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, includeClosed ? closed : List.of());
        // ADR-055: what the caller may see, frozen with the rest of the scope; the job has no principal. Cost is frozen
        // for the shops the file covers that the caller may read profit in (review of #1318): an unseen shop must not
        // blank the totals, and narrowing profit read in a shop outside the file must not refuse it (review of #1320).
        // "Every shop" stays a grant over every shop only for a file of every shop.
        // The keys cost_all, cost_in and profit_read are the owner's figures, as in runs made before ADR-247;
        // buying_all and
        // buying_in are where the caller sees the buying price, with profit or without it.
        ValuationSight sight = ValuationSight.of(principal);
        boolean profitEverywhere =
                principal.scopeOf(PROFIT_READ).map(s -> s.all()).orElse(false);
        boolean costAll = profitEverywhere && filter == null;
        List<UUID> profitShops = costAll || (filter != null && filter.isEmpty())
                ? List.of()
                : principal.branchFilter(PROFIT_READ, filter);
        scope.put("cost_all", costAll);
        scope.put(
                "cost_in",
                profitShops == null
                        ? List.of()
                        : profitShops.stream().map(UUID::toString).sorted().toList());
        scope.put("sell_price", sight.sellPrice());
        scope.put("profit_read", sight.profitRead());
        // The buying price alone counts only for a reader of selling prices, as on screen (ADR-247).
        boolean buyingEverywhere = filter == null
                && sight.sellPrice()
                && principal.scopeOf(ReportsService.COST_READ).map(s -> s.all()).orElse(false);
        List<UUID> buyingShops = buyingEverywhere || !sight.sellPrice() || (filter != null && filter.isEmpty())
                ? List.of()
                : principal.branchFilter(ReportsService.COST_READ, filter);
        scope.put("buying_all", costAll || buyingEverywhere);
        Set<UUID> buyingIn = new java.util.TreeSet<>(buyingShops);
        if (profitShops != null) {
            buyingIn.addAll(profitShops);
        }
        scope.put("buying_in", buyingIn.stream().map(UUID::toString).toList());
        return new Prepared(normal, scope, today);
    }

    /** The shops in words: "All open shops" when closed ones were left out, as {@code covers} says it on screen. */
    private static String shopWords(Map<UUID, String> names, boolean everyShop, boolean closedLeftOut) {
        if (closedLeftOut && names.isEmpty()) {
            return "No open shop";
        }
        return everyShop && closedLeftOut
                ? "All open shops"
                : ScreenExports.shopWords(List.copyOf(names.values()), everyShop);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Two files of equal parameters made under different sight are different files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cost_all", run.scope().get("cost_all"));
        out.put("cost_in", run.scope().get("cost_in"));
        out.put("sell_price", run.scope().get("sell_price"));
        out.put("profit_read", run.scope().get("profit_read"));
        out.put("buying_all", run.scope().get("buying_all"));
        out.put("buying_in", run.scope().get("buying_in"));
        return out;
    }

    /** The shops still read, and every figure the file shows still the downloader's to see: else it is theirs no longer. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        if (!ReportShops.stillCovers(STOCK_READ, ReportShops.branches(run))) {
            return false;
        }
        if (costAll(run) && !principal.scopeOf(PROFIT_READ).map(s -> s.all()).orElse(false)) {
            return false;
        }
        if (!costIn(run).stream().allMatch(b -> principal.may(PROFIT_READ, b))) {
            return false;
        }
        if (buyingAll(run) && !buyingEverywhere(principal)) {
            return false;
        }
        if (!buyingIn(run).stream().allMatch(b -> ReportsService.costVisible(principal, b))) {
            return false;
        }
        if (Boolean.TRUE.equals(run.scope().get("sell_price")) && !ReportsService.sellPriceVisible(principal)) {
            return false;
        }
        return !Boolean.TRUE.equals(run.scope().get("profit_read")) || principal.hasPermission(PROFIT_READ);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Set<UUID> frozenProfit = costIn(run);
        boolean profitAll = costAll(run);
        java.util.function.Predicate<UUID> profitIn = b -> profitAll || frozenProfit.contains(b);
        Set<UUID> frozenCost = buyingIn(run);
        boolean costAll = buyingAll(run);
        java.util.function.Predicate<UUID> costIn = b -> costAll || frozenCost.contains(b) || profitIn.test(b);
        boolean sellPrice = Boolean.TRUE.equals(run.scope().get("sell_price"));
        boolean profitRead = Boolean.TRUE.equals(run.scope().get("profit_read"));
        ValuationSight sight = new ValuationSight(
                costIn, profitIn, sellPrice, profitRead || costAll || !frozenCost.isEmpty(), profitRead);
        // The stock now, as the screen reads it, dated the business day frozen at the request (the job reads no clock).
        boolean includeClosed = run.params().get(INCLUDE_CLOSED) != null;
        Valuation report = service.valuationOf(ReportShops.branches(run), null, run.asOf(), sight, includeClosed);
        Map<UUID, String> names = ReportShops.shops(run);
        boolean anyCost = names.keySet().stream().anyMatch(costIn);
        // ADR-247: with the buying price alone the file has no column of the selling value or the profit at all.
        boolean anyProfit = names.keySet().stream().anyMatch(profitIn);
        Set<UUID> withFigures = new HashSet<>();
        report.rows().forEach(r -> withFigures.add(r.branchId()));
        report.branches().forEach(b -> withFigures.add(b.branchId()));
        List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
        boolean manyShops = columns.size() > 1;

        // Without cost in any shop the totals have no figure to show: the items carry the stock.
        if (manyShops && anyCost) {
            ReportOutput.Table table = out.table("by_shop", "Stock value by shop", sums("shop", "Shop", anyProfit));
            Map<UUID, BranchTotal> byBranch = new LinkedHashMap<>();
            report.branches().forEach(b -> byBranch.put(b.branchId(), b));
            for (ShopColumns.Shop shop : columns) {
                BranchTotal b = byBranch.get(shop.id());
                boolean cost = costIn.test(shop.id());
                boolean profit = profitIn.test(shop.id());
                if (b == null) {
                    table.row(sumCells(
                            anyProfit, shop.name(), cost ? 0L : null, profit ? 0L : null, profit ? 0L : null, null));
                } else {
                    // The report leaves out what the reader may not see in the shop.
                    table.row(sumCells(
                            anyProfit,
                            shop.name(),
                            b.valueAtCostMinor(),
                            b.expectedSalesMinor(),
                            b.expectedProfitMinor(),
                            b.expectedProfitBp()));
                }
            }
            table.total(totalCells(report, anyProfit));
        }

        if (anyCost && !report.categories().isEmpty()) {
            ReportOutput.Table table =
                    out.table("by_category", "Stock value by category", sums("category", "Category", anyProfit));
            for (CategoryTotal c : report.categories()) {
                out.checkpoint();
                table.row(sumCells(
                        anyProfit,
                        nonNull(c.category()),
                        c.valueAtCostMinor(),
                        c.expectedSalesMinor(),
                        c.expectedProfitMinor(),
                        c.expectedProfitBp()));
            }
            table.total(totalCells(report, anyProfit));
        }

        List<Column> itemColumns = new ArrayList<>(List.of(
                new Column("item", "Item", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("category", "Category", Kind.TEXT)));
        if (manyShops) {
            itemColumns.add(new Column("shop", "Shop", Kind.TEXT));
        }
        itemColumns.add(new Column("unit", "Unit", Kind.TEXT));
        itemColumns.add(new Column("qty", "In stock", Kind.QUANTITY));
        if (sellPrice) {
            itemColumns.add(new Column("sell_minor", "Selling price", Kind.MONEY));
        }
        if (anyCost) {
            itemColumns.add(new Column("cost_minor", "Buying price", Kind.MONEY));
            itemColumns.add(new Column("value_at_cost_minor", "At buying price", Kind.MONEY));
        }
        if (anyProfit) {
            itemColumns.add(new Column("expected_sales_minor", "At selling price", Kind.MONEY));
            itemColumns.add(new Column("expected_profit_minor", "Expected profit", Kind.MONEY));
            itemColumns.add(new Column("expected_profit_bp", "Profit % (over buying price)", Kind.BASIS_POINTS));
        }
        ReportOutput.Table items = out.table("by_item", "Stock value by item", itemColumns);
        int written = 0;
        boolean outOfRange = false;
        for (ValuationRow r : report.rows()) {
            outOfRange |= r.amountOutOfRange();
            if (written >= rows) {
                continue;
            }
            out.checkpoint();
            List<Object> cells =
                    new ArrayList<>(List.of(nonNull(r.description()), nonNull(r.code()), nonNull(r.category())));
            if (manyShops) {
                cells.add(names.getOrDefault(r.branchId(), ""));
            }
            cells.add(nonNull(r.unit()));
            cells.add(new BigDecimal(r.qty()));
            if (sellPrice) {
                cells.add(r.sellMinor());
            }
            if (anyCost) {
                cells.add(r.costMinor());
                cells.add(r.valueAtCostMinor());
            }
            if (anyProfit) {
                cells.add(r.expectedSalesMinor());
                cells.add(r.expectedProfitMinor());
                cells.add(r.expectedProfitBp());
            }
            items.row(cells.toArray());
            written++;
        }
        if (anyCost) {
            // The report's own totals, never a sum of the rows kept.
            List<Object> total = new ArrayList<>();
            total.add("Total");
            // Blank down to the totals (one, or four with profit): the item, its details and the buying price have
            // none.
            while (total.size() < itemColumns.size() - (anyProfit ? 4 : 1)) {
                total.add(null);
            }
            total.add(report.valueAtCostMinor());
            if (anyProfit) {
                total.add(report.expectedSalesMinor());
                total.add(report.expectedProfitMinor());
                total.add(report.expectedProfitBp());
            }
            items.total(total.toArray());
        }
        ScreenExports.cutNote(out, "Stock value by item", written, report.rows().size());

        // ADR-196 decision 4: each category's stock at selling price, a column per shop and a Total last, only where
        // the caller may see the stock's value in every shop of the file.
        if (manyShops && columns.stream().allMatch(s -> profitIn.test(s.id()))) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("category", "Category", Kind.TEXT)),
                    "At selling price",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            for (CategoryTotal c : report.categories()) {
                byShop.add(
                        String.valueOf(c.categoryId()),
                        List.of(nonNull(c.category())),
                        columns.getFirst().id(),
                        null);
            }
            for (ValuationRow r : report.rows()) {
                if (r.expectedSalesMinor() != null) {
                    byShop.add(
                            String.valueOf(r.categoryId()),
                            List.of(nonNull(r.category())),
                            r.branchId(),
                            r.expectedSalesMinor());
                }
            }
            byShop.write(out, "category_by_shop", "Stock at selling price by category and shop", "Total");
        }

        out.note("The stock as of " + ScreenExports.day(report.asOf())
                + (anyCost && !anyProfit
                        ? ", valued at today's buying price."
                        : ", valued at today's buying price and selling price."));
        if (report.closedBranches() > 0) {
            out.note(
                    report.closedBranches() == 1
                            ? "1 closed shop with stock is not counted."
                            : report.closedBranches() + " closed shops with stock are not counted.");
        }
        if (withFigures.stream().anyMatch(ReportShops.closed(run)::contains)) {
            out.note("Closed shops are counted too, marked (closed).");
        }
        // Two rights, two notes (issue #1666): a shop may show its buying prices and not its profit, never the reverse.
        if (anyCost && !names.keySet().stream().allMatch(costIn)) {
            out.note("The buying price and the stock at buying price are blank for the shops whose buying prices you"
                    + " may not see, and in every total that counts them.");
        }
        if (anyProfit && !names.keySet().stream().allMatch(profitIn)) {
            out.note("The stock at selling price and the profit are blank for the shops whose profit you may not see,"
                    + " and in every total that counts them.");
        }
        if (outOfRange) {
            out.note("An item's stock is too large to value; its row has no value and is left out of the totals.");
        }
    }

    private static List<Column> sums(String key, String label, boolean profit) {
        Column group = new Column(key, label, Kind.TEXT);
        Column cost = new Column("value_at_cost_minor", "At buying price", Kind.MONEY);
        if (!profit) {
            return List.of(group, cost);
        }
        return List.of(
                group,
                cost,
                new Column("expected_sales_minor", "At selling price", Kind.MONEY),
                new Column("expected_profit_minor", "Expected profit", Kind.MONEY),
                new Column("expected_profit_bp", "Profit % (over buying price)", Kind.BASIS_POINTS));
    }

    /** A row of {@link #sums}: the name and the value at cost, then the three figures of profit where the file has them. */
    private static Object[] sumCells(boolean profit, String name, Long cost, Long sales, Long expected, Long bp) {
        return profit ? new Object[] {name, cost, sales, expected, bp} : new Object[] {name, cost};
    }

    /** The report's own totals, never a sum of the rows written; blank unless each shows in every shop, as on screen. */
    private static Object[] totalCells(Valuation report, boolean profit) {
        return sumCells(
                profit,
                "Total",
                report.valueAtCostMinor(),
                report.expectedSalesMinor(),
                report.expectedProfitMinor(),
                report.expectedProfitBp());
    }

    private static String nonNull(String s) {
        return s == null ? "" : s;
    }

    static boolean costAll(Prepared run) {
        return Boolean.TRUE.equals(run.scope().get("cost_all"));
    }

    /** ADR-247: the buying price shown for every shop. A run made before it has no such key: its cost was the owner's. */
    private static boolean buyingAll(Prepared run) {
        Object all = run.scope().get("buying_all");
        return all == null ? costAll(run) : Boolean.TRUE.equals(all);
    }

    private static boolean buyingEverywhere(Principal principal) {
        return principal.scopeOf(PROFIT_READ).map(s -> s.all()).orElse(false)
                || (principal
                                .scopeOf(ReportsService.COST_READ)
                                .map(s -> s.all())
                                .orElse(false)
                        && ReportsService.sellPriceVisible(principal));
    }

    static Set<UUID> costIn(Prepared run) {
        return shopsOf(run, "cost_in");
    }

    private static Set<UUID> buyingIn(Prepared run) {
        return shopsOf(run, run.scope().containsKey("buying_in") ? "buying_in" : "cost_in");
    }

    @SuppressWarnings("unchecked")
    private static Set<UUID> shopsOf(Prepared run, String key) {
        Set<UUID> out = new HashSet<>();
        Object c = run.scope().get(key);
        if (c != null) {
            ((List<Object>) c).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        }
        return out;
    }
}
