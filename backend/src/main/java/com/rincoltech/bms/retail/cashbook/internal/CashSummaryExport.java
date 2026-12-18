package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.CashDay;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/**
 * Export on the Cash summary (issue #1243, ADR-196): the days of {@code GET /retail/reports/cash/daily} under the shop and
 * days on screen, read through the same service with the caller's branches and profit access frozen at the request. Three
 * tables: the rows of the level on screen with their cash in, out and expected; with more than one shop, the cash expected
 * with each shop in its own column and a Total column last; then every shop's day with every line of its card. The figures
 * net of savings, the closing cash and the day's profit are columns only when the caller may see them (ADR-022 decision 13),
 * and blank on a shop's day where they may not.
 */
@Component
class CashSummaryExport implements ScreenExport {

    static final String KEY = "retail.export.cash_summary";
    static final List<String> LEVELS = List.of("branch", "year", "month", "day");

    private final CashReportsService reports;
    private final CashbookSupport support;

    CashSummaryExport(CashReportsService reports, CashbookSupport support) {
        this.reports = reports;
        this.support = support;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Cash summary";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/cash-summary";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return CashbookSupport.READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(LEVELS, true, List.of());
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        // ADR-055: the till's figures are for the people the owner chose, as on the screen.
        CashbookSupport.requireTill();
        String level = ScreenExports.level(params, LEVELS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        LocalDate[] range = support.range(
                ReportParams.date(params, ScreenExports.FROM, null), ReportParams.date(params, ScreenExports.TO, null));
        CashReportsService.DailyScope scope = reports.scope(asked);
        LocalDate today = support.today();
        Map<String, Object> normal = new LinkedHashMap<>();
        if (level != null) {
            normal.put(ScreenExports.LEVEL, level);
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, range[0].toString());
        normal.put(ScreenExports.TO, range[1].toString());
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(scope.names().values()), asked.isEmpty()),
                ScreenExports.periodWords(range[0], range[1], today),
                today);
        Map<String, Object> frozen = new LinkedHashMap<>();
        Map<String, Object> shops = new LinkedHashMap<>();
        scope.names().forEach((id, name) -> shops.put(id.toString(), name));
        frozen.put("shops", shops);
        frozen.put(
                "profit_in",
                scope.profitIn().stream().map(UUID::toString).sorted().toList());
        return new Prepared(normal, frozen, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** A file made for shops, or with profit figures, the downloader may no longer see is theirs no longer. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        if (!principal.hasPermission(CashbookSupport.TILL)) {
            return false;
        }
        return shops(run).keySet().stream().allMatch(b -> principal.may(CashbookSupport.READ, b))
                && profitIn(run).stream().allMatch(CashbookSupport::mayProfit);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> shops = shops(run);
        Set<UUID> profitIn = profitIn(run);
        LocalDate from = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM)));
        LocalDate to = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO)));
        List<CashDay> days =
                reports.dailyOf(List.copyOf(shops.keySet()), profitIn, from, to).items();
        String level = (String) run.params().get(ScreenExports.LEVEL);
        if (level != null) {
            writeLevel(out, level, days, shops);
        }
        writeDays(out, days, shops, !profitIn.isEmpty());
        if (profitIn.size() < shops.size() && !profitIn.isEmpty()) {
            out.note(
                    "The figures net of savings and the day's profit are blank for the shops whose profit you may not see.");
        }
    }

    private static void writeLevel(ReportOutput out, String level, List<CashDay> days, Map<UUID, String> shops) {
        String word = ScreenExports.levelWord(level);
        Function<CashDay, String> keyOf = d -> switch (level) {
            case "branch" -> d.branchId().toString();
            case "year" -> String.valueOf(d.businessDate().getYear());
            case "month" -> d.businessDate().toString().substring(0, 7);
            default -> d.businessDate().toString();
        };
        Function<String, String> titleOf = key -> level.equals("branch")
                ? shops.getOrDefault(UUID.fromString(key), "")
                : ScreenExports.periodKey(level, key);
        Map<String, long[]> sums = new LinkedHashMap<>();
        Map<String, Set<LocalDate>> dates = new LinkedHashMap<>();
        for (CashDay d : days) {
            String key = keyOf.apply(d);
            long[] s = sums.computeIfAbsent(key, k -> new long[4]);
            s[0] += d.cashTakingsMinor();
            s[1] += d.expensesMinor();
            s[2] += d.bankedMinor();
            s[3] += d.cashExpectedMinor();
            dates.computeIfAbsent(key, k -> new HashSet<>()).add(d.businessDate());
        }
        ReportOutput.Table table = out.table(
                "groups",
                "Cash by " + word.toLowerCase(java.util.Locale.ENGLISH),
                List.of(
                        new Column("group", word, Kind.TEXT),
                        new Column("days", "Days", Kind.COUNT),
                        new Column("cash_takings_minor", "Cash takings", Kind.MONEY),
                        new Column("expenses_minor", "Expenses", Kind.MONEY),
                        new Column("banked_minor", "Banked", Kind.MONEY),
                        new Column("cash_expected_minor", "Cash expected", Kind.MONEY)));
        long[] all = new long[4];
        Set<LocalDate> allDays = new HashSet<>();
        for (Map.Entry<String, long[]> e : sums.entrySet()) {
            long[] s = e.getValue();
            table.row(titleOf.apply(e.getKey()), (long) dates.get(e.getKey()).size(), s[0], s[1], s[2], s[3]);
            for (int i = 0; i < 4; i++) {
                all[i] += s[i];
            }
            allDays.addAll(dates.get(e.getKey()));
        }
        table.total("Total", (long) allDays.size(), all[0], all[1], all[2], all[3]);

        // ADR-196 decision 4: more than one shop, each its own column, the Total last.
        if (shops.size() > 1 && !level.equals("branch")) {
            List<ShopColumns.Shop> columns = shops.entrySet().stream()
                    .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                    .toList();
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("group", word, Kind.TEXT)),
                    "Cash expected",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            for (CashDay d : days) {
                String key = keyOf.apply(d);
                byShop.add(key, List.of(titleOf.apply(key)), d.branchId(), d.cashExpectedMinor());
            }
            byShop.write(out, "by_shop", "Cash expected by shop", "Total");
        }
    }

    private static void writeDays(ReportOutput out, List<CashDay> days, Map<UUID, String> shops, boolean profit) {
        List<Column> columns = new ArrayList<>(List.of(
                new Column("business_date", "Day", Kind.DATE),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("imported", "From the old app", Kind.TEXT)));
        if (profit) {
            columns.add(new Column("opening_minor", "Opening cash", Kind.MONEY));
        }
        columns.add(new Column("cash_takings_minor", "Cash takings", Kind.MONEY));
        columns.add(new Column("cash_sale_voids_minor", "Cash sales voided or refunded", Kind.MONEY));
        if (profit) {
            columns.add(new Column("cash_purchases_minor", "Stock bought with cash, at buying price", Kind.MONEY));
            columns.add(new Column("savings_minor", "Savings set aside", Kind.MONEY));
        }
        columns.add(new Column("expenses_minor", "Expenses", Kind.MONEY));
        columns.add(new Column("advances_out_minor", "Advances paid out", Kind.MONEY));
        columns.add(new Column("repayments_in_minor", "Advance repayments received", Kind.MONEY));
        columns.add(new Column("withdrawals_in_minor", "Withdrawals from the bank", Kind.MONEY));
        columns.add(new Column("banked_minor", "Banked", Kind.MONEY));
        if (profit) {
            columns.add(new Column("other_movements_minor", "Other changes", Kind.MONEY));
            columns.add(new Column("closing_minor", "Closing cash", Kind.MONEY));
        }
        columns.add(new Column("cash_expected_minor", "Cash expected", Kind.MONEY));
        if (profit) {
            columns.add(new Column("expected_to_bank_minor", "Expected to bank", Kind.MONEY));
            columns.add(new Column("unbanked_running_minor", "Unbanked so far", Kind.MONEY));
            columns.add(new Column("daily_profit_minor", "Profit for the day", Kind.MONEY));
        }
        ReportOutput.Table table = out.table("days", "Days", columns);
        for (CashDay d : days) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>();
            cells.add(d.businessDate());
            cells.add(shops.getOrDefault(d.branchId(), ""));
            cells.add(d.historical() || !d.ledgerBasis() ? "Yes" : "");
            if (profit) {
                cells.add(d.openingMinor());
            }
            cells.add(d.cashTakingsMinor());
            cells.add(d.cashSaleVoidsMinor());
            if (profit) {
                cells.add(d.cashPurchasesMinor());
                cells.add(d.savingsMinor());
            }
            cells.add(d.expensesMinor());
            cells.add(d.advancesOutMinor());
            cells.add(d.repaymentsInMinor());
            cells.add(d.withdrawalsInMinor());
            cells.add(d.bankedMinor());
            if (profit) {
                cells.add(d.otherMovementsMinor());
                // The books' closing, as the screen's day card shows it: the closing plus the ledger's other changes.
                cells.add(
                        d.closingMinor() == null
                                ? null
                                : d.closingMinor() + (d.otherMovementsMinor() == null ? 0 : d.otherMovementsMinor()));
            }
            cells.add(d.cashExpectedMinor());
            if (profit) {
                cells.add(d.expectedToBankMinor());
                cells.add(d.unbankedRunningMinor());
                cells.add(d.dailyProfitMinor());
            }
            table.row(cells.toArray());
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        ((Map<String, Object>) run.scope().get("shops"))
                .forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        return out;
    }

    @SuppressWarnings("unchecked")
    private static Set<UUID> profitIn(Prepared run) {
        Set<UUID> out = new HashSet<>();
        ((List<Object>) run.scope().get("profit_in")).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        return out;
    }
}
