package com.rincoltech.bms.lending.insights.internal;

import static com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan;

import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Lent;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import com.rincoltech.bms.lending.products.ScheduleCalculator.Item;
import java.time.LocalDate;
import java.util.List;
import java.util.Random;

/**
 * Made-up businesses of every kind: one loan to sixty, paid once, monthly or weekly, borrowers who pay on time, late, in part or
 * never, dates at both ends of a month, equal amounts, and days on which nothing happens.
 */
public final class RandomBooks {

    private RandomBooks() {}

    public static MadeUpBook of(long seed) {
        Random r = new Random(seed);
        LocalDate today = LocalDate.of(2026, 1, 1).plusDays(r.nextInt(730));
        MadeUpBook b = new MadeUpBook("Made-up business " + seed, today);
        int loans = switch (r.nextInt(5)) {
            case 0 -> r.nextInt(3);
            case 1 -> 1 + r.nextInt(5);
            case 2, 3 -> 4 + r.nextInt(12);
            default -> 15 + r.nextInt(45);
        };
        long unit = new long[] {10_000, 50_000, 250_000}[r.nextInt(3)];
        // How well this business's borrowers pay: 0 all on time to 9 most of them late.
        int trouble = r.nextInt(10);
        boolean alike = r.nextInt(4) == 0;
        for (int n = 1; n <= loans; n++) {
            Pattern p = Pattern.values()[r.nextInt(3)];
            int count = p == Pattern.WEEKLY ? 4 + r.nextInt(9) : 1 + r.nextInt(6);
            long principal = unit * (alike ? 10 : 2 + r.nextInt(r.nextInt(8) == 0 ? 200 : 40));
            LocalDate on = today.minusDays(r.nextInt(4) == 0 ? 7L * r.nextInt(20) : r.nextInt(200));
            b.lent(paid(loan(n, principal, 200 + 50 * r.nextInt(16), p, count, on), today, trouble, r));
        }
        for (int n = 0; n < r.nextInt(5); n++) {
            String step = List.of("submitted", "appraised", "approved").get(r.nextInt(3));
            b.asked.add(new MadeUpBook.Asked(
                    loans + n + 1,
                    step,
                    unit * (2 + r.nextInt(40)),
                    r.nextInt(9) == 0 ? null : today.minusDays(r.nextInt(3) == 0 ? 0 : r.nextInt(12)),
                    r.nextInt(4) == 0));
        }
        b.investorsMinor = r.nextInt(5) == 0 ? unit * r.nextInt(60) : 0;
        for (int n = 0; r.nextInt(8) == 0 && n < 3; n++) {
            b.ended.add(new MadeUpBook.Ended(unit * (1 + r.nextInt(60)), today.minusDays(r.nextInt(120))));
        }
        b.broughtIn = r.nextInt(6) == 0 ? today.minusDays(r.nextInt(90)) : null;
        return b;
    }

    private static Lent paid(Lent loan, LocalDate today, int trouble, Random r) {
        int kind = r.nextInt(12);
        for (Item i : loan.schedule()) {
            boolean trips = r.nextInt(10) < trouble;
            LocalDate on = i.dueDate().plusDays(trips ? r.nextInt(40) : -r.nextInt(3));
            if (on.isAfter(today) || (trips && kind == 0)) {
                return loan;
            }
            long part = trips && kind == 1 ? i.totalMinor() / 2 : i.totalMinor();
            if (on.isBefore(loan.on())) {
                on = loan.on();
            }
            loan = loan.and(on, part);
        }
        return loan;
    }
}
