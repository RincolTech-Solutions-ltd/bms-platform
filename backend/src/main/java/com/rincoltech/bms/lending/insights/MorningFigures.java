package com.rincoltech.bms.lending.insights;

import com.rincoltech.bms.core.tenancy.FiguresCover;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * What the owner's morning brief is written from (issue #1377, ADR-215): the loan book as it stands now, for the loans the
 * signed-in person may see on the Insights page (the branches of {@code lending.insights.read}; without {@code
 * lending.insights.all_officers} only their own loans). Amounts are integer minor units. An amount owed on a loan is its unpaid
 * principal, interest and fees, as on the Insights page; penalties are not in it.
 *
 * <p>A member's name is given only for a loan in a branch where the person holds {@code lending.members.read}, else null. These
 * figures are for the screen of that person: never for a prompt or a log.
 */
public interface MorningFigures {

    /** Payments due from tomorrow to this many days on are "the next 7 days". */
    int COMING_DAYS = 7;

    /** A loan ends soon when its last unpaid instalment falls due in this many days, from tomorrow. */
    int ENDING_DAYS = 14;

    /**
     * Reads in its own read-only transaction. Refuses a caller without {@code lending.insights.read}.
     *
     * @param branchIds the branches asked for, kept to those the caller may see; null for every one of them
     */
    Morning forCaller(List<UUID> branchIds);

    /** What {@link #forCaller} counts, as every answer with a total says it (issue #1401). Reads in a transaction of its own. */
    FiguresCover covers(List<UUID> branchIds);

    /** Which loans the figures cover. */
    enum Coverage {
        EVERYTHING,
        SOME_BRANCHES,
        /** The branches the person asked for, fewer than the business has. */
        CHOSEN_BRANCHES,
        OWN_LOANS
    }

    /**
     * One loan a point is about.
     *
     * @param minor the amount of the figure it stands in
     * @param days how many days late it is, 0 when it is not
     * @param on its last due date, or the day the application was sent in, null when none is recorded
     * @param opens the person may read loans in its branch
     */
    record Loan(UUID id, String loanNo, String memberName, long minor, int days, LocalDate on, boolean opens) {

        @Override
        public String toString() {
            return "Loan[days=" + days + "]";
        }
    }

    /**
     * The running loans with an instalment due before today that is not paid in full.
     *
     * @param minor what is unpaid of those instalments
     * @param veryLateMinor the part of it on loans more than 90 days late
     * @param nearThirty loans 24 to 30 days late: past 30 within 7 days
     * @param sinceYesterday loans whose oldest unpaid instalment fell due yesterday
     * @param longestDays the days of the loan late the longest
     * @param largest the loan with the most late
     * @param earlierOn the day a month ago the amount is set against, null when the book cannot be compared with that day
     */
    record Late(
            long loans,
            long minor,
            long veryLate,
            long veryLateMinor,
            long nearThirty,
            long sinceYesterday,
            int longestDays,
            Loan largest,
            LocalDate earlierOn,
            long earlierMinor) {}

    /**
     * What falls due today and is not paid yet.
     *
     * @param alreadyLate how many of the loans are late with an earlier instalment too
     * @param largest the loan with the most due today
     */
    record DueToday(long loans, long minor, long alreadyLate, Loan largest) {}

    /**
     * What falls due from tomorrow to {@code until}, not paid yet.
     *
     * @param firstDay the first day with something due, null when there is none
     * @param heaviestDay the day with the most due, the earliest of them on a tie
     * @param heaviestAlone no other day has as much
     */
    record Coming(
            LocalDate until,
            long loans,
            long minor,
            LocalDate firstDay,
            long firstDayMinor,
            LocalDate heaviestDay,
            long heaviestMinor,
            boolean heaviestAlone) {}

    /**
     * Loans at one step before the money goes out.
     *
     * @param oldest the one sent in first, null when there are none
     * @param decidable of the appraised applications, the first the person may approve: the right in its branch, and neither sent
     *     in nor appraised by them (FR-APR-03); null when there is none
     */
    record Waiting(long loans, long minor, Loan oldest, Loan decidable) {}

    /** Investments that have ended and are not paid back or renewed; {@code firstOn} is null when there are none. */
    record Ended(long investments, long minor, LocalDate firstOn) {}

    /**
     * Money in from borrowers over the full days of this month so far against the same days of last month, both inclusive.
     *
     * @param unpaidMinor what fell due in this month's days on loans still running and is not paid
     */
    record SameDays(
            LocalDate from,
            LocalDate to,
            LocalDate beforeFrom,
            LocalDate beforeTo,
            long minor,
            long beforeMinor,
            long unpaidMinor) {}

    /**
     * @param running the active loans
     * @param owedMinor everything unpaid on them
     * @param newerLate the late loans of {@code late} that are not more than 90 days late
     * @param newlyVeryLate a loan passed 90 days late yesterday: it is 91 days late today
     * @param ended money already owed to investors
     * @param investorsMinor what the business owes investors on investments that end from today to {@code coming.until()}
     * @param ending the largest loan, not late, that ends in the next {@link #ENDING_DAYS} days, or null
     * @param sameDays null when last month had no such days, the month is too young, or the book was not in BMS for all of them
     */
    record Morning(
            LocalDate today,
            String currency,
            Coverage coverage,
            long running,
            long owedMinor,
            Late late,
            Late newerLate,
            boolean newlyVeryLate,
            DueToday dueToday,
            Coming coming,
            Waiting approved,
            Ended ended,
            long investorsMinor,
            Waiting appraised,
            Waiting submitted,
            Loan ending,
            SameDays sameDays) {}
}
