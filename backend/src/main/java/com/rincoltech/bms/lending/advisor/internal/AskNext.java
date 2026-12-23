package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.insights.LoanRecords.Running;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * The two questions offered under an answer (issue #1393, ADR-220): chosen by our code from what the answer was about, never by the
 * model. Each uses one of the day's questions, so one is offered only when there is something to answer it with: a line the lookups
 * of this question returned and the answer left out, or records that are known to be there. None asks for what was just told.
 */
final class AskNext {

    /**
     * @param late somebody this person sees is late
     * @param officers there are loan officers who can be compared ({@link #comparable}); {@code branches} there are several branches
     * @param reports the person may see income and expenses
     */
    record Known(boolean late, boolean officers, boolean branches, boolean reports) {}

    /**
     * @param lookups those whose lines answer it
     * @param tells what such a line is about
     */
    private record Ask(String text, Set<String> lookups, String tells) {}

    private static final Ask CALL =
            new Ask("Who should I call first?", Set.of("late_loans", "business_overview"), "late_call");
    private static final Ask GROWING =
            new Ask("Is late money growing?", Set.of("late_loans", "business_overview"), "late_change");
    private static final Ask LATE = new Ask("Who is late now?", Set.of("late_loans"), "late");
    private static final Ask WEEK = new Ask("How much should come in this week?", Set.of("payments_due"), "due");
    private static final Ask TODAY = new Ask("How much has come in today?", Set.of("payments_received"), "paid");
    private static final Ask NOT_PAID = new Ask("Who has not paid this month?", Set.of("payments_received"), "unpaid");
    private static final Ask SPENT = new Ask("What did I spend the most on?", Set.of("income"), "expenses");
    private static final Ask WHY = new Ask("Why did my income change this month?", Set.of("income"), "change_");
    private static final Ask OFFICER =
            new Ask("Which loan officer is doing best?", Set.of("loan_officers"), "officers_best");
    private static final Ask BRANCH = new Ask("Which branch has the most late loans?", Set.of("branches"), "branches_");
    private static final Ask SAY = new Ask("What should I say to them?", Set.of("one_borrower"), "late_say");
    private static final Ask NEXT = new Ask("When is their next payment?", Set.of("one_borrower"), "person_next");
    private static final Ask BUSINESS = new Ask("How is my business doing?", Set.of("business_overview"), "size");

    private static final List<Ask> ASKS =
            List.of(CALL, GROWING, LATE, WEEK, TODAY, NOT_PAID, SPENT, WHY, OFFICER, BRANCH, SAY, NEXT, BUSINESS);

    static final List<String> ALL = ASKS.stream().map(Ask::text).toList();

    private AskNext() {}

    /** For a test: a lookup that answers an offered question, and what the line that does it is about. */
    static List<String> answeredBy(String text) {
        Ask a = ASKS.stream().filter(x -> x.text().equals(text)).findFirst().orElseThrow();
        return List.of(a.lookups().stream().sorted().findFirst().orElseThrow(), a.tells());
    }

    /** Two officers or more with enough running loans to be compared fairly. */
    static boolean comparable(List<Running> running) {
        return running.stream()
                        .filter(l -> l.officerId() != null)
                        .collect(Collectors.groupingBy(Running::officerId, Collectors.counting()))
                        .values()
                        .stream()
                        .filter(n -> n >= AskLookups.FAIR_LOANS)
                        .count()
                > 1;
    }

    static List<String> of(Outcome o, Known known) {
        if (o.kind().equals("failed")) {
            return List.of();
        }
        String about = o.lines().isEmpty() ? "" : o.lines().getFirst().about();
        return fit(about).stream()
                .filter(a -> o.lines().stream().noneMatch(l -> tells(a, l.about())))
                .filter(a -> answers(a, o, known))
                .limit(2)
                .map(Ask::text)
                .toList();
    }

    private static boolean tells(Ask a, String about) {
        return about.startsWith(a.tells());
    }

    /** Whether there is anything to answer it with. */
    private static boolean answers(Ask a, Outcome o, Known known) {
        if (List.of(SPENT, WHY).contains(a) && !known.reports()
                || a == OFFICER && !known.officers()
                || a == BRANCH && !known.branches()
                || List.of(CALL, LATE, GROWING).contains(a) && !known.late()) {
            return false;
        }
        // Of the person the answer was about, or of a lookup that ran: only what it returned.
        boolean ran = o.lookups().stream().anyMatch(a.lookups()::contains);
        return ran || List.of(SAY, NEXT, GROWING, WHY, SPENT).contains(a)
                ? o.found().stream().anyMatch(f -> tells(a, f))
                : true;
    }

    private static List<Ask> fit(String about) {
        String kind = about.replaceAll("_.*", "");
        return switch (kind) {
            case "late" -> List.of(CALL, GROWING, NOT_PAID, WEEK);
            case "owed" -> List.of(LATE, WEEK, CALL);
            case "due" -> List.of(LATE, TODAY, CALL);
            case "paid", "unpaid" -> List.of(NOT_PAID, WEEK, LATE);
            case "lent" -> List.of(WEEK, LATE, BUSINESS);
            case "net", "change", "income", "expenses" -> List.of(SPENT, WHY, LATE, WEEK);
            case "months" -> List.of(BUSINESS, WEEK);
            // Said of the person the answer was about, which the conversation holds.
            case "person" -> List.of(SAY, NEXT);
            case "officer", "officers" -> List.of(BRANCH, CALL, WEEK);
            case "branches" -> List.of(OFFICER, CALL, WEEK);
            case "ending", "closed", "free", "waiting", "cash" -> List.of(WEEK, LATE, BUSINESS);
            case "promises" -> List.of(CALL, NOT_PAID, WEEK);
            case "size" -> List.of(CALL, WEEK, LATE);
            default -> List.of(BUSINESS, CALL, WEEK);
        };
    }
}
