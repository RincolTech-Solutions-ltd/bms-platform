package com.rincoltech.bms.lending.insights;

import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The records the assistant looks up (issue #1393, ADR-220), for the signed-in person and nobody else: every method resolves the
 * caller's own scope as the Insights page does (the branches of {@code lending.insights.read}; without {@code
 * lending.insights.all_officers} only their own loans) and reads in a short read-only transaction of its own, inside tenant
 * row-level security. A caller without {@code lending.insights.read} is refused.
 *
 * <p>Amounts are integer minor units. What is owed on a loan is its unpaid principal, interest and fees, as on the Insights page;
 * penalties are not in it. Nothing here is a sentence and nothing here is sent anywhere: {@code lending.advisor} counts, ranks and
 * words it, and gives every person, branch and loan a code before a model reads it.
 */
public interface LoanRecords {

    /** The longest period of payments or lending one question may read. */
    int MAX_DAYS = 800;

    /** What the caller can see now. */
    Reach reach();

    /** The active loans; {@code branchId} null for every branch of the caller. */
    List<Running> running(UUID branchId);

    /** What is unpaid of the instalments of active loans that fall due from {@code from} to {@code to}, one row a loan and day. */
    List<Due> due(LocalDate from, LocalDate to, UUID branchId);

    /**
     * What is paid already of the instalments that fall due from {@code from} to {@code to}, one row a loan: a day that is not over
     * has both what was paid of it and what is still to come. A loan these payments finished is counted too.
     */
    List<Settled> settled(LocalDate from, LocalDate to, UUID branchId);

    /** Money borrowers paid from {@code from} to {@code to} (repayments and recoveries, a reversed one left out), one row a loan. */
    List<Paid> paid(LocalDate from, LocalDate to, UUID branchId);

    /** Loans whose money went out from {@code from} to {@code to}, a reversed one left out. */
    List<Lent> lent(LocalDate from, LocalDate to, UUID branchId);

    /** Applications sent in, appraised or approved whose money has not gone out, first sent in first. */
    List<Asked> applications(UUID branchId);

    /** Loans paid off from {@code from} to {@code to}. */
    List<Closed> closed(LocalDate from, LocalDate to, UUID branchId);

    /** Promises to pay not yet settled on active loans, the earliest day first. */
    List<Promise> promises(UUID branchId);

    /** Promises to pay that were kept or broken from {@code from} to {@code to}, by the day that was settled. */
    Kept kept(LocalDate from, LocalDate to, UUID branchId);

    /** One member's loans, or null when the caller may not see the member or there is no such member. */
    Story story(UUID memberId);

    /** Savings held and money owed to investors, or null for a caller who sees only their own loans: neither has an officer. */
    Others others(LocalDate from, LocalDate to);

    /**
     * Owed on investments that have ended or end by {@code until}, at most 90 days ahead; null when the caller may not see
     * investments.
     */
    Long owedToInvestors(LocalDate until);

    /** Everybody and everything a question may name: for matching on our side alone, never for a prompt or a log. */
    Directory directory();

    /** What the caller reads for these members, officers, branches and loans; one that cannot be read is left out. */
    Map<UUID, String> names(Collection<UUID> ids);

    /**
     * Whom to call about these loans, by loan: only those whose number the caller may see ({@code lending.members.contact} in the
     * loan's branch, ADR-064). For the screen alone, never for a prompt, a conversation or a log.
     */
    Map<UUID, Contact> contacts(Collection<UUID> loanIds);

    record Contact(String name, String phone) {

        @Override
        public String toString() {
            return "Contact[]";
        }
    }

    /**
     * @param branches the open branches the caller sees, by id with their names, in the business's order
     * @param everything the caller sees every branch and every officer's loans; when false, no sentence may say more than that
     * @param places how many branches the caller sees, closed ones too
     * @param ownLoans the caller sees only the loans they are the officer for
     * @param completeSince the first day from which BMS holds the whole book, or null when nothing was entered: before it a
     *     comparison would show the move to BMS and not the business
     */
    record Reach(
            LocalDate today,
            String currency,
            Map<UUID, String> branches,
            boolean everything,
            int places,
            boolean ownLoans,
            LocalDate completeSince) {

        @Override
        public String toString() {
            return "Reach[branches=" + branches.size() + "]";
        }
    }

    /**
     * @param officerId the responsible officer; null when it is one of the platform's own staff, who are not described
     * @param lateMinor unpaid of instalments due before today
     * @param oldestUnpaid the first of those due dates, null when the loan is not late
     * @param nextDue the first day from today with something unpaid, null when there is none
     * @param nextMinor what is unpaid on that day
     * @param lastDue the last due date with something unpaid, null when nothing is
     * @param lastPaidOn the day of the last payment, null when there was none
     */
    record Running(
            UUID loanId,
            UUID memberId,
            UUID branchId,
            UUID officerId,
            long principalMinor,
            LocalDate lentOn,
            long owedMinor,
            long lateMinor,
            LocalDate oldestUnpaid,
            LocalDate nextDue,
            long nextMinor,
            LocalDate lastDue,
            LocalDate lastPaidOn) {

        public int daysLate(LocalDate today) {
            return oldestUnpaid == null ? 0 : (int) java.time.temporal.ChronoUnit.DAYS.between(oldestUnpaid, today);
        }
    }

    record Due(UUID loanId, UUID memberId, LocalDate on, long minor) {}

    record Settled(UUID loanId, UUID officerId, long minor) {}

    record Kept(int kept, int broken) {}

    record Paid(
            UUID loanId, UUID memberId, UUID branchId, UUID officerId, long minor, int payments, LocalDate lastOn) {}

    record Lent(UUID loanId, UUID memberId, UUID branchId, UUID officerId, LocalDate on, long minor) {}

    /** @param step {@code submitted}, {@code appraised} or {@code approved} */
    record Asked(UUID loanId, UUID memberId, UUID branchId, String step, long minor, LocalDate sentOn) {}

    /** @param another the member has an active loan now */
    record Closed(UUID loanId, UUID memberId, LocalDate on, long principalMinor, boolean another) {}

    record Promise(UUID loanId, UUID memberId, LocalDate on, long minor) {}

    /**
     * What was paid on one loan, never mixed with another.
     *
     * @param state {@code running}, {@code closed}, {@code written_off} or {@code renewed} into another loan
     * @param lastMinor what was paid on {@code lastOn}, the day of the last payment
     */
    record PaidLoan(UUID loanId, String state, long minor, LocalDate lastOn, long lastMinor) {}

    /**
     * How instalments that fell due before today were paid.
     *
     * @param paid those paid in full
     * @param onTime those of them paid in full on or before their day
     * @param unpaid those not paid in full, a written off loan's included
     */
    record Habit(int paid, int onTime, int unpaid) {}

    /**
     * @param finished loans paid off
     * @param finishedMinor the principal of those
     * @param writtenOff loans written off
     * @param now on the loans that run; {@code earlier} on all others
     * @param paid the loans something was paid on, the latest payment first
     */
    record Story(
            UUID memberId,
            List<Running> running,
            int finished,
            long finishedMinor,
            int writtenOff,
            Habit now,
            Habit earlier,
            List<PaidLoan> paid,
            List<Promise> promises) {}

    /**
     * Each of the two needs its own permission, and is of the branches where the person holds it.
     *
     * @param savings whether the business has savings accounts at all
     * @param seesSavings the caller may read them; {@code savingsIn} the branches they are of, null for all
     * @param ended investments that ended and are not paid back or renewed
     * @param next30Minor owed on investments that end from today to 30 days on
     */
    record Others(
            boolean savings,
            boolean seesSavings,
            List<UUID> savingsIn,
            long savingsMinor,
            long savedMinor,
            long withdrawnMinor,
            boolean investments,
            boolean seesInvestments,
            List<UUID> investmentsIn,
            long investedMinor,
            int ended,
            long endedMinor,
            LocalDate endedFirst,
            int next30,
            long next30Minor) {}

    /** A person a question may name: a member with the branch, or a member of staff (branch null). */
    record Named(UUID id, String name, UUID branchId) {

        @Override
        public String toString() {
            return "Named[]";
        }
    }

    /** @param loanNumbers a loan's number to its member */
    record Directory(List<Named> members, List<Named> staff, List<Named> branches, Map<String, UUID> loanNumbers) {

        @Override
        public String toString() {
            return "Directory[members=" + members.size() + "]";
        }
    }
}
