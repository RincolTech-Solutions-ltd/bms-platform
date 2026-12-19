package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.ExpenseCategory;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Figures;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Period;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Report;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillRepository.Group;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on the profit drill of Business evaluation (issue #1243 slice 2, ADR-196): the years, months, weeks or days on
 * screen, with the drill's own figures (ADR-194), then the statement of the whole period. With more than one shop, the gross
 * and the net profit of each period with each shop in its own column and a Total column last. Every figure is profit or cost,
 * so the screen and its Export need {@code retail.profit.read}, and the branches it covers are frozen at the request.
 */
@Component
class ProfitDrillExport implements ScreenExport {

    static final String KEY = "retail.export.profit";
    static final List<String> LEVELS = List.of("year", "month", "week", "day");

    private final ProfitDrillService drill;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    ProfitDrillExport(ProfitDrillService drill, ReportShops shops, CurrentTenant tenant, BusinessClock clock) {
        this.drill = drill;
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
        return "Profit";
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
        return PROFIT_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(LEVELS, true, List.of());
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        String level = ScreenExports.level(params, LEVELS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PROFIT_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        LocalDate from = ReportParams.date(params, ScreenExports.FROM, null);
        LocalDate to = ReportParams.date(params, ScreenExports.TO, today);
        if (from != null && from.isAfter(to)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("from", "invalid", "from must be on or before to.")));
        }
        Map<UUID, String> names = shops.visible(PROFIT_READ, asked);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (level != null) {
            normal.put(ScreenExports.LEVEL, level);
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        if (from != null) {
            normal.put(ScreenExports.FROM, from.toString());
        }
        normal.put(ScreenExports.TO, to.toString());
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                from == null ? "Every year" : ScreenExports.periodWords(from, to, today),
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
        Map<String, Object> p = run.params();
        String level = (String) p.get(ScreenExports.LEVEL);
        Group group = ProfitDrillService.group(level == null ? "day" : level);
        LocalDate from =
                p.get(ScreenExports.FROM) == null ? null : LocalDate.parse(String.valueOf(p.get(ScreenExports.FROM)));
        LocalDate to = LocalDate.parse(String.valueOf(p.get(ScreenExports.TO)));
        LocalDate start = from == null ? ProfitDrillService.EARLIEST : from;
        List<UUID> filter = ReportShops.branches(run);
        Report report = drill.drillOf(filter, group, from, start, to);
        if (level != null) {
            String word = level.equals("week") ? "Week" : ScreenExports.levelWord(level);
            ReportOutput.Table table = out.table("periods", "Profit by " + level, columns(word));
            for (Period period : report.periods()) {
                out.checkpoint();
                table.row(cells(title(level, period.start()), period.figures()));
            }
            table.total(cells("Total", report.statement().figures()));

            // ADR-196 decision 4: more than one shop, each its own column, the Total last.
            Map<UUID, String> shopNames = ReportShops.shops(run);
            // Each shop read on its own first, so a closed shop with figures keeps its column and one without has none.
            Map<UUID, List<Period>> each = new LinkedHashMap<>();
            if (shopNames.size() > 1) {
                for (UUID shop : shopNames.keySet()) {
                    out.checkpoint();
                    each.put(
                            shop,
                            drill.drillOf(List.of(shop), group, from, start, to).periods());
                }
            }
            java.util.Set<UUID> withFigures = new java.util.HashSet<>();
            each.forEach((shop, periods) -> {
                if (!periods.isEmpty()) {
                    withFigures.add(shop);
                }
            });
            List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
            if (columns.size() > 1) {
                ShopColumns gross = new ShopColumns(
                        columns,
                        List.of(new Column("period", word, Kind.TEXT)),
                        "Gross profit",
                        Kind.MONEY,
                        ShopColumns.HELD_ROWS);
                ShopColumns net = new ShopColumns(
                        columns,
                        List.of(new Column("period", word, Kind.TEXT)),
                        "Net profit",
                        Kind.MONEY,
                        ShopColumns.HELD_ROWS);
                // Every period of the whole first, so a period one shop had no figure in still keeps its place.
                for (Period period : report.periods()) {
                    String key = period.start().toString();
                    List<Object> lead = List.of(title(level, period.start()));
                    gross.add(key, lead, columns.getFirst().id(), null);
                    net.add(key, lead, columns.getFirst().id(), null);
                }
                each.forEach((shop, periods) -> {
                    for (Period period : periods) {
                        String key = period.start().toString();
                        List<Object> lead = List.of(title(level, period.start()));
                        gross.add(key, lead, shop, period.figures().grossMinor());
                        net.add(key, lead, shop, period.figures().netMinor());
                    }
                });
                gross.write(out, "gross_by_shop", "Gross profit by shop", "Total");
                net.write(out, "net_by_shop", "Net profit by shop", "Total");
            }
        }
        writeStatement(out, report);
    }

    private static List<Column> columns(String word) {
        return List.of(
                new Column("period", word, Kind.TEXT),
                new Column("sales_minor", "Sales", Kind.MONEY),
                new Column("cost_minor", "Cost of goods", Kind.MONEY),
                new Column("gross_minor", "Gross profit", Kind.MONEY),
                new Column("own_use_minor", "Own use and damage", Kind.MONEY),
                new Column("bad_debts_minor", "Bad debts", Kind.MONEY),
                new Column("expenses_minor", "Expenses", Kind.MONEY),
                new Column("net_minor", "Net profit", Kind.MONEY),
                new Column("gross_margin_bp", "Gross margin", Kind.BASIS_POINTS),
                new Column("net_margin_bp", "Net margin", Kind.BASIS_POINTS));
    }

    private static Object[] cells(String title, Figures f) {
        return new Object[] {
            title,
            f.salesMinor(),
            f.costMinor(),
            f.grossMinor(),
            f.ownUseMinor(),
            f.badDebtsMinor(),
            f.expensesMinor(),
            f.netMinor(),
            f.grossMarginBp(),
            f.netMarginBp()
        };
    }

    private static void writeStatement(ReportOutput out, Report report) {
        Figures f = report.statement().figures();
        ReportOutput.Table table = out.table(
                "statement",
                "Statement",
                List.of(new Column("line", "Line", Kind.TEXT), new Column("amount_minor", "Amount", Kind.MONEY)));
        table.row("Sales", f.salesMinor());
        table.row("Cost of goods", f.costMinor());
        table.row("Gross profit", f.grossMinor());
        table.row("Own use and damage", f.ownUseMinor());
        table.row("Bad debts written off", f.badDebtsMinor());
        List<ExpenseCategory> categories = new ArrayList<>(report.statement().expenseCategories());
        for (ExpenseCategory c : categories) {
            table.row("Expenses: " + c.category(), c.amountMinor());
        }
        if (report.statement().otherExpensesMinor() != 0) {
            table.row("Expenses: other categories", report.statement().otherExpensesMinor());
        }
        table.row("Expenses", f.expensesMinor());
        table.total("Net profit", f.netMinor());
        // Said beside the statement, never taken off it: a credit sale counts on the day it is sold (ADR-194).
        ReportOutput.Table owed = out.table(
                "still_owed",
                "Beside the statement",
                List.of(new Column("line", "Line", Kind.TEXT), new Column("amount_minor", "Amount", Kind.MONEY)));
        owed.row(
                "Still owed on the credit sales of the period",
                report.statement().stillOwedMinor());
    }

    /** A period of the drill in words: 2026, Dec 2026, the week of 1 Dec 2026, 14 Dec 2026. */
    static String title(String level, LocalDate start) {
        return switch (level) {
            case "year" -> String.valueOf(start.getYear());
            case "month" ->
                ScreenExports.periodKey("month", YearMonth.from(start).toString());
            case "week" -> "Week of " + ScreenExports.day(start);
            default -> ScreenExports.day(start);
        };
    }
}
