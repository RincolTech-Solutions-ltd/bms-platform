package com.rincoltech.bms.lending.insights.internal;

import static com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan;

import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import java.time.LocalDate;
import java.util.List;

/**
 * Ten made-up lending businesses on the morning of Tuesday 22 December 2026, and one of them the day before, for the sample briefs of issue #1377. The unit
 * test writes their briefs from the figures; the integration test builds the same books through the real services and must read
 * the same words.
 */
public final class MorningSamples {

    public static final LocalDate TODAY = LocalDate.of(2026, 12, 22);

    private MorningSamples() {}

    private static LocalDate day(int month, int day) {
        return LocalDate.of(2026, month, day);
    }

    public static List<MadeUpBook> all() {
        return List.of(
                steady(),
                tiny(),
                quiet(),
                bad(),
                moreOutThanIn(),
                oldDebts(),
                market(),
                bigLoanEnding(),
                goodMonth(),
                starting(),
                oldDebtsOnMonday());
    }

    /** A usual morning: one borrower holds most of what is late, some payments today, an application waiting. */
    static MadeUpBook steady() {
        return new MadeUpBook("A usual morning", TODAY)
                .lent(loan(1, 3_000_000, 500, Pattern.MONTHLY, 6, day(9, 10)).paidOnTime(2))
                .lent(loan(2, 600_000, 500, Pattern.MONTHLY, 3, day(10, 22)).paidOnTime(1))
                .lent(loan(3, 900_000, 500, Pattern.MONTHLY, 4, day(9, 22)).paidOnTime(2))
                .lent(loan(4, 1_200_000, 500, Pattern.MONTHLY, 6, day(11, 14)))
                .lent(loan(5, 2_000_000, 500, Pattern.MONTHLY, 5, day(10, 5)).paidOnTime(2))
                .lent(loan(6, 1_500_000, 500, Pattern.MONTHLY, 6, day(12, 2)))
                .asked(7, "appraised", 1_000_000, 6)
                .asked(8, "appraised", 400_000, 2);
    }

    /** Two small loans. */
    static MadeUpBook tiny() {
        return new MadeUpBook("A tiny lender with two loans", TODAY)
                .lent(loan(1, 100_000, 1000, Pattern.ONCE, 1, day(11, 22)))
                .lent(loan(2, 150_000, 1000, Pattern.ONCE, 1, day(12, 12)));
    }

    /** Everyone has paid and nothing is due for two days. */
    static MadeUpBook quiet() {
        return new MadeUpBook("A quiet day", TODAY)
                .lent(loan(1, 1_200_000, 500, Pattern.MONTHLY, 6, day(10, 24)).paidOnTime(1))
                .lent(loan(2, 2_400_000, 500, Pattern.MONTHLY, 6, day(11, 5)).paidOnTime(1))
                .lent(loan(3, 1_800_000, 500, Pattern.MONTHLY, 6, day(11, 12)).paidOnTime(1))
                .lent(loan(4, 3_000_000, 500, Pattern.MONTHLY, 6, day(12, 9)));
    }

    /** Many loans fall behind at once, less money comes in than last month, and loans are promised. */
    static MadeUpBook bad() {
        MadeUpBook b = new MadeUpBook("A bad day", TODAY);
        for (int n = 1; n <= 8; n++) {
            b.lent(loan(n, 1_000_000 + 250_000L * n, 600, Pattern.MONTHLY, 4, day(10, 1 + 2 * n))
                    .paidOnTime(1));
        }
        b.loans.set(0, b.loans.getFirst().and(day(12, 8), 150_000));
        b.lent(loan(9, 1_200_000, 600, Pattern.MONTHLY, 4, day(10, 21)).paidOnTime(1));
        b.lent(loan(10, 900_000, 600, Pattern.MONTHLY, 4, day(10, 21)).paidOnTime(1));
        return b.asked(11, "approved", 4_000_000, 9).asked(12, "approved", 2_500_000, 5);
    }

    /** Good borrowers, but more is promised out than is due in. */
    static MadeUpBook moreOutThanIn() {
        MadeUpBook b = new MadeUpBook("More to pay out than is coming in", TODAY)
                .lent(loan(1, 2_000_000, 400, Pattern.MONTHLY, 6, day(11, 26)))
                .lent(loan(2, 5_000_000, 400, Pattern.MONTHLY, 10, day(12, 4)))
                .lent(loan(3, 4_000_000, 400, Pattern.MONTHLY, 8, day(12, 10)))
                .asked(4, "approved", 3_000_000, 4)
                .asked(5, "submitted", 800_000, 1);
        b.investorsMinor = 5_600_000;
        b.ended.add(new MadeUpBook.Ended(2_240_000, day(12, 15)));
        return b;
    }

    /** Most of what is late has been late for months. */
    static MadeUpBook oldDebts() {
        return oldDebts("Old debts, on a Tuesday", TODAY);
    }

    /** The same business the day before: old debts on which nothing changed are told on Mondays. */
    static MadeUpBook oldDebtsOnMonday() {
        return oldDebts("Old debts, on a Monday", TODAY.minusDays(1));
    }

    private static MadeUpBook oldDebts(String name, LocalDate today) {
        MadeUpBook b = new MadeUpBook(name, today);
        for (int n = 1; n <= 4; n++) {
            b.lent(loan(n, 700_000 + 50_000L * n, 1000, Pattern.ONCE, 2, day(6, 3 + 5 * n)));
        }
        return b.lent(loan(5, 1_000_000, 500, Pattern.MONTHLY, 6, day(11, 10)))
                .lent(loan(6, 3_000_000, 500, Pattern.MONTHLY, 6, day(11, 16)).paidOnTime(1))
                .lent(loan(7, 2_500_000, 500, Pattern.MONTHLY, 6, day(11, 28)));
    }

    /** Small weekly loans, most of them due on Tuesdays. */
    static MadeUpBook market() {
        MadeUpBook b = new MadeUpBook("Weekly loans to market sellers", TODAY);
        for (int n = 1; n <= 9; n++) {
            b.lent(loan(n, 200_000 + 40_000L * (n % 4), 250, Pattern.WEEKLY, 10, day(11, 10))
                    .paidOnTime(n % 4 == 0 ? 4 : 5));
        }
        return b.lent(loan(10, 300_000, 250, Pattern.WEEKLY, 8, day(12, 4)).paidOnTime(2))
                .lent(loan(11, 240_000, 250, Pattern.WEEKLY, 8, day(12, 14)).and(day(12, 21), 10_000));
    }

    /** One large loan, paid back in one payment, ends on Tuesday. */
    static MadeUpBook bigLoanEnding() {
        return new MadeUpBook("A big loan about to end", TODAY)
                .lent(loan(1, 8_000_000, 800, Pattern.ONCE, 3, day(9, 29)))
                .lent(loan(2, 3_000_000, 500, Pattern.MONTHLY, 6, day(10, 12)).paidOnTime(2))
                .lent(loan(3, 4_000_000, 500, Pattern.MONTHLY, 8, day(11, 3)).paidOnTime(1))
                .lent(loan(4, 1_000_000, 500, Pattern.MONTHLY, 5, day(9, 18)).paidOnTime(3));
    }

    /** Nothing to do, and a better month than the last. */
    static MadeUpBook goodMonth() {
        return new MadeUpBook("A good month", TODAY)
                .lent(loan(1, 2_000_000, 500, Pattern.MONTHLY, 6, day(10, 8)).paidOnTime(2))
                .lent(loan(2, 3_000_000, 500, Pattern.MONTHLY, 6, day(11, 3)).paidOnTime(1))
                .lent(loan(3, 1_500_000, 500, Pattern.MONTHLY, 6, day(11, 15)).paidOnTime(1));
    }

    /** No loan paid out yet. */
    static MadeUpBook starting() {
        return new MadeUpBook("Just starting", TODAY)
                .asked(1, "submitted", 500_000, 3)
                .asked(2, "submitted", 300_000, 1);
    }
}
