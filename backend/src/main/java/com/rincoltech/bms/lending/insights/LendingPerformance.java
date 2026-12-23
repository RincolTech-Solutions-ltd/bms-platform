package com.rincoltech.bms.lending.insights;

import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The public read port of How my lending is doing (issue #1256, ADR-199): what the lending has earned over a period and the
 * period before it, for the AI explainer of {@code lending.advisor}. Built from the same queries as the screen's own routes
 * ({@code /api/v1/lending/performance}), under the same rule: the caller resolves the branches through
 * {@link #branches(List)} first (the branches of {@link #PERMISSION}), so a request can never widen what its person may see.
 *
 * <p>What the facts never hold: a member, a borrower, a phone, an ID number, a loan number or a staff name. An officer is an
 * opaque id the explainer sends as "Officer A" and names on the screen alone ({@link #officerNames}); an officer with fewer than {@link #MIN_LOANS} active loans is left out, so
 * a figure can never describe one borrower.
 */
public interface LendingPerformance {

    /** The permission of every route of How my lending is doing: the owner and the readers of the lending reports. */
    String PERMISSION = "lending.reports.portfolio";

    /** An officer with fewer active loans than this is not described; nor is one of the platform's own staff (issue #1377). */
    int MIN_LOANS = 5;

    /** The business date in the business's own time zone. */
    LocalDate today();

    /** The branches the signed-in person may see under {@link #PERMISSION}, narrowed to those asked; null for every one. */
    List<UUID> branches(List<UUID> requested);

    /**
     * The facts of {@code from} to {@code to} (a {@code to} after today is today) and of the period before it: a whole month
     * against the same days of the month before, a year against the same days of the year before, anything else against as
     * many days just before it. Reads in its own read-only transaction.
     *
     * @param branchIds as {@link #branches(List)} returned them
     */
    PeriodFacts facts(LocalDate from, LocalDate to, List<UUID> branchIds);

    // JUSTIFICATION-A3: "which month was my best?" (issue #1393) needs the months of the drill on the port the
    // assistant reads.

    /**
     * The money of each of the last {@code count} calendar months, the oldest first and this month so far last, for branches as
     * {@link #branches(List)} returned them: 1 to {@value #MOST_MONTHS}. A month with nothing recorded is there with zeros.
     */
    List<MonthFigures> months(int count, List<UUID> branchIds);

    int MOST_MONTHS = 24;

    /** @param to the last day of the month, or today for this month */
    record MonthFigures(LocalDate from, LocalDate to, Figures figures) {}

    /**
     * The names of officers the facts described, for the screen of a person who may read them: never for a prompt or a log.
     * One whose name is empty is left out.
     */
    Map<UUID, String> officerNames(Collection<UUID> officerIds);

    /**
     * What a period earned, in integer minor units. {@code collected} is every repayment and recovery (principal included),
     * the cash that came in; it is not income.
     */
    record Figures(
            long interestMinor,
            long feesMinor,
            long penaltiesMinor,
            long recoveredMinor,
            long writtenOffMinor,
            long expensesMinor,
            long collectedMinor,
            long disbursedMinor,
            long disbursedLoans) {

        /** Interest, fees and penalties collected. */
        public long grossMinor() {
            return interestMinor + feesMinor + penaltiesMinor;
        }

        /** Gross, plus what came back on loans written off earlier, less write-offs and expenses. */
        public long netMinor() {
            return grossMinor() + recoveredMinor - writtenOffMinor - expensesMinor;
        }
    }

    /**
     * One kind of expense, largest first: the ledger account's own name (free text the business typed, for the screen and the
     * template only) and its {@code system_key}, null for an account the business made itself.
     */
    record ExpenseKind(String name, String systemKey, long amountMinor) {}

    /**
     * One responsible officer: the cash collected on their loans in the period and the period before, and their arrears and
     * active loans now. {@code officerId} is for the alias only, never for a prompt or a log.
     */
    record Officer(
            UUID officerId, long collectedMinor, long collectedBeforeMinor, long arrearsMinor, long activeLoans) {

        @Override
        public String toString() {
            return "Officer[loans=" + activeLoans + "]";
        }
    }

    /**
     * The facts of a period. The arrears at the end of each period are worked out from the schedules and the payments by the
     * day they were made (live for today), never from what had been recorded that night (issue #1435), and are null when BMS did
     * not hold the whole book on that day.
     */
    record PeriodFacts(
            LocalDate from,
            LocalDate to,
            LocalDate beforeFrom,
            LocalDate beforeTo,
            String currency,
            Figures now,
            Figures before,
            List<ExpenseKind> expenseKinds,
            Long arrearsEndMinor,
            Long arrearsBeforeEndMinor,
            long arrearsNowMinor,
            long arrearsLoansNow,
            List<Officer> officers) {

        public PeriodFacts {
            expenseKinds = List.copyOf(expenseKinds);
            officers = List.copyOf(officers);
        }
    }
}
