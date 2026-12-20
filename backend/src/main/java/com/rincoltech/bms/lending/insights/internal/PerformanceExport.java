package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.insights.LendingPerformance;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Card;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Cards;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.ExpenseKind;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Period;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Periods;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Statement;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.ToLongFunction;
import org.springframework.stereotype.Component;

/**
 * Export on How my lending is doing (issue #1317, slice 3e of #1243, ADR-196): the loan book today, each shop's card and all
 * of them together, with the money figures again with each shop in its own column; then, at the level on screen, each period
 * of the days on screen with its income, and the statement of those days with the expenses by kind and the arrears today.
 * The branches the caller may read the lending reports in are frozen at the request and checked again at download; the job
 * reads through {@link PerformanceService}'s principal-free methods with that scope alone.
 */
@Component
class PerformanceExport implements ScreenExport {

    static final String KEY = "lending.export.performance";
    static final String BASIS = "basis";
    static final List<String> BASES = List.of("net", "gross");

    private final PerformanceService service;
    private final Branches branches;

    PerformanceExport(PerformanceService service, Branches branches) {
        this.service = service;
        this.branches = branches;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "How my lending is doing";
    }

    @Override
    public String screenPath() {
        return "/staff/lending/performance";
    }

    @Override
    public String module() {
        return "lending";
    }

    @Override
    public String permission() {
        return LendingPerformance.PERMISSION;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                PerformanceService.GRAINS,
                true,
                List.of(new Param(BASIS, "enum", false, "Net or gross income, as Show income on screen.", BASES)));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        String level = ScreenExports.level(params, PerformanceService.GRAINS);
        String basis = ReportParams.choice(params, BASIS, BASES, "net");
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(LendingPerformance.PERMISSION, asked.isEmpty() ? null : asked);
        LocalDate from = ReportParams.date(params, ScreenExports.FROM, null);
        LocalDate to = ReportParams.date(params, ScreenExports.TO, null);
        if (from != null && to != null && from.isAfter(to)) {
            throw ReportParams.invalid(ScreenExports.FROM, "from is after to.");
        }
        LocalDate today = service.today();
        if (level != null) {
            // The screen's own limit: a level of more than 400 periods is refused, here at the request.
            checkLength(level, from, to, today);
        }
        Map<String, Object> shops = new LinkedHashMap<>();
        List<String> closed = new ArrayList<>();
        for (Branches.Branch b : branches.all()) {
            if ((asked.isEmpty() || asked.contains(b.id())) && (filter == null || filter.contains(b.id()))) {
                shops.put(b.id().toString(), b.name());
                if (!b.active()) {
                    closed.add(b.id().toString());
                }
            }
        }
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
        if (to != null) {
            normal.put(ScreenExports.TO, to.toString());
        }
        normal.put(BASIS, basis);
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(names, asked.isEmpty()),
                from == null && to == null ? "Everything so far" : ScreenExports.periodWords(from, to, today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        scope.put("shops", shops);
        scope.put("closed", closed);
        return new Prepared(normal, scope, today);
    }

    /** Refuses a level with more periods than the screen allows, as {@code GET /periods} does. */
    private static void checkLength(String level, LocalDate from, LocalDate to, LocalDate today) {
        if (from == null) {
            // Everything so far starts with the first year recorded: by year or month as on screen, never by day or
            // week.
            if (level.equals("day") || level.equals("week")) {
                throw ApiException.rule("range_too_long", "Choose a shorter range or a longer period.");
            }
            return;
        }
        LocalDate end = to == null || to.isAfter(today) ? today : to;
        long count = 0;
        for (LocalDate b = PerformanceService.truncate(from, level);
                !b.isAfter(end) && count <= PerformanceService.MAX_ROWS;
                b = PerformanceService.next(b, level)) {
            count++;
        }
        if (count > PerformanceService.MAX_ROWS) {
            throw ApiException.rule("range_too_long", "Choose a shorter range or a longer period.");
        }
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Narrowed shops, or the lending reports taken away: the file is theirs no longer. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> frozen = branches(run);
        List<UUID> now = principal.branchFilter(LendingPerformance.PERMISSION, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("branches", run.scope().get("branches"));
        return out;
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = branches(run);
        Map<UUID, String> shops = shops(run);
        Map<String, Object> p = run.params();
        LocalDate from = date(p.get(ScreenExports.FROM));
        LocalDate to = date(p.get(ScreenExports.TO));
        String level = (String) p.get(ScreenExports.LEVEL);
        boolean gross = "gross".equals(p.get(BASIS));

        writeBook(out, service.cardsOf(filter), shops, closed(run));
        if (level != null) {
            writeLevel(out, level, from, to, filter, shops, closed(run), gross, run.asOf());
        }
        writeStatement(out, service.statementOf(from, to, filter), run.asOf());
        out.note(
                "Amounts are what the screen shows: collected income, less write-offs and the lending's expenses for net.");
    }

    private void writeBook(ReportOutput out, Cards cards, Map<UUID, String> shops, Set<UUID> closed) {
        out.checkpoint();
        ReportOutput.Table book = out.table(
                "book",
                "Loan book today",
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("principal_outstanding_minor", "Principal out on loan", Kind.MONEY),
                        new Column("to_collect_minor", "Still to collect", Kind.MONEY),
                        new Column("interest_expected_minor", "Interest expected", Kind.MONEY),
                        new Column("par30_minor", "PAR30", Kind.MONEY),
                        new Column("par30_bp", "PAR30 share", Kind.BASIS_POINTS),
                        new Column("active_loans", "Active loans", Kind.COUNT),
                        new Column("active_borrowers", "Active borrowers", Kind.COUNT),
                        new Column("collected_this_month_minor", "Collected this month", Kind.MONEY),
                        new Column("arrears_minor", "Arrears", Kind.MONEY),
                        new Column("arrears_loans", "Loans in arrears", Kind.COUNT)));
        for (Card c : cards.branches()) {
            book.row(cardCells(shops.getOrDefault(c.branchId(), c.name()), c));
        }
        // A member with loans in two shops is one borrower of the business: the together card, not a sum.
        if (cards.branches().isEmpty()) {
            // One shop in the file (issue #1326), or one open shop beside closed ones with no loans: its own card,
            // named;
            // otherwise the together card under the screen's own words (review of #1328).
            book.row(cardCells(oneShop(shops, closed), cards.together()));
        } else {
            book.total(cardCells("All shops together", cards.together()));
        }

        // ADR-196 decision 4: more than one shop, each its own column, the Total last.
        if (cards.branches().size() > 1) {
            List<ShopColumns.Shop> columns = cards.branches().stream()
                    .map(c -> new ShopColumns.Shop(c.branchId(), shops.getOrDefault(c.branchId(), c.name())))
                    .toList();
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("figure", "Figure", Kind.TEXT)),
                    "Amount",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            Map<String, ToLongFunction<Card>> figures = new LinkedHashMap<>();
            figures.put("Principal out on loan", Card::principalOutstandingMinor);
            figures.put("Still to collect", Card::toCollectMinor);
            figures.put("Interest expected", Card::interestExpectedMinor);
            figures.put("PAR30", Card::par30Minor);
            figures.put("Collected this month", Card::collectedThisMonthMinor);
            figures.put("Arrears", Card::arrearsMinor);
            figures.forEach((word, figure) -> {
                for (Card c : cards.branches()) {
                    byShop.add(word, List.of(word), c.branchId(), figure.applyAsLong(c));
                }
            });
            byShop.writeWithoutTotalRow(out, "book_by_shop", "Loan book by shop");
            out.note("Loan book by shop has no Total row: its rows are different figures.");
        }
    }

    /** The name of the together card when there are no shop cards: the one shop, else the one open shop. */
    static String oneShop(Map<UUID, String> shops, Set<UUID> closed) {
        if (shops.size() == 1) {
            return shops.values().iterator().next();
        }
        List<String> open = shops.entrySet().stream()
                .filter(e -> !closed.contains(e.getKey()))
                .map(Map.Entry::getValue)
                .toList();
        return open.size() == 1 ? open.getFirst() : "All shops together";
    }

    /** True when a period of a shop holds no money and no loan at all. */
    static boolean nothing(Period r) {
        return r.interestMinor() == 0
                && r.feesMinor() == 0
                && r.penaltiesMinor() == 0
                && r.grossMinor() == 0
                && r.recoveredMinor() == 0
                && r.writtenOffMinor() == 0
                && r.expensesMinor() == 0
                && r.netMinor() == 0
                && r.collectedMinor() == 0
                && r.disbursedMinor() == 0
                && r.disbursedLoans() == 0;
    }

    private static Object[] cardCells(String shop, Card c) {
        return new Object[] {
            shop,
            c.principalOutstandingMinor(),
            c.toCollectMinor(),
            c.interestExpectedMinor(),
            c.par30Minor(),
            c.par30Bp(),
            c.activeLoans(),
            c.activeBorrowers(),
            c.collectedThisMonthMinor(),
            c.arrearsMinor(),
            c.arrearsLoans()
        };
    }

    private void writeLevel(
            ReportOutput out,
            String level,
            LocalDate from,
            LocalDate to,
            List<UUID> filter,
            Map<UUID, String> shops,
            Set<UUID> closed,
            boolean gross,
            LocalDate today) {
        out.checkpoint();
        Periods periods = service.periodsOf(level, from, to, filter);
        String word = word(level);
        ReportOutput.Table table = out.table(
                "periods",
                "Made by " + word.toLowerCase(Locale.ENGLISH),
                List.of(
                        new Column("period", word, Kind.TEXT),
                        new Column("interest_minor", "Interest", Kind.MONEY),
                        new Column("fees_minor", "Fees", Kind.MONEY),
                        new Column("penalties_minor", "Penalties", Kind.MONEY),
                        new Column("gross_minor", "Gross income", Kind.MONEY),
                        new Column("recovered_minor", "Recovered", Kind.MONEY),
                        new Column("written_off_minor", "Written off", Kind.MONEY),
                        new Column("expenses_minor", "Expenses", Kind.MONEY),
                        new Column("net_minor", "Net income", Kind.MONEY),
                        new Column("collected_minor", "Collected", Kind.MONEY),
                        new Column("disbursed_minor", "Lent out", Kind.MONEY),
                        new Column("disbursed_loans", "Loans lent", Kind.COUNT)));
        for (Period r : periods.rows()) {
            out.checkpoint();
            table.row(periodCells(ScreenExports.periodWords(r.start(), r.end(), today), r));
        }
        table.total(periodCells("Total", periods.total()));

        // ADR-196 decision 4: more than one shop, each its own column, the Total last: the income shown on screen.
        if (shops.size() > 1) {
            // A closed shop with nothing in the days gets no column of zeros (issue #1326).
            Map<UUID, List<Period>> each = new LinkedHashMap<>();
            for (UUID shop : shops.keySet()) {
                out.checkpoint();
                List<Period> rows =
                        service.periodsOf(level, from, to, List.of(shop)).rows();
                // Empty means nothing at all in the days, not only a zero net (review of #1328): a closed shop whose
                // income and expenses cancel out keeps its column.
                boolean empty = rows.stream().allMatch(PerformanceExport::nothing);
                if (!(closed.contains(shop) && empty)) {
                    each.put(shop, rows);
                }
            }
            if (each.size() > 1) {
                List<ShopColumns.Shop> columns = new ArrayList<>();
                each.keySet().forEach(id -> columns.add(new ShopColumns.Shop(id, shops.get(id))));
                ShopColumns byShop = new ShopColumns(
                        columns,
                        List.of(new Column("period", word, Kind.TEXT)),
                        gross ? "Gross income" : "Net income",
                        Kind.MONEY,
                        ShopColumns.HELD_ROWS);
                each.forEach((shop, rows) -> {
                    for (Period r : rows) {
                        byShop.add(
                                r.start().toString(),
                                List.of(ScreenExports.periodWords(r.start(), r.end(), today)),
                                shop,
                                gross ? r.grossMinor() : r.netMinor());
                    }
                });
                byShop.write(out, "periods_by_shop", (gross ? "Gross" : "Net") + " income by shop", "Total");
            }
        }
    }

    private static Object[] periodCells(String title, Period r) {
        return new Object[] {
            title,
            r.interestMinor(),
            r.feesMinor(),
            r.penaltiesMinor(),
            r.grossMinor(),
            r.recoveredMinor(),
            r.writtenOffMinor(),
            r.expensesMinor(),
            r.netMinor(),
            r.collectedMinor(),
            r.disbursedMinor(),
            r.disbursedLoans()
        };
    }

    private static void writeStatement(ReportOutput out, Statement s, LocalDate today) {
        out.checkpoint();
        ReportOutput.Table table = out.table(
                "statement",
                "Statement",
                List.of(new Column("line", "Line", Kind.TEXT), new Column("amount_minor", "Amount", Kind.MONEY)));
        Period f = s.figures();
        table.row("Days: " + ScreenExports.periodWords(s.from(), s.to(), today), null);
        table.row("Interest", f.interestMinor());
        table.row("Fees", f.feesMinor());
        table.row("Penalties", f.penaltiesMinor());
        table.row("Gross income", f.grossMinor());
        table.row("Recovered", f.recoveredMinor());
        table.row("Written off", f.writtenOffMinor());
        for (ExpenseKind k : s.expenseKinds()) {
            table.row("Expense: " + k.name(), k.amountMinor());
        }
        table.row("Expenses", f.expensesMinor());
        table.row("Arrears today", s.arrearsNowMinor());
        table.total("Net income", f.netMinor());
    }

    private static String word(String level) {
        return "week".equals(level) ? "Week" : ScreenExports.levelWord(level);
    }

    private static LocalDate date(Object v) {
        return v == null ? null : LocalDate.parse(String.valueOf(v));
    }

    @SuppressWarnings("unchecked")
    static List<UUID> branches(Prepared run) {
        Object b = run.scope().get("branches");
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    /** The closed shops of the file, as frozen at the request. */
    @SuppressWarnings("unchecked")
    static Set<UUID> closed(Prepared run) {
        Set<UUID> out = new HashSet<>();
        Object c = run.scope().get("closed");
        if (c != null) {
            ((List<Object>) c).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get("shops");
        if (s != null) {
            ((Map<String, Object>) s).forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        }
        return out;
    }
}
