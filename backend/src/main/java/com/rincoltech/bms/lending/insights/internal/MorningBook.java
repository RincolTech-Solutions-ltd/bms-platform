package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.lending.insights.MorningFigures;
import com.rincoltech.bms.lending.insights.MorningFigures.Coming;
import com.rincoltech.bms.lending.insights.MorningFigures.DueToday;
import com.rincoltech.bms.lending.insights.MorningFigures.Late;
import com.rincoltech.bms.lending.insights.MorningFigures.Loan;
import com.rincoltech.bms.lending.insights.internal.InsightsQueries.DayTotal;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.function.ToLongFunction;

/** The sums of {@link MorningFigures} over the running loans, kept apart from the reading so that a test can check each one. */
final class MorningBook {

    /**
     * One active loan and what is unpaid on it today: principal, interest and fees.
     *
     * @param lateMinor unpaid of instalments due before today
     * @param oldestUnpaid the first due date before today with something unpaid, null when the loan is not late
     * @param todayMinor unpaid of what falls due today
     * @param comingMinor unpaid of what falls due from tomorrow to the end of the coming days
     * @param thisMonthMinor unpaid of what fell due from the first of the month to yesterday
     * @param lastDue the last due date with something unpaid, null when nothing is
     */
    record Running(
            UUID id,
            String loanNo,
            UUID memberId,
            UUID branchId,
            long owedMinor,
            long lateMinor,
            LocalDate oldestUnpaid,
            long todayMinor,
            long comingMinor,
            long thisMonthMinor,
            LocalDate lastDue) {

        boolean late() {
            return lateMinor > 0 && oldestUnpaid != null;
        }

        int daysLate(LocalDate today) {
            return late() ? (int) ChronoUnit.DAYS.between(oldestUnpaid, today) : 0;
        }
    }

    /** What the person who asked may see of a loan. */
    interface Reader {
        /** The member's name, or null. */
        String name(Running loan);

        boolean opens(Running loan);
    }

    static final int VERY_LATE_DAYS = 90;

    static boolean veryLate(Running l, LocalDate today) {
        return l.daysLate(today) > VERY_LATE_DAYS;
    }

    private MorningBook() {}

    static Late late(List<Running> loans, LocalDate today, Reader reader, LocalDate earlierOn, long earlierMinor) {
        List<Running> late = loans.stream().filter(Running::late).toList();
        List<Running> veryLate = late.stream().filter(l -> veryLate(l, today)).toList();
        return new Late(
                late.size(),
                sum(late, Running::lateMinor),
                veryLate.size(),
                sum(veryLate, Running::lateMinor),
                late.stream()
                        .filter(l -> l.daysLate(today) >= 24 && l.daysLate(today) <= 30)
                        .count(),
                late.stream().filter(l -> l.daysLate(today) == 1).count(),
                late.stream().mapToInt(l -> l.daysLate(today)).max().orElse(0),
                largest(late, Running::lateMinor, today, reader),
                earlierOn,
                earlierMinor);
    }

    static DueToday dueToday(List<Running> loans, LocalDate today, Reader reader) {
        List<Running> due = loans.stream().filter(l -> l.todayMinor() > 0).toList();
        return new DueToday(
                due.size(),
                sum(due, Running::todayMinor),
                due.stream().filter(Running::late).count(),
                largest(due, Running::todayMinor, today, reader));
    }

    /** @param days what is unpaid by due date over the coming days, each date once, in order */
    static Coming coming(List<Running> loans, List<DayTotal> days, LocalDate until) {
        long count = loans.stream().filter(l -> l.comingMinor() > 0).count();
        DayTotal first = days.isEmpty() ? null : days.getFirst();
        DayTotal heaviest = days.stream()
                .max(Comparator.comparingLong(DayTotal::amountMinor)
                        .thenComparing(DayTotal::date, Comparator.reverseOrder()))
                .orElse(null);
        return new Coming(
                until,
                count,
                days.stream().mapToLong(DayTotal::amountMinor).sum(),
                first == null ? null : first.date(),
                first == null ? 0 : first.amountMinor(),
                heaviest == null ? null : heaviest.date(),
                heaviest == null ? 0 : heaviest.amountMinor(),
                heaviest != null
                        && days.stream()
                                        .filter(d -> d.amountMinor() == heaviest.amountMinor())
                                        .count()
                                == 1);
    }

    /** The largest loan that is not late and ends from tomorrow to {@link MorningFigures#ENDING_DAYS} days on. */
    static Loan ending(List<Running> loans, LocalDate today, Reader reader) {
        LocalDate last = today.plusDays(MorningFigures.ENDING_DAYS);
        List<Running> ending = loans.stream()
                .filter(l -> !l.late()
                        && l.lastDue() != null
                        && l.lastDue().isAfter(today)
                        && !l.lastDue().isAfter(last))
                .toList();
        return largest(ending, Running::owedMinor, today, reader);
    }

    static long sum(List<Running> loans, ToLongFunction<Running> amount) {
        return loans.stream().mapToLong(amount).sum();
    }

    /** On a tie the loan number decides, so the same book always reads the same. */
    private static Loan largest(List<Running> loans, ToLongFunction<Running> amount, LocalDate today, Reader reader) {
        return loans.stream()
                .max(Comparator.comparingLong(amount).thenComparing(Running::loanNo, Comparator.reverseOrder()))
                .map(l -> new Loan(
                        l.id(),
                        l.loanNo(),
                        reader.name(l),
                        amount.applyAsLong(l),
                        l.daysLate(today),
                        l.lastDue(),
                        reader.opens(l)))
                .orElse(null);
    }

    /**
     * This month's full days so far, the first to yesterday, and the same days of last month; null before the eighth of the
     * month, and when last month has no such day (29 to 31 against a shorter month).
     */
    static LocalDate[] sameDays(LocalDate today) {
        if (today.getDayOfMonth() < 8) {
            return null;
        }
        LocalDate to = today.minusDays(1);
        LocalDate beforeFrom = today.withDayOfMonth(1).minusMonths(1);
        if (to.getDayOfMonth() > beforeFrom.lengthOfMonth()) {
            return null;
        }
        return new LocalDate[] {today.withDayOfMonth(1), to, beforeFrom, beforeFrom.withDayOfMonth(to.getDayOfMonth())};
    }
}
