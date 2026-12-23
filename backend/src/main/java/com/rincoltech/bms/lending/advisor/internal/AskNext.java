package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.insights.LendingPerformance;
import com.rincoltech.bms.lending.insights.LoanRecords.Reach;
import java.util.List;
import java.util.function.Predicate;

/**
 * The two questions offered under an answer (issue #1393, ADR-220): chosen by our code from what the answer was about, never by the
 * model. Each is one the lookups answer for this person, and none asks for what the answer has just told.
 */
final class AskNext {

    /** @param tells the lines that answer it: with one of them on the screen it is not offered */
    private record Ask(String text, String tells) {}

    private static final Ask CALL = new Ask("Who should I call first?", "late_call");
    private static final Ask GROWING = new Ask("Is late money growing?", "late_change");
    private static final Ask LATE = new Ask("Who is late now?", "late");
    private static final Ask WEEK = new Ask("How much should come in this week?", "due");
    private static final Ask TODAY = new Ask("How much has come in today?", "paid");
    private static final Ask NOT_PAID = new Ask("Who has not paid this month?", "unpaid");
    private static final Ask SPENT = new Ask("What did I spend the most on?", "expenses");
    private static final Ask WHY = new Ask("Why did my income change this month?", "change");
    private static final Ask BEST_MONTH = new Ask("Which month was my best?", "months");
    private static final Ask OFFICER = new Ask("Which loan officer is doing best?", "officer");
    private static final Ask BRANCH = new Ask("Which branch has the most late loans?", "branches");
    private static final Ask AGAIN = new Ask("Who can take another loan?", "free");
    private static final Ask WAITING = new Ask("Any applications waiting?", "waiting");
    private static final Ask SAY = new Ask("What should I say to them?", "late_say");
    private static final Ask NEXT = new Ask("When is their next payment?", "person_next");
    private static final Ask BUSINESS = new Ask("How is my business doing?", "size");

    static final List<String> ALL = List.of(
                    CALL,
                    GROWING,
                    LATE,
                    WEEK,
                    TODAY,
                    NOT_PAID,
                    SPENT,
                    WHY,
                    BEST_MONTH,
                    OFFICER,
                    BRANCH,
                    AGAIN,
                    WAITING,
                    SAY,
                    NEXT,
                    BUSINESS)
            .stream()
            .map(Ask::text)
            .toList();

    private AskNext() {}

    static List<String> of(Outcome o, Reach reach, Predicate<String> holds) {
        if (o.kind().equals("failed")) {
            return List.of();
        }
        String about = o.lines().isEmpty() ? "" : o.lines().getFirst().about();
        return fit(about).stream()
                .filter(a -> o.lines().stream().noneMatch(l -> l.about().startsWith(a.tells())))
                .filter(a -> !List.of(SPENT, WHY, BEST_MONTH).contains(a) || holds.test(LendingPerformance.PERMISSION))
                .filter(a -> a != OFFICER || !reach.ownLoans())
                .filter(a ->
                        a != BRANCH || (!reach.ownLoans() && reach.branches().size() > 1))
                .limit(2)
                .map(Ask::text)
                .toList();
    }

    private static List<Ask> fit(String about) {
        String kind = about.replaceAll("_.*", "");
        return switch (kind) {
            case "late" -> List.of(CALL, GROWING, NOT_PAID, WEEK);
            case "owed" -> List.of(LATE, WEEK, CALL);
            case "due" -> List.of(LATE, TODAY, CALL);
            case "paid", "unpaid" -> List.of(NOT_PAID, WEEK, LATE);
            case "lent" -> List.of(WAITING, AGAIN, LATE);
            case "net", "change", "income", "expenses" -> List.of(SPENT, WHY, BEST_MONTH, LATE);
            case "months" -> List.of(WHY, SPENT, BUSINESS);
            // Said of the person the answer was about, which the conversation holds.
            case "person" -> List.of(SAY, NEXT);
            case "officer", "officers" -> List.of(BRANCH, CALL, LATE);
            case "branches" -> List.of(OFFICER, CALL, LATE);
            case "ending", "closed", "free" -> List.of(AGAIN, WEEK, LATE);
            case "waiting", "cash" -> List.of(WEEK, LATE, AGAIN);
            case "promises" -> List.of(CALL, NOT_PAID, LATE);
            case "size" -> List.of(CALL, WEEK, WHY);
            default -> List.of(BUSINESS, CALL, WEEK);
        };
    }
}
