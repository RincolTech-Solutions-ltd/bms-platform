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
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.DailyProfit;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.ProfitRow;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.SoldWithoutCost;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.time.format.TextStyle;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on Daily profit (issue #1311, slice 3c of #1243, ADR-196): the shop and the days on screen, read by the same figures
 * as {@code GET /retail/profit/daily} from the branch filter frozen at the request. One table by day with the report's own
 * totals last; with more than one shop, the same figures by shop, then each day's profit with every shop in its own column and
 * a Total last; then the items sold with no buying price. Every figure is profit, so the screen and its Export need {@code
 * retail.profit.read} in every shop they cover, at the request and again at download.
 */
@Component
class DailyProfitExport implements ScreenExport {

    static final String KEY = "retail.export.daily_profit";

    private final ReportsService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    DailyProfitExport(ReportsService service, ReportShops shops, CurrentTenant tenant, BusinessClock clock) {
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
        return "Daily profit";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/profit";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PROFIT_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(List.of(), true, List.of());
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PROFIT_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        // The screen's own check: from on or before to, at most 366 days.
        Window w = AnalyticsSupport.window(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(PROFIT_READ, asked), filter);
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
        ReportShops.freeze(scope, filter, names, shops.closedOf(PROFIT_READ, names));
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        return ReportShops.stillCovers(PROFIT_READ, ReportShops.branches(run));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = ReportShops.branches(run);
        LocalDate from = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM)));
        LocalDate to = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO)));
        // As of the export's business day, frozen at the request: the job reads no clock.
        DailyProfit report = service.dailyProfitOf(filter, from, to, run.asOf());
        boolean onPayment = RetailCapabilities.ON_PAYMENT.equals(report.creditSaleRecognition());
        // Debts written off get a column only once there is one, as on screen.
        boolean withBad = report.badDebtMinor() != 0 || report.rows().stream().anyMatch(r -> r.badDebtMinor() != 0);

        Map<LocalDate, Figures> byDay = new TreeMap<>();
        Map<UUID, Figures> byShop = new LinkedHashMap<>();
        for (ProfitRow r : report.rows()) {
            byDay.computeIfAbsent(r.date(), d -> new Figures()).add(r);
            byShop.computeIfAbsent(r.branchId(), b -> new Figures()).add(r);
        }

        ReportOutput.Table days = out.table("by_day", "Profit by day", columns(DAY_LEAD, onPayment, withBad));
        for (Map.Entry<LocalDate, Figures> e : byDay.entrySet()) {
            out.checkpoint();
            days.row(e.getValue().cells(List.of(e.getKey(), weekday(e.getKey())), onPayment, withBad));
        }
        // The report's own totals, never a sum of the rows written; a date column cannot hold the word.
        days.total(totals(Arrays.asList(null, "Total"), report, onPayment, withBad));

        Map<UUID, String> names = ReportShops.shops(run);
        List<ShopColumns.Shop> columns = ReportShops.columns(run, byShop.keySet());
        if (columns.size() > 1) {
            ReportOutput.Table shopTable =
                    out.table("by_shop", "Profit by shop", columns(SHOP_LEAD, onPayment, withBad));
            for (ShopColumns.Shop shop : columns) {
                Figures f = byShop.getOrDefault(shop.id(), new Figures());
                shopTable.row(f.cells(List.of(shop.name()), onPayment, withBad));
            }
            shopTable.total(totals(List.of("Total"), report, onPayment, withBad));

            // ADR-196 decision 4: each day's profit with every shop in its own column and a Total last.
            ShopColumns profitByShop = new ShopColumns(columns, DAY_LEAD, "Profit", Kind.MONEY, ShopColumns.HELD_ROWS);
            for (ProfitRow r : report.rows()) {
                if (!names.containsKey(r.branchId())) {
                    continue;
                }
                profitByShop.add(
                        r.date().toString(), List.of(r.date(), weekday(r.date())), r.branchId(), r.profitMinor());
            }
            profitByShop.write(out, "profit_by_shop", "Profit by day and shop", "Total");
        }

        List<SoldWithoutCost> noCost = report.soldWithoutCost();
        if (!noCost.isEmpty()) {
            ReportOutput.Table table = out.table(
                    "sold_without_cost",
                    "Sold with no buying price",
                    List.of(
                            new Column("item", "Item", Kind.TEXT),
                            new Column("code", "Code", Kind.TEXT),
                            new Column("qty", "Sold", Kind.QUANTITY),
                            new Column("sales_minor", "Sold for", Kind.MONEY)));
            for (SoldWithoutCost i : noCost) {
                table.row(i.description(), i.code(), new BigDecimal(i.qty()), i.salesMinor());
            }
            out.note(
                    noCost.size() >= ReportsRepository.SOLD_WITHOUT_COST_LIMIT
                            ? "At least " + noCost.size() + " items were sold with no buying price; the "
                                    + ReportsRepository.SOLD_WITHOUT_COST_LIMIT
                                    + " sold for the most are listed. Their whole price counts as profit."
                            : "Items sold with no buying price count their whole price as profit. Add the buying price on Items.");
        }

        if (onPayment) {
            out.note(
                    "Credit sales count on the day the buyer pays, with their share of the profit. Received is the money"
                            + " collected, Sold is everything sold, credit included.");
            if (report.onCreditMinor() != null) {
                out.note(String.format(
                        Locale.ENGLISH,
                        "On credit now, not paid yet and not counted as profit: %s %,d.",
                        report.currency(),
                        report.onCreditMinor()));
            }
        }
        if (report.creditRecognitionStartsOn() != null) {
            out.note(
                    onPayment
                            ? "Credit sales entered and dated before "
                                    + ScreenExports.day(report.creditRecognitionStartsOn())
                                    + " count as they did, on the day of the sale."
                            : "From " + ScreenExports.day(report.creditRecognitionStartsOn())
                                    + ", credit sales will count when the buyer pays.");
        }
        out.note(
                "Usage and damage reports count here. A debt written off is a loss on the day it was written off. The stock"
                        + " count difference is what a count found missing (a minus) or extra (a plus), at cost.");
    }

    /** A day as a real date, then its weekday in words, which also holds the word Total. */
    static final List<Column> DAY_LEAD =
            List.of(new Column("day", "Day", Kind.DATE), new Column("weekday", "Day of the week", Kind.TEXT));

    static final List<Column> SHOP_LEAD = List.of(new Column("shop", "Shop", Kind.TEXT));

    static String weekday(LocalDate day) {
        return day.getDayOfWeek().getDisplayName(TextStyle.FULL, Locale.ENGLISH);
    }

    private static List<Column> columns(List<Column> lead, boolean onPayment, boolean withBad) {
        List<Column> out = new ArrayList<>(lead);
        if (onPayment) {
            out.add(new Column("sold_minor", "Sold", Kind.MONEY));
            out.add(new Column("received_minor", "Received", Kind.MONEY));
        }
        out.add(new Column("sales_minor", onPayment ? "Counted for profit" : "Sales", Kind.MONEY));
        out.add(new Column("cost_of_sales_minor", "Cost of goods sold", Kind.MONEY));
        out.add(new Column("usage_cost_minor", "Usage", Kind.MONEY));
        if (withBad) {
            out.add(new Column("bad_debt_minor", "Debts written off", Kind.MONEY));
        }
        out.add(new Column("stocktake_difference_minor", "Stock count difference", Kind.MONEY));
        out.add(new Column("profit_minor", "Profit", Kind.MONEY));
        return out;
    }

    private static Object[] totals(List<Object> lead, DailyProfit r, boolean onPayment, boolean withBad) {
        List<Object> cells = new ArrayList<>(lead);
        if (onPayment) {
            cells.add(r.soldMinor());
            cells.add(r.receivedMinor());
        }
        cells.add(r.salesMinor());
        cells.add(r.costOfSalesMinor());
        cells.add(r.usageCostMinor());
        if (withBad) {
            cells.add(r.badDebtMinor());
        }
        cells.add(r.stocktakeDifferenceMinor());
        cells.add(r.profitMinor());
        return cells.toArray();
    }

    /** One line's figures, added up over the report's rows of a day or a shop. */
    private static final class Figures {
        long sold;
        long received;
        long sales;
        long cost;
        long usage;
        long bad;
        long difference;
        long profit;

        void add(ProfitRow r) {
            sold = Math.addExact(sold, r.soldMinor() == null ? 0 : r.soldMinor());
            received = Math.addExact(received, r.receivedMinor() == null ? 0 : r.receivedMinor());
            sales = Math.addExact(sales, r.salesMinor());
            cost = Math.addExact(cost, r.costOfSalesMinor());
            usage = Math.addExact(usage, r.usageCostMinor());
            bad = Math.addExact(bad, r.badDebtMinor());
            difference = Math.addExact(difference, r.stocktakeDifferenceMinor());
            profit = Math.addExact(profit, r.profitMinor());
        }

        Object[] cells(List<Object> lead, boolean onPayment, boolean withBad) {
            List<Object> cells = new ArrayList<>(lead);
            if (onPayment) {
                cells.add(sold);
                cells.add(received);
            }
            cells.add(sales);
            cells.add(cost);
            cells.add(usage);
            if (withBad) {
                cells.add(bad);
            }
            cells.add(difference);
            cells.add(profit);
            return cells.toArray();
        }
    }
}
