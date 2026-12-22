package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.lending.insights.MorningFigures;
import com.rincoltech.bms.lending.insights.MorningFigures.Coverage;
import com.rincoltech.bms.lending.insights.MorningFigures.Morning;
import com.rincoltech.bms.lending.insights.MorningFigures.SameDays;
import com.rincoltech.bms.lending.insights.MorningFigures.Waiting;
import com.rincoltech.bms.lending.insights.internal.InsightsQueries.DayTotal;
import com.rincoltech.bms.lending.insights.internal.MorningBook.Running;
import com.rincoltech.bms.lending.products.ScheduleCalculator;
import com.rincoltech.bms.lending.products.ScheduleCalculator.Item;
import com.rincoltech.bms.lending.products.ScheduleCalculator.Terms;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;
import java.util.UUID;

/**
 * A made-up loan book: loans with the schedule the product rules give them ({@link ScheduleCalculator}) and dated payments, each
 * taken by the oldest instalment first, as the servicing code does. {@link #morning} is what {@link MorningFiguresService} answers
 * for it; {@code MorningBriefIT} builds the same books through the real services and reads the same words back.
 */
public final class MadeUpBook {

    /** How a loan is paid back. */
    public enum Pattern {
        ONCE,
        MONTHLY,
        WEEKLY
    }

    /** Money paid on a loan on a day. */
    public record Paid(LocalDate on, long minor) {}

    /** A loan paid out; {@code rateBp} is the flat rate of a month (of a week for a weekly loan). */
    public record Lent(
            int borrower, long principal, int rateBp, Pattern pattern, int count, LocalDate on, List<Paid> paid) {

        public Terms terms() {
            return new Terms(
                    "flat",
                    rateBp,
                    pattern == Pattern.WEEKLY ? "per_week" : "per_month",
                    pattern == Pattern.WEEKLY ? "week" : "month",
                    count,
                    pattern == Pattern.ONCE ? "bullet" : "instalments",
                    pattern == Pattern.ONCE ? null : pattern == Pattern.WEEKLY ? "weekly" : "monthly");
        }

        public List<Item> schedule() {
            return ScheduleCalculator.schedule(terms(), principal, 0, on);
        }

        /** This loan with its first {@code n} instalments each paid on its own day. */
        public Lent paidOnTime(int n) {
            List<Paid> all = new ArrayList<>(paid);
            schedule().stream().limit(n).forEach(i -> all.add(new Paid(i.dueDate(), i.totalMinor())));
            return new Lent(borrower, principal, rateBp, pattern, count, on, all);
        }

        public Lent and(LocalDate day, long minor) {
            List<Paid> all = new ArrayList<>(paid);
            all.add(new Paid(day, minor));
            return new Lent(borrower, principal, rateBp, pattern, count, on, all);
        }

        /** What is unpaid of each instalment once the payments up to {@code day} are taken off, the oldest first. */
        public List<Unpaid> unpaid(LocalDate day) {
            long money = paid.stream()
                    .filter(p -> !p.on().isAfter(day))
                    .mapToLong(Paid::minor)
                    .sum();
            List<Unpaid> out = new ArrayList<>();
            for (Item i : schedule()) {
                long taken = Math.min(money, i.totalMinor());
                money -= taken;
                out.add(new Unpaid(i.dueDate(), i.totalMinor() - taken));
            }
            return out;
        }
    }

    /** What is still unpaid of one instalment. */
    public record Unpaid(LocalDate due, long minor) {}

    /** An application or an approved loan whose money has not gone out: {@code step} is submitted, appraised or approved; {@code own} when the reader sent it in; {@code sentOn} may be null. */
    public record Asked(int borrower, String step, long minor, LocalDate sentOn, boolean own) {}

    /** An investment that has ended and is not paid back. */
    public record Ended(long minor, LocalDate on) {}

    public final String name;
    public final LocalDate today;
    public final List<Lent> loans = new ArrayList<>();
    public final List<Asked> asked = new ArrayList<>();
    public long investorsMinor;
    public final List<Ended> ended = new ArrayList<>();
    /** The day the business brought its paper register in, or null: before it nothing can be compared. */
    public LocalDate broughtIn;

    public MadeUpBook(String name, LocalDate today) {
        this.name = name;
        this.today = today;
    }

    public MadeUpBook lent(Lent l) {
        loans.add(l);
        return this;
    }

    public MadeUpBook asked(int borrower, String step, long minor, int daysAgo) {
        asked.add(new Asked(borrower, step, minor, today.minusDays(daysAgo), false));
        return this;
    }

    public static Lent loan(int borrower, long principal, int rateBp, Pattern pattern, int count, LocalDate on) {
        return new Lent(borrower, principal, rateBp, pattern, count, on, List.of());
    }

    public static String borrower(int n) {
        return "Test Borrower %02d".formatted(n);
    }

    private static UUID id(int kind, int n) {
        return new UUID(kind, n + 1L);
    }

    /** The number the services give: the loans in the order they were entered. */
    private static String loanNo(int n) {
        return "LN%06d".formatted(n + 1);
    }

    static LocalDate max(LocalDate a, LocalDate b) {
        return a == null || b.isAfter(a) ? b : a;
    }

    private Running running(int n, LocalDate until) {
        long owed = 0;
        long late = 0;
        long due = 0;
        long coming = 0;
        long month = 0;
        LocalDate oldest = null;
        LocalDate last = null;
        for (Unpaid u : loans.get(n).unpaid(today)) {
            if (u.minor() == 0) {
                continue;
            }
            owed += u.minor();
            last = max(last, u.due());
            if (u.due().isBefore(today)) {
                late += u.minor();
                oldest = oldest == null ? u.due() : oldest;
                month += u.due().isBefore(today.withDayOfMonth(1)) ? 0 : u.minor();
            } else if (u.due().equals(today)) {
                due += u.minor();
            } else if (!u.due().isAfter(until)) {
                coming += u.minor();
            }
        }
        return new Running(
                id(1, n),
                loanNo(n),
                id(2, loans.get(n).borrower()),
                id(3, 0),
                owed,
                late,
                oldest,
                due,
                coming,
                month,
                last);
    }

    /** What borrowers paid from {@code from} to {@code to}, both inclusive. */
    public long moneyIn(LocalDate from, LocalDate to) {
        return loans.stream()
                .flatMap(l -> l.paid().stream())
                .filter(p -> !p.on().isBefore(from) && !p.on().isAfter(to))
                .mapToLong(Paid::minor)
                .sum();
    }

    /** What was late on a day. */
    public long lateOn(LocalDate day) {
        return loans.stream()
                .filter(l -> !l.on().isAfter(day))
                .flatMap(l -> l.unpaid(day).stream())
                .filter(u -> u.due().isBefore(day))
                .mapToLong(Unpaid::minor)
                .sum();
    }

    /** BMS has held the whole book since on or before {@code day}. */
    public boolean heldSince(LocalDate day) {
        LocalDate first = null;
        for (Lent l : loans) {
            first = first == null || l.on().isBefore(first) ? l.on() : first;
        }
        for (Asked a : asked) {
            first = a.sentOn() != null && (first == null || a.sentOn().isBefore(first)) ? a.sentOn() : first;
        }
        return first != null && !first.isAfter(day) && (broughtIn == null || !broughtIn.isAfter(day));
    }

    /** The applications at a step, first sent in first and those without a date last. */
    public List<Asked> at(String step) {
        return asked.stream()
                .filter(a -> a.step().equals(step))
                .sorted(java.util.Comparator.comparing(
                        Asked::sentOn, java.util.Comparator.nullsLast(java.util.Comparator.naturalOrder())))
                .toList();
    }

    private MorningFigures.Loan loan(Asked a, boolean names) {
        return new MorningFigures.Loan(
                id(4, asked.indexOf(a)),
                loanNo(loans.size() + asked.indexOf(a)),
                names ? borrower(a.borrower()) : null,
                a.minor(),
                0,
                a.sentOn(),
                names);
    }

    private Waiting waiting(String step, boolean names) {
        List<Asked> at = at(step);
        return new Waiting(
                at.size(),
                at.stream().mapToLong(Asked::minor).sum(),
                at.isEmpty() ? null : loan(at.getFirst(), names),
                at.stream()
                        .filter(a -> names && !a.own())
                        .findFirst()
                        .map(a -> loan(a, names))
                        .orElse(null));
    }

    /** What was late on each loan and for how many days, on a day. */
    public long[] late(Lent l, LocalDate day) {
        List<Unpaid> late = l.on().isAfter(day)
                ? List.of()
                : l.unpaid(day).stream()
                        .filter(u -> u.minor() > 0 && u.due().isBefore(day))
                        .toList();
        return new long[] {
            late.stream().mapToLong(Unpaid::minor).sum(),
            late.isEmpty()
                    ? 0
                    : java.time.temporal.ChronoUnit.DAYS.between(late.getFirst().due(), day)
        };
    }

    /**
     * On a loan more than 90 days late: money paid yesterday or today, or an instalment missed since the day before yesterday, or not
     * yet past 90 days then.
     */
    public boolean oldDebtsChanged() {
        return loans.stream().anyMatch(l -> {
            long[] now = late(l, today);
            long[] then = late(l, today.minusDays(2));
            boolean paid = l.paid().stream().anyMatch(p -> !p.on().isBefore(today.minusDays(1)));
            boolean missed = l.schedule().stream()
                    .anyMatch(i -> !i.dueDate().isBefore(today.minusDays(2))
                            && i.dueDate().isBefore(today));
            return now[1] > 90 && (paid || missed || then[1] <= 90);
        });
    }

    /** @param names the reader may read members and loans, and approve the applications of others */
    public Morning morning(boolean names) {
        LocalDate until = today.plusDays(MorningFigures.COMING_DAYS);
        List<Running> rows = new ArrayList<>();
        TreeMap<LocalDate, long[]> days = new TreeMap<>();
        for (int n = 0; n < loans.size(); n++) {
            Running r = running(n, until);
            if (r.owedMinor() > 0) {
                rows.add(r);
            }
            for (Unpaid u : loans.get(n).unpaid(today)) {
                if (u.minor() > 0 && u.due().isAfter(today) && !u.due().isAfter(until)) {
                    days.computeIfAbsent(u.due(), k -> new long[1])[0] += u.minor();
                }
            }
        }
        MorningBook.Reader called = new MorningBook.Reader() {
            @Override
            public String name(Running r) {
                return names ? borrower((int) (r.memberId().getLeastSignificantBits() - 1)) : null;
            }

            @Override
            public boolean opens(Running r) {
                return names;
            }
        };
        LocalDate monthAgo = today.minusMonths(1);
        boolean arrearsThen = heldSince(monthAgo);
        LocalDate[] d = MorningBook.sameDays(today);
        if (d != null && !heldSince(d[2])) {
            d = null;
        }
        return new Morning(
                today,
                "UGX",
                Coverage.EVERYTHING,
                rows.size(),
                MorningBook.sum(rows, Running::owedMinor),
                MorningBook.late(
                        rows, today, called, arrearsThen ? monthAgo : null, arrearsThen ? lateOn(monthAgo) : 0),
                MorningBook.late(
                        rows.stream()
                                .filter(l -> !MorningBook.veryLate(l, today))
                                .toList(),
                        today,
                        called,
                        null,
                        0),
                oldDebtsChanged(),
                MorningBook.dueToday(rows, today, called),
                MorningBook.coming(
                        rows,
                        days.entrySet().stream()
                                .map(e -> new DayTotal(e.getKey(), e.getValue()[0], 1))
                                .toList(),
                        until),
                waiting("approved", names),
                new MorningFigures.Ended(
                        ended.size(),
                        ended.stream().mapToLong(Ended::minor).sum(),
                        ended.stream().map(Ended::on).min(LocalDate::compareTo).orElse(null)),
                investorsMinor,
                waiting("appraised", names),
                waiting("submitted", names),
                MorningBook.ending(rows, today, called),
                d == null
                        ? null
                        : new SameDays(
                                d[0],
                                d[1],
                                d[2],
                                d[3],
                                moneyIn(d[0], d[1]),
                                moneyIn(d[2], d[3]),
                                MorningBook.sum(rows, Running::thisMonthMinor)));
    }
}
