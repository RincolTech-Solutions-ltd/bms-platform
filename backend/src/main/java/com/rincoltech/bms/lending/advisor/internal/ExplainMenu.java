package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.core.ai.CheckedCall.Verdict;
import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.lending.insights.LendingPerformance;
import com.rincoltech.bms.lending.insights.LendingPerformance.ExpenseKind;
import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.LendingPerformance.Officer;
import com.rincoltech.bms.lending.insights.LendingPerformance.PeriodFacts;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.ToLongFunction;
import java.util.stream.Collectors;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * What Explain this may say of a period (issue #1375, ADR-212). Our code writes every sentence here, from the figures; the
 * assistant only chooses, by code: which points to tell, in what order, which of a point's reasons to name and which next step
 * to put with it. So an answer can be a less useful choice, never an untrue sentence.
 *
 * <ul>
 *   <li>A <b>point</b> is offered only when its sentence is true of the figures, in every one of its phrasings.
 *   <li>A <b>reason</b> is a part of the figure that moved it the way it went, by our own subtraction, and only when it is more
 *       than a tenth of the largest such part. "Mainly" is written when the reasons named are more than half of all that pushed
 *       that way, "partly" otherwise.
 *   <li>A <b>rank</b> of officers is among the officers shown, and says so: one with fewer than {@link
 *       LendingPerformance#MIN_LOANS} active loans is left out of the facts. Two officers level at the top have no rank.
 *   <li>Net income always opens the text, whatever was chosen, and a reason is told once.
 *   <li>A <b>balance</b>, such as arrears, is told with its day. The period it is set against need not be the one just before.
 *   <li>A <b>step</b> is something to do, from a fixed list, offered only with the points it fits; it claims nothing.
 * </ul>
 */
final class ExplainMenu {

    static final int FEWEST = 3;
    static final int MOST = 5;

    /** More next steps than this read as a list of orders; the first ones chosen are kept. */
    static final int STEPS = 2;

    static final int REASONS = 2;

    static final String NONE = "none";

    /** How the period went as a whole, which every other point is a part of. */
    static final String OPENS = "net_income";

    /** Stands for the officer a point is about, until the sentence is shown or sent. */
    private static final String OFFICER = "{officer}";

    private static final List<String> POINT_CODES = List.of(
            "net_income",
            "income",
            "expenses",
            "written_off",
            "recovered",
            "cash_collected",
            "lent_out",
            "arrears",
            "officer_arrears",
            "officer_fall");

    private static final List<String> REASON_CODES =
            List.of("interest", "fees", "penalties", "recovered", "written_off", "expenses");

    /** Every next step: what to do, never a claim about the business or a person. */
    private static final Map<String, String> STEP_WORDS = steps();

    private static Map<String, String> steps() {
        Map<String, String> s = new LinkedHashMap<>();
        s.put("go_through_expenses", "go through this period's expenses and see which ones you can bring down.");
        s.put("check_interest_due", "check which loans have interest due that has not been paid.");
        s.put("call_borrowers", "call the borrowers who are behind, the largest amounts first.");
        s.put("agree_payment_dates", "agree payment dates with the borrowers who are behind.");
        s.put("go_through_officer_loans", "go through the loans in arrears together with " + OFFICER + ".");
        s.put("plan_calls_with_officer", "agree with " + OFFICER + " which borrowers to call this week.");
        s.put("ask_what_changed", "ask " + OFFICER + " what changed on these loans.");
        s.put("follow_up_written_off", "keep asking for the loans you wrote off; what comes back adds to net income.");
        s.put("check_cash_before_lending", "check the cash you have before you lend more.");
        s.put("check_instalments_due", "look at the instalments due in the coming weeks.");
        return s;
    }

    /** The answer's shape for a provider that takes a schema (ADR-209): every string of it one of our codes. */
    static final String SCHEMA = """
        {"type": "object", "additionalProperties": false, "required": ["points"], "properties": {
          "points": {"type": "array", "items": {"type": "object", "additionalProperties": false,
            "required": ["point", "reasons", "step"], "properties": {
              "point": {"type": "string", "enum": [%s]},
              "reasons": {"type": "array", "items": {"type": "string", "enum": [%s]}},
              "step": {"type": "string", "enum": [%s, "none"]}}}}}}
        """.formatted(quoted(POINT_CODES), quoted(REASON_CODES), quoted(STEP_WORDS.keySet()));

    private static String quoted(Collection<String> codes) {
        return codes.stream().map(c -> "\"" + c + "\"").collect(Collectors.joining(", "));
    }

    /** A part that moved a figure: its code, its words with the amount, and how much it moved it. */
    record Reason(String code, String words, long minor) {}

    /**
     * One thing that may be told.
     *
     * @param phrasings the sentence without its full stop, in words that all say the same
     * @param reasons what moved it, the largest first
     * @param pushed all that moved it that way, the parts too small to offer included
     * @param after a second sentence that always goes with it, or ""
     * @param steps the codes of the next steps that fit it
     * @param officer whom it is about, or null
     */
    record Point(
            String code,
            List<String> phrasings,
            List<Reason> reasons,
            long pushed,
            String after,
            List<String> steps,
            UUID officer) {}

    /** One choice: a point, the reasons to name with it, and its next step or {@value #NONE}. */
    record Pick(String point, List<String> reasons, String step) {}

    private final Map<String, Point> points = new LinkedHashMap<>();
    private final Map<UUID, String> letters = new LinkedHashMap<>();
    private final String currency;
    private final int seed;
    private final boolean netFell;

    ExplainMenu(PeriodFacts f) {
        this.currency = f.currency();
        this.netFell = f.now().netMinor() < f.before().netMinor();
        // Which phrasing is used follows the figures, so the same period always reads the same.
        this.seed = Math.floorMod(
                Long.hashCode(f.now().netMinor() * 31
                        + f.now().collectedMinor() * 7
                        + f.now().grossMinor()
                        + f.from().toEpochDay()),
                1000);
        for (Officer o : f.officers()) {
            letters.put(o.officerId(), "Officer " + letters(letters.size()));
        }
        Figures now = f.now();
        Figures before = f.before();
        netIncome(now, before);
        income(now, before);
        expenses(now, before, f.expenseKinds());
        writtenOff(now, before);
        recovered(now, before);
        cashCollected(now, before);
        lentOut(now, before);
        arrears(f);
        officerArrears(f.officers());
        officerFall(f.officers());
    }

    Map<String, Point> points() {
        return points;
    }

    // ---- The points -------------------------------------------------------------------------------------------------

    private void add(String code, List<String> phrasings, List<Reason> reasons, String after, String... steps) {
        List<Reason> pushing = reasons.stream()
                .filter(r -> r.minor() > 0)
                .sorted(Comparator.comparingLong(Reason::minor).reversed())
                .toList();
        long largest = pushing.isEmpty() ? 0 : pushing.getFirst().minor();
        points.put(
                code,
                new Point(
                        code,
                        phrasings,
                        pushing.stream().filter(r -> r.minor() * 10 > largest).toList(),
                        pushing.stream().mapToLong(Reason::minor).sum(),
                        after,
                        Arrays.stream(steps).filter(s -> !s.isEmpty()).toList(),
                        null));
    }

    private String money(long minor) {
        return Money.display(minor, currency);
    }

    /** What a part of a figure did to it: {@code plus} when more of the part makes the figure larger. */
    private Reason reason(String code, String label, long now, long before, boolean plus, boolean figureRose) {
        long moved = now - before;
        long pushed = (plus == figureRose) ? moved : -moved;
        return new Reason(code, label + (moved > 0 ? " rose by " : " fell by ") + money(Math.abs(moved)), pushed);
    }

    private List<Reason> incomeReasons(Figures now, Figures before, boolean rose) {
        return List.of(
                reason("interest", "interest collected", now.interestMinor(), before.interestMinor(), true, rose),
                reason("fees", "fees collected", now.feesMinor(), before.feesMinor(), true, rose),
                reason("penalties", "penalties collected", now.penaltiesMinor(), before.penaltiesMinor(), true, rose));
    }

    private void netIncome(Figures now, Figures before) {
        long n = now.netMinor();
        long b = before.netMinor();
        List<Reason> reasons = new ArrayList<>();
        if (n != b) {
            boolean rose = n > b;
            reasons.addAll(incomeReasons(now, before, rose));
            reasons.add(reason(
                    "recovered",
                    "money recovered on loans written off earlier",
                    now.recoveredMinor(),
                    before.recoveredMinor(),
                    true,
                    rose));
            reasons.add(reason(
                    "written_off", "loans written off", now.writtenOffMinor(), before.writtenOffMinor(), false, rose));
            reasons.add(reason("expenses", "expenses", now.expensesMinor(), before.expensesMinor(), false, rose));
        }
        add(
                "net_income",
                netWords(n, b),
                reasons,
                "",
                now.expensesMinor() > before.expensesMinor() ? "go_through_expenses" : "",
                now.interestMinor() < before.interestMinor() ? "check_interest_due" : "");
    }

    private List<String> netWords(long n, long b) {
        String by = money(Math.abs(n - b));
        if (n == b) {
            return n < 0
                    ? List.of("The period made a net loss of " + money(-n) + ", the same as in the earlier period")
                    : List.of("Net income was " + money(n) + ", the same as in the earlier period");
        }
        if (n < 0 && b < 0) {
            return List.of(
                    "The net loss " + (n < b ? "grew" : "shrank") + " by " + by + " to " + money(-n),
                    "The period made a net loss of " + money(-n) + ", " + by + (n < b ? " more" : " less")
                            + " than the loss in the earlier period");
        }
        if (n < 0) {
            return b == 0
                    ? List.of("The period made a net loss of " + money(-n) + ", after net income of " + money(0)
                            + " in the earlier period")
                    : List.of(
                            "Net income fell by " + by + ", from " + money(b) + " to a loss of " + money(-n),
                            "The period made a net loss of " + money(-n) + ", after net income of " + money(b)
                                    + " in the earlier period");
        }
        if (b < 0) {
            return List.of(
                    "Net income rose by " + by + ", from a loss of " + money(-b) + " to " + money(n),
                    "Net income was " + money(n) + ", after a net loss of " + money(-b) + " in the earlier period");
        }
        return moved("Net income", "was", n, b);
    }

    /** A figure that is not below zero in either period and is not the same in both. */
    private List<String> moved(String label, String was, long n, long b) {
        String by = money(Math.abs(n - b));
        boolean rose = n > b;
        return List.of(
                label + (rose ? " rose by " : " fell by ") + by + " to " + money(n),
                label + " " + was + " " + money(n) + ", " + by + (rose ? " more" : " less")
                        + " than in the earlier period",
                label + " went " + (rose ? "up" : "down") + " from " + money(b) + " to " + money(n));
    }

    private void income(Figures now, Figures before) {
        long n = now.grossMinor();
        long b = before.grossMinor();
        if (n < 0 || b < 0) {
            return;
        }
        String label = "Income from interest, fees and penalties";
        add(
                "income",
                n == b
                        ? List.of(label + " was " + money(n) + ", the same as in the earlier period")
                        : moved(label, "was", n, b),
                n == b ? List.of() : incomeReasons(now, before, n > b),
                "",
                now.interestMinor() < before.interestMinor() ? "check_interest_due" : "");
    }

    private void expenses(Figures now, Figures before, List<ExpenseKind> kinds) {
        long n = now.expensesMinor();
        long b = before.expensesMinor();
        if (n < 0 || b < 0 || (n == 0 && b == 0)) {
            return;
        }
        List<ExpenseKind> ranked = kinds.stream()
                .filter(k -> k.amountMinor() > 0)
                .sorted(Comparator.comparingLong(ExpenseKind::amountMinor).reversed())
                .toList();
        boolean top =
                ranked.size() > 1 && ranked.get(0).amountMinor() > ranked.get(1).amountMinor();
        add(
                "expenses",
                n == b
                        ? List.of("Expenses were " + money(n) + ", the same as in the earlier period")
                        : moved("Expenses", "were", n, b),
                List.of(),
                top
                        ? " The largest kind was " + KIND + ", "
                                + money(ranked.get(0).amountMinor()) + "."
                        : "",
                n > b ? "go_through_expenses" : "");
        topKind = top ? ranked.get(0) : null;
    }

    /** Stands for the name of the largest kind of expense, which the business typed: shown on the screen, never sent. */
    private static final String KIND = "{kind}";

    private ExpenseKind topKind;

    private void writtenOff(Figures now, Figures before) {
        long n = now.writtenOffMinor();
        long b = before.writtenOffMinor();
        if (n < 0 || b < 0 || (n == 0 && b == 0)) {
            return;
        }
        add(
                "written_off",
                n == 0
                        ? List.of("No loans were written off, after " + money(b) + " in the earlier period")
                        : b == 0
                                ? List.of("You wrote off " + money(n) + " of loans, after none in the earlier period")
                                : n == b
                                        ? List.of("Loans written off were " + money(n)
                                                + ", the same as in the earlier period")
                                        : moved("Loans written off", "were", n, b),
                List.of(),
                "",
                n > 0 ? "follow_up_written_off" : "");
    }

    private void recovered(Figures now, Figures before) {
        long n = now.recoveredMinor();
        long b = before.recoveredMinor();
        if (n < 0 || b < 0 || (n == 0 && b == 0)) {
            return;
        }
        String label = "Money recovered on loans written off earlier";
        add(
                "recovered",
                n == 0
                        ? List.of("Nothing was recovered on loans written off earlier, after " + money(b)
                                + " in the earlier period")
                        : b == 0
                                ? List.of("You recovered " + money(n)
                                        + " on loans written off earlier, after nothing in the earlier period")
                                : n == b
                                        ? List.of(label + " was " + money(n) + ", the same as in the earlier period")
                                        : moved(label, "was", n, b),
                List.of(),
                "");
    }

    private void cashCollected(Figures now, Figures before) {
        long n = now.collectedMinor();
        long b = before.collectedMinor();
        if (n < 0 || b < 0) {
            return;
        }
        add(
                "cash_collected",
                n == b
                        ? List.of("Cash collected was " + money(n) + ", the same as in the earlier period")
                        : moved("Cash collected", "was", n, b),
                List.of(),
                " It counts principal paid back too, so it is not the same as income.",
                "check_instalments_due",
                n < b ? "check_cash_before_lending" : "");
    }

    private void lentOut(Figures now, Figures before) {
        long n = now.disbursedMinor();
        long b = before.disbursedMinor();
        if (n < 0 || b < 0 || (n == 0 && b == 0)) {
            return;
        }
        String in = " in " + loans(now.disbursedLoans());
        String by = money(Math.abs(n - b));
        add(
                "lent_out",
                n == 0
                        ? List.of("You lent out nothing, after " + money(b) + " in the earlier period")
                        : b == 0
                                ? List.of("You lent out " + money(n) + in + ", after nothing in the earlier period")
                                : n == b
                                        ? List.of("You lent out " + money(n) + in
                                                + ", the same amount as in the earlier period")
                                        : List.of(
                                                "You lent out " + money(n) + in + ", " + by
                                                        + (n > b ? " more" : " less") + " than in the earlier period",
                                                "Money lent out " + (n > b ? "rose" : "fell") + " by " + by + " to "
                                                        + money(n) + in),
                List.of(),
                "",
                n > b ? "check_cash_before_lending" : "");
    }

    private static String loans(long n) {
        return n == 1 ? "1 loan" : String.format(Locale.ROOT, "%,d loans", n);
    }

    /** The money and the number of loans in arrears are both of now, so the count is never put with another day's money. */
    private void arrears(PeriodFacts f) {
        Long e = f.arrearsEndMinor();
        Long b = f.arrearsBeforeEndMinor();
        long now = f.arrearsNowMinor();
        long k = f.arrearsLoansNow();
        String[] steps = now > 0 ? new String[] {"call_borrowers", "agree_payment_dates"} : new String[0];
        String nowWords = now > 0 ? money(now) + " is in arrears now, across " + loans(k) : "No loan is in arrears now";
        if (e == null || b == null) {
            add("arrears", List.of(nowWords), List.of(), "", steps);
            return;
        }
        // Two balances on two days, and both days are named: the earlier one is often not the day before the period
        // starts
        // (1 to 18 December is set against 1 to 18 November), so this is never told as a change within the period.
        String on = " on " + ExplainLendingService.day(f.to());
        String then = "on " + ExplainLendingService.day(f.beforeTo());
        List<String> words;
        if (e == 0 && b == 0) {
            words = List.of("There were no arrears" + on + ", and none " + then);
        } else if (e == 0) {
            words = List.of("There were no arrears" + on + ", against " + money(b) + " " + then);
        } else if (b == 0) {
            words = List.of("Arrears were " + money(e) + on + ", against none " + then);
        } else if (e.equals(b)) {
            words = List.of("Arrears were " + money(e) + on + ", the same as " + then);
        } else {
            String by = money(Math.abs(e - b));
            String way = e > b ? " more" : " less";
            words = List.of(
                    "Arrears were " + money(e) + on + ", " + by + way + " than " + then,
                    "Arrears were " + money(b) + " " + then + " and " + money(e) + on + ", " + by + way);
        }
        String after = now == e
                ? now == 0 ? "" : " " + loans(k) + (k == 1 ? " is" : " are") + " in arrears now."
                : " " + nowWords + ".";
        add("arrears", words, List.of(), after, steps);
    }

    private void officerArrears(List<Officer> officers) {
        Officer top = single(officers, Officer::arrearsMinor);
        if (top == null) {
            return;
        }
        String amount = money(top.arrearsMinor());
        officer(
                "officer_arrears",
                top,
                List.of(
                        "Of " + shown(officers) + ", " + OFFICER + " has the most in arrears now, " + amount,
                        "The most in arrears now is with " + OFFICER + ", " + amount + ", of " + shown(officers)),
                "go_through_officer_loans",
                "plan_calls_with_officer");
    }

    private void officerFall(List<Officer> officers) {
        Officer top = single(officers, o -> o.collectedBeforeMinor() - o.collectedMinor());
        // A fall of a tenth or less is not worth naming a person for.
        if (top == null
                || top.collectedMinor() < 0
                || (top.collectedBeforeMinor() - top.collectedMinor()) * 10 <= top.collectedBeforeMinor()) {
            return;
        }
        String by = money(top.collectedBeforeMinor() - top.collectedMinor());
        String to = money(top.collectedMinor());
        officer(
                "officer_fall",
                top,
                List.of(
                        "Of " + shown(officers) + ", cash collected fell the most on the loans of " + OFFICER + ", by "
                                + by + " to " + to,
                        "Cash collected on the loans of " + OFFICER + " fell by " + by + " to " + to
                                + ", the largest fall of " + shown(officers)),
                "ask_what_changed",
                "plan_calls_with_officer");
    }

    private void officer(String code, Officer o, List<String> phrasings, String... steps) {
        points.put(code, new Point(code, phrasings, List.of(), 0, "", List.of(steps), o.officerId()));
    }

    private static String shown(List<Officer> officers) {
        return "the " + officers.size() + " loan officers with " + LendingPerformance.MIN_LOANS
                + " or more active loans";
    }

    /** The one officer above every other and above zero; null with fewer than two officers or two level at the top. */
    private static Officer single(List<Officer> officers, ToLongFunction<Officer> figure) {
        if (officers.size() < 2) {
            return null;
        }
        List<Officer> ranked = officers.stream()
                .sorted(Comparator.comparingLong(figure).reversed())
                .toList();
        long top = figure.applyAsLong(ranked.get(0));
        return top > 0 && top > figure.applyAsLong(ranked.get(1)) ? ranked.get(0) : null;
    }

    /** A, B, ... Z, AA, AB, ...: every officer has a letter of their own, however many there are. */
    static String letters(int i) {
        String out = String.valueOf((char) ('A' + i % 26));
        return i < 26 ? out : letters(i / 26 - 1) + out;
    }

    // ---- What is sent -----------------------------------------------------------------------------------------------

    /** The menu as the assistant reads it: officers by letter, and an expense account's own name never. */
    String asked() {
        StringBuilder out = new StringBuilder("Points:\n");
        for (Point p : points.values()) {
            out.append(p.code())
                    .append(": ")
                    .append(filled(p.phrasings().getFirst(), p, letters::get))
                    .append('.')
                    .append(p.after().contains(KIND) ? "" : p.after());
            if (!p.reasons().isEmpty()) {
                out.append(" Reasons: ")
                        .append(p.reasons().stream()
                                .map(r -> r.code() + " (" + r.words() + ")")
                                .collect(Collectors.joining(", ")))
                        .append('.');
            }
            if (!p.steps().isEmpty()) {
                out.append(" Steps: ").append(String.join(", ", p.steps())).append('.');
            }
            out.append('\n');
        }
        return out.toString();
    }

    private String filled(String words, Point p, Function<UUID, String> names) {
        String out = p.officer() == null ? words : words.replace(OFFICER, names.apply(p.officer()));
        return topKind == null ? out : out.replace(KIND, topKind.name());
    }

    // ---- What comes back --------------------------------------------------------------------------------------------

    /**
     * The choices of an answer, or the rule that refused it. Every string must be one of our codes and every point one that was
     * offered. A reason or step of ours that does not fit its point is left out: that can take something away, never add an
     * untrue word.
     */
    Verdict<List<Pick>> read(ObjectMapper mapper, String text) {
        String body = text == null ? "" : text.strip();
        if (body.startsWith("```")) {
            body = body.replaceAll("^```[a-zA-Z]*\\s*|\\s*```$", "");
        }
        JsonNode root;
        try {
            root = mapper.readTree(body);
        } catch (RuntimeException e) {
            return Verdict.refused("not_json");
        }
        JsonNode chosen = root == null || !root.isObject() ? null : root.get("points");
        if (chosen == null || !chosen.isArray()) {
            return Verdict.refused("schema");
        }
        List<Pick> out = new ArrayList<>();
        Set<String> told = new HashSet<>();
        for (JsonNode n : chosen) {
            JsonNode code = n.get("point");
            JsonNode reasons = n.get("reasons");
            JsonNode step = n.get("step");
            if (code == null
                    || !code.isString()
                    || reasons == null
                    || !reasons.isArray()
                    || step == null
                    || !step.isString()) {
                return Verdict.refused("schema");
            }
            Point p = points.get(code.asString());
            if (p == null) {
                return Verdict.refused("unknown_point");
            }
            if (!told.add(p.code())) {
                return Verdict.refused("point_twice");
            }
            List<String> named = new ArrayList<>();
            for (JsonNode r : reasons) {
                if (!r.isString() || !REASON_CODES.contains(r.asString())) {
                    return Verdict.refused("unknown_reason");
                }
                if (p.reasons().stream().anyMatch(o -> o.code().equals(r.asString()))) {
                    named.add(r.asString());
                }
            }
            if (!NONE.equals(step.asString()) && !STEP_WORDS.containsKey(step.asString())) {
                return Verdict.refused("unknown_step");
            }
            Pick pick = new Pick(
                    p.code(), List.copyOf(named), p.steps().contains(step.asString()) ? step.asString() : NONE);
            out.add(p.code().equals(OPENS) ? 0 : out.size(), pick);
        }
        if (!told.contains(OPENS)) {
            out.addFirst(new Pick(OPENS, main(points.get(OPENS)), NONE));
        }
        return out.size() < Math.min(FEWEST, points.size()) || out.size() > MOST
                ? Verdict.refused("point_count")
                : Verdict.of(List.copyOf(out));
    }

    private static List<String> main(Point p) {
        return p.reasons().stream().limit(REASONS).map(Reason::code).toList();
    }

    /**
     * Our own choice, for the days the assistant does not choose: how the period went, income unless the reasons of net income
     * tell it, then arrears, the officer whose collections fell most, lending and cash.
     */
    List<Pick> fixed() {
        Point net = points.get(OPENS);
        Point income = points.get("income");
        boolean toldByNet = income != null
                && !income.reasons().isEmpty()
                && main(net).contains(income.reasons().getFirst().code());
        List<String> order = new ArrayList<>(List.of(OPENS));
        if (!toldByNet) {
            order.add("income");
        }
        order.addAll(List.of("arrears", "officer_fall", "lent_out", "cash_collected", "expenses"));
        List<Pick> out = new ArrayList<>();
        for (String code : order) {
            choose(code, out, MOST);
        }
        // Only a period in which a figure went below zero, and has no point, comes here short.
        for (String code : points.keySet()) {
            choose(code, out, FEWEST);
        }
        return out;
    }

    private void choose(String code, List<Pick> out, int most) {
        Point p = points.get(code);
        if (p == null
                || out.size() >= most
                || out.stream().anyMatch(o -> o.point().equals(code))) {
            return;
        }
        boolean step = !p.steps().isEmpty()
                && (List.of("arrears", "officer_fall").contains(code) || (code.equals(OPENS) && netFell));
        out.add(new Pick(code, main(p), step ? p.steps().getFirst() : NONE));
    }

    // ---- What is shown ----------------------------------------------------------------------------------------------

    /**
     * The sentences of a choice, written here from the figures.
     *
     * @param names what the owner reads for an officer
     */
    List<String> sentences(List<Pick> picks, Function<UUID, String> names) {
        List<String> out = new ArrayList<>();
        Set<String> stepsTold = new HashSet<>();
        Set<String> reasonsTold = new HashSet<>();
        for (int i = 0; i < picks.size(); i++) {
            Pick pick = picks.get(i);
            Point p = points.get(pick.point());
            StringBuilder s = new StringBuilder(
                    p.phrasings().get((seed + i) % p.phrasings().size()));
            List<Reason> named = p.reasons().stream()
                    .filter(r -> pick.reasons().contains(r.code()) && !reasonsTold.contains(r.code()))
                    .limit(REASONS)
                    .toList();
            named.forEach(r -> reasonsTold.add(r.code()));
            s.append(because(p, named)).append('.').append(p.after());
            if (!NONE.equals(pick.step()) && stepsTold.size() < STEPS && stepsTold.add(pick.step())) {
                s.append(stepsTold.size() == 1 ? " Next, " : " It would also help to ")
                        .append(STEP_WORDS.get(pick.step()));
            }
            out.add(filled(s.toString(), p, names));
        }
        return out;
    }

    /** ", mainly because ..." with the reasons named, the largest first; or "". */
    private static String because(Point p, List<Reason> named) {
        if (named.isEmpty()) {
            return "";
        }
        long told = named.stream().mapToLong(Reason::minor).sum();
        return (told * 2 > p.pushed() ? ", mainly because " : ", partly because ")
                + named.stream().map(Reason::words).collect(Collectors.joining(" and "));
    }
}
