package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.AnswerSchemas;
import com.rincoltech.bms.lending.advisor.internal.ExplainMenu.Pick;
import com.rincoltech.bms.lending.advisor.internal.ExplainMenu.Point;
import com.rincoltech.bms.lending.advisor.internal.ExplainMenu.Reason;
import com.rincoltech.bms.lending.insights.LendingPerformance.ExpenseKind;
import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.LendingPerformance.Officer;
import com.rincoltech.bms.lending.insights.LendingPerformance.PeriodFacts;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.json.JsonMapper;

/**
 * What Explain this may say (issue #1375, ADR-212, FR-AIA-17). Every sentence is written by our code, so the test holds the
 * sentences to the figures: over many made-up periods each phrasing of each point, with every set of its reasons, is read back
 * by {@link #held} against the figures it is about. And an answer can only choose: anything that is not a code offered is
 * refused. Fabricated amounts.
 */
class ExplainMenuTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private static final Map<String, String> REASON_LABELS = Map.of(
            "interest", "interest collected",
            "fees", "fees collected",
            "penalties", "penalties collected",
            "recovered", "money recovered on loans written off earlier",
            "written_off", "loans written off",
            "expenses", "expenses");

    static Officer officer(long id, long collected, long before, long arrears) {
        return new Officer(new UUID(0, id), collected, before, arrears, 12);
    }

    static PeriodFacts facts(
            Figures now,
            Figures before,
            Long end,
            Long beforeEnd,
            long arrearsNow,
            long loans,
            List<Officer> officers) {
        return facts(WHOLE_MONTH, now, before, end, beforeEnd, arrearsNow, loans, officers);
    }

    private static LocalDate[] window(int fromMonth, int from, int toMonth, int to, LocalDate earlier, LocalDate then) {
        return new LocalDate[] {LocalDate.of(2026, fromMonth, from), LocalDate.of(2026, toMonth, to), earlier, then};
    }

    private static final LocalDate[] WHOLE_MONTH =
            window(11, 1, 11, 30, LocalDate.of(2026, 10, 1), LocalDate.of(2026, 10, 31));

    /** The periods the screen sets against each other: a whole month, part of a month, part of a year, and any week. */
    private static final List<LocalDate[]> WINDOWS = List.of(
            WHOLE_MONTH,
            window(12, 1, 12, 18, LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 18)),
            window(1, 1, 12, 18, LocalDate.of(2025, 1, 1), LocalDate.of(2025, 12, 18)),
            window(12, 7, 12, 13, LocalDate.of(2026, 11, 30), LocalDate.of(2026, 12, 6)));

    static PeriodFacts facts(
            LocalDate[] days,
            Figures now,
            Figures before,
            Long end,
            Long beforeEnd,
            long arrearsNow,
            long loans,
            List<Officer> officers) {
        return new PeriodFacts(
                days[0],
                days[1],
                days[2],
                days[3],
                "UGX",
                now,
                before,
                List.of(
                        new ExpenseKind("Salary of Test Person", null, 70_000),
                        new ExpenseKind("Operating expenses", "operating_expenses", 30_000)),
                end,
                beforeEnd,
                arrearsNow,
                loans,
                officers);
    }

    /** Income fell by 350,000, expenses rose by 150,000: net income fell by 500,000 to 400,000. */
    static final PeriodFacts FELL = facts(
            new Figures(1_200_000, 100_000, 0, 0, 0, 900_000, 4_000_000, 3_000_000, 6),
            new Figures(1_500_000, 150_000, 0, 0, 0, 750_000, 3_000_000, 2_000_000, 5),
            800_000L,
            600_000L,
            800_000,
            9,
            List.of(officer(1, 3_000_000, 2_000_000, 500_000), officer(2, 1_000_000, 1_500_000, 300_000)));

    static String all(ExplainMenu menu, List<Pick> picks) {
        return String.join(" ", menu.sentences(picks, id -> "Test Officer " + id.getLeastSignificantBits()));
    }

    // ---- Every sentence is true of its figures
    // -----------------------------------------------------------------------

    private static final String M = "UGX ([\\d,]+)";
    private static final String LABEL =
            "(?:Net income|Income from interest, fees and penalties|Expenses|Loans written off|Money recovered on loans"
                    + " written off earlier|Cash collected|Money lent out)";

    /** What a sentence that matches a shape says: the amounts in it, and the word that tells the way it went. */
    private interface Says {
        boolean so(long n, long b, long[] amounts, String way);
    }

    private static final Map<String, Says> SHAPES = Map.ofEntries(
            Map.entry(
                    LABEL + " (rose|fell) by " + M + " to " + M + "(?: in [\\d,]+ loans?)?",
                    (n, b, a, w) -> a[0] == Math.abs(n - b) && a[1] == n && w.equals(n > b ? "rose" : "fell")),
            Map.entry(
                    LABEL + " (?:was|were) " + M + ", " + M + " (more|less) than in the earlier period",
                    (n, b, a, w) -> a[0] == n && a[1] == Math.abs(n - b) && w.equals(n > b ? "more" : "less")),
            Map.entry(
                    LABEL + " went (up|down) from " + M + " to " + M,
                    (n, b, a, w) -> a[0] == b && a[1] == n && n != b && w.equals(n > b ? "up" : "down")),
            Map.entry(
                    LABEL + " (?:was|were) " + M + ", the same as in the earlier period",
                    (n, b, a, w) -> a[0] == n && n == b),
            Map.entry(
                    "The period made a net loss of " + M + ", the same as in the earlier period",
                    (n, b, a, w) -> -a[0] == n && n == b),
            Map.entry(
                    "The net loss (grew|shrank) by " + M + " to " + M,
                    (n, b, a, w) ->
                            b < 0 && -a[1] == n && a[0] == Math.abs(n - b) && w.equals(n < b ? "grew" : "shrank")),
            Map.entry(
                    "The period made a net loss of " + M + ", " + M
                            + " (more|less) than the loss in the earlier period",
                    (n, b, a, w) ->
                            b < 0 && -a[0] == n && a[1] == Math.abs(n - b) && w.equals(n < b ? "more" : "less")),
            Map.entry(
                    "The period made a net loss of " + M + ", after net income of " + M + " in the earlier period",
                    (n, b, a, w) -> -a[0] == n && a[1] == b),
            Map.entry(
                    "Net income fell by " + M + ", from " + M + " to a loss of " + M,
                    (n, b, a, w) -> a[0] == b - n && a[1] == b && -a[2] == n),
            Map.entry(
                    "Net income rose by " + M + ", from a loss of " + M + " to " + M,
                    (n, b, a, w) -> a[0] == n - b && -a[1] == b && a[2] == n),
            Map.entry(
                    "Net income was " + M + ", after a net loss of " + M + " in the earlier period",
                    (n, b, a, w) -> a[0] == n && -a[1] == b),
            Map.entry(
                    "(?:No loans were written off|Nothing was recovered on loans written off earlier|You lent out nothing),"
                            + " after " + M + " in the earlier period",
                    (n, b, a, w) -> n == 0 && a[0] == b && b > 0),
            Map.entry(
                    "You (?:wrote off|recovered|lent out) " + M
                            + "(?: of loans| on loans written off earlier| in [\\d,]+ loans?), after (?:none|nothing) in the"
                            + " earlier period",
                    (n, b, a, w) -> a[0] == n && n > 0 && b == 0),
            Map.entry(
                    "You lent out " + M + " in [\\d,]+ loans?, " + M + " (more|less) than in the earlier period",
                    (n, b, a, w) -> a[0] == n && a[1] == Math.abs(n - b) && w.equals(n > b ? "more" : "less")),
            Map.entry(
                    "You lent out " + M + " in [\\d,]+ loans?, the same amount as in the earlier period",
                    (n, b, a, w) -> a[0] == n && n == b),
            Map.entry(
                    "Arrears were " + M + " on TO, " + M + " (more|less) than on THEN",
                    (n, b, a, w) -> a[0] == n && a[1] == Math.abs(n - b) && w.equals(n > b ? "more" : "less")),
            Map.entry(
                    "Arrears were " + M + " on THEN and " + M + " on TO, " + M + " (more|less)",
                    (n, b, a, w) ->
                            a[0] == b && a[1] == n && a[2] == Math.abs(n - b) && w.equals(n > b ? "more" : "less")),
            Map.entry("Arrears were " + M + " on TO, the same as on THEN", (n, b, a, w) -> a[0] == n && n == b),
            Map.entry("Arrears were " + M + " on TO, against none on THEN", (n, b, a, w) -> a[0] == n && b == 0),
            Map.entry("There were no arrears on TO, against " + M + " on THEN", (n, b, a, w) -> n == 0 && a[0] == b),
            Map.entry("There were no arrears on TO, and none on THEN", (n, b, a, w) -> n == 0 && b == 0));

    private static long number(String s) {
        return Long.parseLong(s.replace(",", ""));
    }

    /** Whether the sentence has exactly one of the shapes and everything it says is so. */
    private static boolean held(String sentence, long now, long before) {
        int shapes = 0;
        boolean so = true;
        for (Map.Entry<String, Says> shape : SHAPES.entrySet()) {
            Matcher m = Pattern.compile(shape.getKey()).matcher(sentence);
            if (!m.matches()) {
                continue;
            }
            shapes++;
            String way = "";
            List<Long> amounts = new ArrayList<>();
            for (int g = 1; g <= m.groupCount(); g++) {
                if (Character.isDigit(m.group(g).charAt(0))) {
                    amounts.add(number(m.group(g)));
                } else {
                    way = m.group(g);
                }
            }
            so &= shape.getValue()
                    .so(now, before, amounts.stream().mapToLong(Long::longValue).toArray(), way);
        }
        return shapes == 1 && so;
    }

    /** How a part moved a figure, worked out apart from the menu: positive when it pushed it the way it went. */
    private static long pushed(String reason, PeriodFacts f, boolean rose) {
        Figures n = f.now();
        Figures b = f.before();
        long effect = switch (reason) {
            case "interest" -> n.interestMinor() - b.interestMinor();
            case "fees" -> n.feesMinor() - b.feesMinor();
            case "penalties" -> n.penaltiesMinor() - b.penaltiesMinor();
            case "recovered" -> n.recoveredMinor() - b.recoveredMinor();
            case "written_off" -> b.writtenOffMinor() - n.writtenOffMinor();
            default -> b.expensesMinor() - n.expensesMinor();
        };
        return rose ? effect : -effect;
    }

    private static final Pattern PART = Pattern.compile("(.+?) (rose|fell) by UGX ([\\d,]+)(?: and |$)");

    private static void reasonsHeld(String because, PeriodFacts f, String point, boolean rose) {
        Matcher m = Pattern.compile("(mainly|partly) because (.+)").matcher(because);
        assertThat(m.matches()).as(because).isTrue();
        List<String> parts = "income".equals(point)
                ? List.of("interest", "fees", "penalties")
                : List.of("interest", "fees", "penalties", "recovered", "written_off", "expenses");
        long all =
                parts.stream().mapToLong(r -> Math.max(0, pushed(r, f, rose))).sum();
        long largest = parts.stream().mapToLong(r -> pushed(r, f, rose)).max().orElse(0);
        long told = 0;
        int count = 0;
        Matcher p = PART.matcher(m.group(2));
        while (p.find()) {
            String label = p.group(1);
            String code = parts.stream()
                    .filter(r -> REASON_LABELS.get(r).equals(label))
                    .findFirst()
                    .orElseThrow();
            long push = pushed(code, f, rose);
            assertThat(push).as(because).isPositive().isEqualTo(number(p.group(3)));
            assertThat(push * 10)
                    .as("more than a tenth of the largest: " + because)
                    .isGreaterThan(largest);
            // A part of net income that is taken off pushes it up when it falls.
            boolean taken = List.of("written_off", "expenses").contains(code);
            assertThat(p.group(2)).as(because).isEqualTo(taken == rose ? "fell" : "rose");
            told += push;
            count++;
        }
        assertThat(count).as(because).isBetween(1, ExplainMenu.REASONS);
        assertThat(m.group(1)).as(because).isEqualTo(told * 2 > all ? "mainly" : "partly");
    }

    private static long some(Random r, boolean minus) {
        long v = r.nextInt(5) == 0 ? 0 : (1 + r.nextInt(r.nextBoolean() ? 6 : 900)) * 1000L;
        return minus && r.nextInt(12) == 0 ? -v : v;
    }

    private static Figures figures(Random r) {
        return new Figures(
                some(r, true),
                some(r, true),
                some(r, true),
                some(r, true),
                some(r, true),
                some(r, true),
                some(r, true),
                some(r, true),
                r.nextInt(4));
    }

    private static PeriodFacts period(Random r) {
        List<Officer> officers = new ArrayList<>();
        for (int i = 0; i < r.nextInt(5); i++) {
            officers.add(officer(i + 1, some(r, true), some(r, true), some(r, false)));
        }
        Long end = r.nextInt(6) == 0 ? null : some(r, false);
        long now = end != null && r.nextBoolean() ? end : some(r, false);
        return facts(
                WINDOWS.get(r.nextInt(WINDOWS.size())),
                figures(r),
                r.nextInt(9) == 0 ? new Figures(0, 0, 0, 0, 0, 0, 0, 0, 0) : figures(r),
                end,
                r.nextInt(6) == 0 ? null : some(r, false),
                now,
                now == 0 ? 0 : 1 + r.nextInt(9),
                officers);
    }

    /** Now and before of the figure a point is about. */
    private static long[] figure(String point, PeriodFacts f) {
        Figures n = f.now();
        Figures b = f.before();
        return switch (point) {
            case "net_income" -> new long[] {n.netMinor(), b.netMinor()};
            case "income" -> new long[] {n.grossMinor(), b.grossMinor()};
            case "expenses" -> new long[] {n.expensesMinor(), b.expensesMinor()};
            case "written_off" -> new long[] {n.writtenOffMinor(), b.writtenOffMinor()};
            case "recovered" -> new long[] {n.recoveredMinor(), b.recoveredMinor()};
            case "cash_collected" -> new long[] {n.collectedMinor(), b.collectedMinor()};
            case "lent_out" -> new long[] {n.disbursedMinor(), b.disbursedMinor()};
            default -> new long[] {f.arrearsEndMinor(), f.arrearsBeforeEndMinor()};
        };
    }

    @Test
    void frAia17_everyPhrasingOfEveryPointIsTrueOfItsFigures() {
        int told = 0;
        for (int i = 0; i < 20_000; i++) {
            PeriodFacts f = period(new Random(1375L + i));
            ExplainMenu menu = new ExplainMenu(f);
            for (Point p : menu.points().values()) {
                if (p.officer() != null) {
                    continue;
                }
                for (String words : p.phrasings()) {
                    told++;
                    if ("arrears".equals(p.code())
                            && (f.arrearsEndMinor() == null || f.arrearsBeforeEndMinor() == null)) {
                        assertThat(words).isEqualTo(arrearsNow(f));
                        continue;
                    }
                    long[] v = figure(p.code(), f);
                    // A balance is told with its two days, whatever period it is set against.
                    String dated = words.replace(ExplainLendingService.day(f.to()), "TO")
                            .replace(ExplainLendingService.day(f.beforeTo()), "THEN");
                    assertThat(held("arrears".equals(p.code()) ? dated : words, v[0], v[1]))
                            .as("%s: now %s before %s", words, v[0], v[1])
                            .isTrue();
                    if ("lent_out".equals(p.code()) && v[0] > 0) {
                        long k = f.now().disbursedLoans();
                        assertThat(words).contains(" in " + k + (k == 1 ? " loan" : " loans"));
                    }
                }
                if ("arrears".equals(p.code()) && !p.after().isEmpty()) {
                    long k = f.arrearsLoansNow();
                    assertThat(p.after())
                            .isIn(
                                    " " + arrearsNow(f) + ".",
                                    " " + k + (k == 1 ? " loan is" : " loans are") + " in arrears now.");
                }
            }
        }
        assertThat(told).isGreaterThan(100_000);
    }

    private static String arrearsNow(PeriodFacts f) {
        long k = f.arrearsLoansNow();
        return f.arrearsNowMinor() == 0
                ? "No loan is in arrears now"
                : String.format(
                        "UGX %,d is in arrears now, across %d %s", f.arrearsNowMinor(), k, k == 1 ? "loan" : "loans");
    }

    @Test
    void frAia17_everySetOfReasonsIsArithmeticAndSaysMainlyOnlyOfMoreThanHalf() {
        int told = 0;
        for (int i = 0; i < 4_000; i++) {
            PeriodFacts f = period(new Random(9375L + i));
            ExplainMenu menu = new ExplainMenu(f);
            for (String code : List.of("net_income", "income")) {
                Point p = menu.points().get(code);
                if (p == null) {
                    continue;
                }
                long[] v = figure(code, f);
                List<Reason> offered = p.reasons();
                for (int set = 1; set < 1 << offered.size(); set++) {
                    List<String> chosen = new ArrayList<>();
                    for (int bit = 0; bit < offered.size(); bit++) {
                        if ((set >> bit & 1) == 1) {
                            chosen.add(offered.get(bit).code());
                        }
                    }
                    String s = menu.sentences(List.of(new Pick(code, chosen, ExplainMenu.NONE)), id -> "")
                            .getFirst();
                    int cut = Math.max(s.indexOf(", mainly because"), s.indexOf(", partly because"));
                    assertThat(held(s.substring(0, cut), v[0], v[1])).as(s).isTrue();
                    reasonsHeld(s.substring(cut + 2, s.length() - 1), f, code, v[0] > v[1]);
                    told++;
                }
            }
        }
        assertThat(told).isGreaterThan(5_000);
    }

    @Test
    void frAia17_anOfficerIsRankedOnlyAboveEveryOtherShownAndTheSentenceSaysAmongWhom() {
        int ranked = 0;
        for (int i = 0; i < 20_000; i++) {
            PeriodFacts f = period(new Random(5375L + i));
            ExplainMenu menu = new ExplainMenu(f);
            List<Officer> all = f.officers();
            for (String code : List.of("officer_arrears", "officer_fall")) {
                Point p = menu.points().get(code);
                if (p == null) {
                    continue;
                }
                ranked++;
                Officer top = all.stream()
                        .filter(o -> o.officerId().equals(p.officer()))
                        .findFirst()
                        .orElseThrow();
                boolean arrears = code.equals("officer_arrears");
                assertThat(all).filteredOn(o -> o != top).isNotEmpty().allSatisfy(o -> {
                    if (arrears) {
                        assertThat(o.arrearsMinor()).isLessThan(top.arrearsMinor());
                    } else {
                        assertThat(o.collectedBeforeMinor() - o.collectedMinor())
                                .isLessThan(top.collectedBeforeMinor() - top.collectedMinor());
                    }
                });
                for (String words : p.phrasings()) {
                    assertThat(words)
                            .containsIgnoringCase(
                                    "of the " + all.size() + " loan officers with 5 or more active loans");
                    assertThat(words)
                            .contains(
                                    arrears
                                            ? String.format("UGX %,d", top.arrearsMinor())
                                            : String.format(
                                                    "by UGX %,d to UGX %,d",
                                                    top.collectedBeforeMinor() - top.collectedMinor(),
                                                    top.collectedMinor()));
                }
            }
        }
        assertThat(ranked).isGreaterThan(5_000);
        // Two officers level at the top: no rank.
        ExplainMenu level = new ExplainMenu(facts(
                FELL.now(),
                FELL.before(),
                1L,
                1L,
                1,
                1,
                List.of(officer(1, 0, 0, 500_000), officer(2, 0, 0, 500_000), officer(3, 0, 0, 1))));
        assertThat(level.points()).doesNotContainKeys("officer_arrears", "officer_fall");
    }

    /** The words that carried the untrue sentences of the review: none of ours holds one. */
    @Test
    void frAia17_noSentenceSaysImprovedOrWorseOrHoldsADash() {
        Pattern no = Pattern.compile(
                "(?i)\\b(improved|better|worse|worst|best|good|bad|always|never|first time|record|again)\\b|[\\u2012-\\u2015]|UGX -|\\{");
        for (int i = 0; i < 5_000; i++) {
            ExplainMenu menu = new ExplainMenu(period(new Random(i)));
            for (Point p : menu.points().values()) {
                List<String> steps = new ArrayList<>(p.steps());
                steps.add(ExplainMenu.NONE);
                for (String step : steps) {
                    String s = all(menu, List.of(new Pick(p.code(), List.of(), step)));
                    assertThat(no.matcher(s).find()).as(s).isFalse();
                }
            }
        }
    }

    @Test
    void theSentencesReadAsWritten() {
        ExplainMenu menu = new ExplainMenu(FELL);

        assertThat(all(
                        menu,
                        List.of(
                                new Pick("net_income", List.of("interest", "expenses"), "go_through_expenses"),
                                new Pick("arrears", List.of(), "call_borrowers"),
                                new Pick("officer_arrears", List.of(), "plan_calls_with_officer"))))
                .contains("UGX 400,000")
                .contains(", mainly because interest collected fell by UGX 300,000 and expenses rose by UGX 150,000."
                        + " Next, go through this period's expenses and see which ones you can bring down.")
                .contains(" 9 loans are in arrears now. It would also help to call the borrowers who are behind,")
                .contains("Test Officer 1")
                // A third step would read as a list of orders.
                .doesNotContain("which borrowers to call this week");
        // Fees fell by 50,000: more than a tenth of 300,000, so offered, and alone only a part of it.
        assertThat(all(menu, List.of(new Pick("net_income", List.of("fees"), "none"))))
                .endsWith(", partly because fees collected fell by UGX 50,000.");
        assertThat(all(menu, List.of(new Pick("expenses", List.of(), "none"))))
                .contains("The largest kind was Salary of Test Person, UGX 70,000.");
    }

    /** The review's case: 10m on 18 November, 30m on 30 November, 20m on 18 December. They fell inside the period. */
    @Test
    void arrearsOfAPartMonthNameBothDaysAndSayNothingOfThePeriodItself() {
        for (int i = 0; i < 2; i++) {
            Figures now = new Figures(1_000 + i, 0, 0, 0, 0, 0, 0, 0, 0);
            ExplainMenu menu = new ExplainMenu(
                    facts(WINDOWS.get(1), now, FELL.before(), 20_000_000L, 10_000_000L, 20_000_000, 9, List.of()));
            assertThat(menu.points().get("arrears").phrasings())
                    .containsExactly(
                            "Arrears were UGX 20,000,000 on 18 Dec 2026, UGX 10,000,000 more than on 18 Nov 2026",
                            "Arrears were UGX 10,000,000 on 18 Nov 2026 and UGX 20,000,000 on 18 Dec 2026, UGX"
                                    + " 10,000,000 more");
            assertThat(all(menu, menu.fixed()))
                    .doesNotContain("rrears rose")
                    .doesNotContain("period before")
                    .doesNotContain("one before");
        }
    }

    @Test
    void ourOwnChoiceIsAlwaysThereAndIsOneTheAssistantCouldMake() {
        for (int i = 0; i < 5_000; i++) {
            ExplainMenu menu = new ExplainMenu(period(new Random(77L + i)));
            List<Pick> fixed = menu.fixed();
            assertThat(fixed).hasSizeBetween(Math.min(3, menu.points().size()), 5);
            assertThat(menu.read(JSON, JSON.writeValueAsString(Map.of("points", fixed)))
                            .value())
                    .isEqualTo(fixed);
        }
    }

    @Test
    void ourOwnChoiceNamesTheOfficerWhoseCollectionsFellAndTellsIncomeOnlyWhenNetIncomeDoesNot() {
        assertThat(new ExplainMenu(FELL).fixed())
                .containsExactly(
                        new Pick("net_income", List.of("interest", "expenses"), "go_through_expenses"),
                        new Pick("arrears", List.of(), "call_borrowers"),
                        new Pick("officer_fall", List.of(), "ask_what_changed"),
                        new Pick("lent_out", List.of(), "none"),
                        new Pick("cash_collected", List.of(), "none"));
    }

    // ---- An answer can only choose
    // -----------------------------------------------------------------------------------

    private static String answer(String... points) {
        return "{\"points\": [" + String.join(", ", points) + "]}";
    }

    private static String point(String code, String reasons, String step) {
        return "{\"point\": \"" + code + "\", \"reasons\": [" + reasons + "], \"step\": \"" + step + "\"}";
    }

    private static final String NET = point("net_income", "\"interest\"", "go_through_expenses");
    private static final String INCOME = point("income", "", "none");
    private static final String ARREARS = point("arrears", "", "call_borrowers");

    private static String refused(String answer) {
        var v = new ExplainMenu(FELL).read(JSON, answer);
        assertThat(v.value() == null).isEqualTo(v.refusedBy() != null);
        return v.refusedBy();
    }

    @Test
    void anAnswerPassesOnlyWhenEveryPartOfItWasOffered() {
        assertThat(refused(answer(NET, INCOME, ARREARS))).isNull();
        assertThat(refused("```json\n" + answer(NET, INCOME, ARREARS) + "\n```"))
                .isNull();
        assertThat(refused("Net income fell.")).isEqualTo("not_json");
        assertThat(refused(null)).isEqualTo("schema");
        assertThat(refused("{\"sentences\": [\"Net income fell.\"]}")).isEqualTo("schema");
        assertThat(refused("{\"points\": [\"net_income\"]}")).isEqualTo("schema");
        assertThat(refused(answer(NET, INCOME))).isEqualTo("point_count");
        assertThat(refused(answer(INCOME))).isEqualTo("point_count");
        assertThat(refused(answer(NET, NET, INCOME))).isEqualTo("point_twice");
        // Nothing was written off in either period.
        assertThat(refused(answer(NET, INCOME, point("written_off", "", "none"))))
                .isEqualTo("unknown_point");
    }

    @Test
    void aReasonOrStepThatDoesNotFitItsPointIsLeftOut() {
        // Penalties did not move, expenses are no part of income, and calling borrowers is no step of it.
        assertThat(new ExplainMenu(FELL)
                        .read(
                                JSON,
                                answer(
                                        point("net_income", "\"penalties\", \"fees\"", "none"),
                                        point("income", "\"expenses\"", "call_borrowers"),
                                        ARREARS))
                        .value())
                .containsExactly(
                        new Pick("net_income", List.of("fees"), "none"),
                        new Pick("income", List.of(), "none"),
                        new Pick("arrears", List.of(), "call_borrowers"));
    }

    @Test
    void netIncomeAlwaysOpensAndAReasonIsToldOnce() {
        ExplainMenu menu = new ExplainMenu(FELL);
        assertThat(menu.read(JSON, answer(ARREARS, INCOME, NET)).value())
                .extracting(Pick::point)
                .containsExactly("net_income", "arrears", "income");
        List<Pick> without = menu.read(JSON, answer(ARREARS, INCOME)).value();
        assertThat(without.getFirst()).isEqualTo(new Pick("net_income", List.of("interest", "expenses"), "none"));
        String told = all(
                menu,
                List.of(
                        new Pick("net_income", List.of("interest"), "none"),
                        new Pick("income", List.of("interest", "fees"), "none")));
        assertThat(told)
                .containsOnlyOnce("interest collected fell")
                .endsWith(", partly because fees collected fell by UGX 50,000.");
    }

    /** The untrue sentences the review of pull request #1376 got past the check of words: there is nowhere to write one now. */
    @ParameterizedTest
    @ValueSource(
            strings = {
                "Net income fell by UGX 500,000 in the earlier period.",
                "Interest collected and fees collected stayed the same.",
                "Cash collected rose by UGX 1,000,000 across all officers.",
                "Arrears improved by UGX 200,000 to UGX 800,000.",
                "Officer A has 40 active loans, all in arrears.",
                "All principal was repaid.",
                "All loans are in arrears.",
                "All loans were written off.",
                "The officers still hold all the money.",
                "Officer A collected UGX 3,000,000 and still holds it.",
                "Officer A holds UGX 500,000 in arrears across 40 active loans.",
                "Money lent out was UGX 3,000,000, and 12 loans are in arrears.",
                "Interest collected and fees collected totalled UGX 100,000.",
                "Interest collected and penalties collected each fell by UGX 50,000.",
                "Interest collected was lower than fees collected.",
                "Fees collected were the same as expenses.",
                "Net income fell by UGX 500,000, 56 percent of expenses.",
                "Net income fell in the earlier period.",
                "Net income was a loss in the earlier period.",
                "Net income fell because it includes principal coming back.",
                "Net income fell from expenses.",
                "Arrears rose, leaving net income lower.",
                "Net income of UGX 400,000 came from penalties collected.",
                "Cash collected is net income.",
                "Officer B holds the most arrears."
            })
    void frAia17_anUntrueSentenceIsRefusedWhereverItIsPutAndNeverShown(String untrue) {
        assertThat(refused(answer(point(untrue, "", "none"), INCOME, ARREARS))).isEqualTo("unknown_point");
        assertThat(refused(answer(point("net_income", "\"" + untrue + "\"", "none"), INCOME, ARREARS)))
                .isEqualTo("unknown_reason");
        assertThat(refused(answer(point("net_income", "", untrue), INCOME, ARREARS)))
                .isEqualTo("unknown_step");
        // A field we did not ask for is not read.
        ExplainMenu menu = new ExplainMenu(FELL);
        String extra = INCOME.replace("}", ", \"text\": \"" + untrue + "\"}");
        assertThat(all(menu, menu.read(JSON, answer(NET, extra, ARREARS)).value()))
                .doesNotContain(untrue);
        for (Point p : menu.points().values()) {
            for (String step : p.steps()) {
                assertThat(all(menu, List.of(new Pick(p.code(), List.of(), step))))
                        .doesNotContain(untrue);
            }
        }
    }

    @Test
    void theAnswerSchemaIsStrictAndHoldsCodesOnly() {
        AnswerSchemas.check(ExplainMenu.SCHEMA, answer(NET, INCOME, ARREARS));
        assertThat(ExplainMenu.SCHEMA.replaceAll("\"enum\"", ""))
                .as("every string of the answer has a list")
                .hasSize(ExplainMenu.SCHEMA.length() - 3 * "\"enum\"".length());
    }

    @Test
    void whatIsSentHasNoNameAndNoTypedWords() {
        String asked = new ExplainMenu(FELL).asked();
        assertThat(asked)
                .contains(
                        "net_income: Net income fell by UGX 500,000 to UGX 400,000. Reasons: interest (interest collected"
                                + " fell by UGX 300,000), expenses (")
                .contains("Officer A has the most in arrears now")
                .doesNotContain("Test Person")
                .doesNotContain("Salary")
                .doesNotContain("{");
    }

    @Test
    void everyOfficerHasALetterOfTheirOwn() {
        assertThat(ExplainMenu.letters(0)).isEqualTo("A");
        assertThat(ExplainMenu.letters(25)).isEqualTo("Z");
        assertThat(ExplainMenu.letters(26)).isEqualTo("AA");
    }
}
