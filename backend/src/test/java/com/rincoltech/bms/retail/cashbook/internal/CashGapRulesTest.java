package com.rincoltech.bms.retail.cashbook.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Day;
import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Position;
import com.rincoltech.bms.retail.purchasing.CashPurchases.Restock;
import com.rincoltech.bms.retail.reports.CashGapCauses;
import com.rincoltech.bms.retail.reports.CashGapCauses.Cause;
import com.rincoltech.bms.retail.reports.CashGapCauses.Signal;
import com.rincoltech.bms.retail.sales.CashSales.Sale;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NavigableMap;
import java.util.TreeMap;
import java.util.UUID;
import java.util.function.LongFunction;
import org.junit.jupiter.api.Test;

/**
 * Issue #1146, ADR-172 (FR-RET-123): the fixed rules of the cash book's "why", one by one, on fabricated figures. Every
 * amount and day here is invented.
 */
class CashGapRulesTest {

    static final LocalDate D = LocalDate.of(2026, 3, 10);
    static final LongFunction<String> MONEY = m -> String.format(Locale.ROOT, "UGX %,d", m);

    static Day day(LocalDate date, long takings, long expenses, long purchases, long banked, boolean historical) {
        return new Day(
                date, takings, 0, takings, purchases, 0, 0, expenses, 0, 0, 0, 0, 0, 0, 0, banked, 0, historical);
    }

    static Day day(LocalDate date, long takings, long expenses, long purchases, long banked) {
        return day(date, takings, expenses, purchases, banked, false);
    }

    static Position pos(Day d, long opening) {
        return new Position(d, opening, opening + d.movement(), 0);
    }

    static UUID id(int n) {
        return UUID.fromString(String.format("00000000-0000-4000-8000-%012d", n));
    }

    record Book(NavigableMap<LocalDate, Day> days, Map<LocalDate, Position> positions, Map<LocalDate, Long> running) {}

    /** Days given oldest first, with the positions and the unbanked running total worked out as the cash book does. */
    static Book book(long firstOpening, Day... days) {
        NavigableMap<LocalDate, Day> map = new TreeMap<>();
        Map<LocalDate, Position> positions = new TreeMap<>();
        Map<LocalDate, Long> running = new TreeMap<>();
        long opening = firstOpening;
        long unbanked = 0;
        for (Day d : days) {
            map.put(d.date(), d);
            Position p = pos(d, opening);
            positions.put(d.date(), p);
            opening = p.closingMinor();
            unbanked += d.expectedToBank() - d.bankedNet();
            running.put(d.date(), unbanked);
        }
        return new Book(map, positions, running);
    }

    static CashGapRules.Book of(Book b, LocalDate firstLive, long tolerance) {
        return CashGapRules.Book.of(firstLive, b.days(), b.positions(), b.running(), tolerance);
    }

    static List<Signal> signals(Book b, LocalDate firstLive) {
        return CashGapRules.signals(D, of(b, firstLive, 0));
    }

    static List<Cause> causes(
            Book b,
            LocalDate firstLive,
            List<CashGapRules.Expense> expenses,
            List<Restock> restocks,
            List<Sale> sales,
            List<CashGapRules.Late> late) {
        List<Signal> s = signals(b, firstLive);
        return CashGapRules.causes(
                s, new CashGapRules.Inputs(D, of(b, firstLive, 0), expenses, restocks, sales, late), MONEY);
    }

    @Test
    void aDayThatLooksRightHasNoSignalAndNoCause() {
        Book b = book(0, day(D.minusDays(1), 100_000, 0, 0, 100_000), day(D, 80_000, 0, 0, 80_000));
        assertThat(signals(b, D.minusDays(1))).isEmpty();
        assertThat(causes(b, D.minusDays(1), List.of(), List.of(), List.of(), List.of()))
                .isEmpty();
    }

    @Test
    void anOpeningBelowZeroPointsAtTheBigCashExpenseOfTheDayItWentBelowZero() {
        LocalDate went = D.minusDays(4);
        Book b = book(
                100_000,
                day(went, 50_000, 400_000, 0, 0),
                day(D.minusDays(2), 60_000, 10_000, 0, 0),
                day(D, 30_000, 0, 0, 0));
        List<Signal> s = signals(b, went);
        assertThat(s).extracting(Signal::code).contains(CashGapCauses.OPENING_BELOW_ZERO);
        Signal opening = s.getFirst();
        assertThat(opening.amountMinor()).isEqualTo(-200_000);
        assertThat(opening.since()).isEqualTo(went);

        List<Cause> c = causes(
                b,
                went,
                List.of(
                        new CashGapRules.Expense(id(1), went, 400_000, "Premises", "Rent"),
                        // smaller than the day's takings: not a cause
                        new CashGapRules.Expense(id(2), D.minusDays(2), 10_000, "Shop", "Water")),
                List.of(),
                List.of(),
                List.of());
        Cause top = c.getFirst();
        assertThat(top.code()).isEqualTo(CashGapCauses.CASH_EXPENSE_ON_SMALL_DAY);
        assertThat(top.recordKind()).isEqualTo("expense");
        assertThat(top.recordId()).isEqualTo(id(1));
        assertThat(top.signal()).isEqualTo(CashGapCauses.OPENING_BELOW_ZERO);
        assertThat(top.words())
                .isEqualTo(
                        "An expense of UGX 400,000 (Rent) on 6 Mar 2026 is saved as paid from shop cash, but the shop"
                                + " took only UGX 50,000 in cash that day. If savings or the bank paid it, change Paid from.");
        assertThat(c).extracting(Cause::recordId).doesNotContain(id(2));
    }

    @Test
    void aCashRestockLargerThanTheDaysTakingsIsACauseOfAnOpeningBelowZero() {
        LocalDate bought = D.minusDays(3);
        Book b = book(0, day(bought, 0, 0, 300_000, 0), day(D, 20_000, 0, 0, 0));
        List<Cause> c = causes(
                b,
                bought,
                List.of(),
                List.of(new Restock(id(7), "PUR-000007", bought, 300_000, bought)),
                List.of(),
                List.of());
        assertThat(c).first().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.CASH_RESTOCK_ON_SMALL_DAY);
            assertThat(x.recordKind()).isEqualTo("restock");
            assertThat(x.words())
                    .isEqualTo(
                            "Stock of UGX 300,000 bought on 7 Mar 2026 (PUR-000007) is saved as paid in cash, but the"
                                    + " shop took no cash that day. If the bank paid it, open the purchase and use Edit to"
                                    + " change how it was paid.");
        });
    }

    @Test
    void lessBankedThanExpectedPointsAtACashSaleWithTheAmountOfAMobileMoneySale() {
        Book b = book(0, day(D, 100_000, 0, 0, 65_000));
        List<Signal> s = signals(b, D);
        assertThat(s).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.BANKED_DIFFERS);
            assertThat(x.amountMinor()).isEqualTo(-35_000);
        });
        List<Cause> c = causes(
                b,
                D,
                List.of(),
                List.of(),
                List.of(
                        new Sale(id(11), "S-000011", "cash", 35_000),
                        new Sale(id(12), "S-000012", "mobile_money", 35_000),
                        new Sale(id(13), "S-000013", "cash", 20_000)),
                List.of());
        assertThat(c).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.CASH_SALE_LIKE_MOBILE_MONEY);
            assertThat(x.recordId()).isEqualTo(id(11));
            assertThat(x.words())
                    .isEqualTo(
                            "A cash sale of UGX 35,000 (S-000011) has the same amount as a mobile money sale that day"
                                    + " (S-000012). If the customer paid by mobile money, open the sale and use Edit this"
                                    + " sale to change how it was paid.");
        });
    }

    @Test
    void oneMobileMoneySaleMatchesOneCashSaleOnly() {
        Book b = book(0, day(D, 100_000, 0, 0, 30_000));
        List<Cause> c = causes(
                b,
                D,
                List.of(),
                List.of(),
                List.of(
                        new Sale(id(21), "S-000021", "cash", 10_000),
                        new Sale(id(22), "S-000022", "cash", 10_000),
                        new Sale(id(23), "S-000023", "mobile_money", 10_000)),
                List.of());
        assertThat(c).hasSize(1);
    }

    @Test
    void moreBankedThanExpectedPointsAtACashExpenseOfExactlyTheDifference() {
        // Expected 100,000 less a 40,000 expense = 60,000; 100,000 banked: the expense never left the drawer.
        Book b = book(0, day(D, 100_000, 40_000, 0, 100_000));
        List<Signal> s = signals(b, D);
        assertThat(s).singleElement().extracting(Signal::amountMinor).isEqualTo(40_000L);
        List<Cause> c = causes(
                b,
                D,
                List.of(
                        new CashGapRules.Expense(id(31), D, 40_000, "Staff", null),
                        new CashGapRules.Expense(id(32), D, 5_000, "Shop", "Tea")),
                List.of(),
                List.of(),
                List.of());
        assertThat(c).singleElement().satisfies(x -> {
            assertThat(x.recordId()).isEqualTo(id(31));
            // The shop took 100,000, far more than the expense: never "but the shop took only".
            assertThat(x.words())
                    .isEqualTo(
                            "An expense of UGX 40,000 (Staff) on 10 Mar 2026 is saved as paid from shop cash, and it is"
                                    + " exactly the UGX 40,000 banked above what was expected. If savings or the bank paid it,"
                                    + " change Paid from.");
        });
    }

    @Test
    void unbankedCashGrowingForThreeDaysOrMoreAsksForTheBanking() {
        LocalDate banked = D.minusDays(5);
        Book b = book(
                0,
                day(banked, 50_000, 0, 0, 50_000),
                day(D.minusDays(3), 40_000, 0, 0, 0),
                day(D.minusDays(1), 30_000, 0, 0, 0),
                day(D, 20_000, 0, 0, 0));
        List<Signal> s = signals(b, banked);
        assertThat(s).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.UNBANKED_GROWING);
            assertThat(x.amountMinor()).isEqualTo(90_000);
            assertThat(x.days()).isEqualTo(5);
        });
        List<Cause> c = causes(b, banked, List.of(), List.of(), List.of(), List.of());
        assertThat(c).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.BANKING_NOT_RECORDED);
            assertThat(x.recordId()).isNull();
            assertThat(x.businessDate()).isEqualTo(banked);
            assertThat(x.words())
                    .isEqualTo("By 10 Mar 2026 nothing had been banked for 5 days, since 5 Mar 2026, and UGX 90,000 was"
                            + " waiting. If it was banked, record the banking.");
        });
    }

    @Test
    void aShopThatNeverBankedSaysSoOfItsLiveDaysOnly() {
        Book b = book(0, day(D.minusDays(4), 50_000, 0, 0, 0), day(D, 20_000, 0, 0, 0));
        List<Cause> c = causes(b, D.minusDays(4), List.of(), List.of(), List.of(), List.of());
        assertThat(c).singleElement().satisfies(x -> {
            assertThat(x.businessDate()).isNull();
            assertThat(x.words())
                    .isEqualTo(
                            "From 6 Mar 2026 to 10 Mar 2026 nothing was banked, and UGX 70,000 was waiting. If it was"
                                    + " banked, record the banking.");
        });
    }

    private static void told(LocalDate live, LocalDate asked, int days, String words, Day... read) {
        CashGapRules.Book b = of(book(0, read), live, 0);
        List<Signal> found = CashGapRules.signals(asked, b);
        assertThat(found).singleElement().satisfies(x -> assertThat(x.days()).isEqualTo(days));
        assertThat(CashGapRules.causes(
                        found, new CashGapRules.Inputs(asked, b, List.of(), List.of(), List.of(), List.of()), MONEY))
                .singleElement()
                .satisfies(x -> assertThat(x.words()).isEqualTo(words));
    }

    /** A banking imported from the history changes no signal and is never denied (review of pull request #1381). */
    @Test
    void anImportedBankingIsNamedAndNeverDenied() {
        LocalDate live = LocalDate.of(2027, 1, 1);
        // Banked on 31 December in the imported history, live from 1 January, asked about on 3 January.
        told(
                live,
                live.plusDays(2),
                3,
                "By 3 Jan 2027 nothing had been banked for 3 days, since 31 Dec 2026, and UGX 70,000 was waiting. If it"
                        + " was banked, record the banking.",
                day(live.minusDays(1), 80_000, 0, 0, 80_000, true),
                day(live, 50_000, 0, 0, 0),
                day(live.plusDays(2), 20_000, 0, 0, 0));
        // Imported onto a day after the first live one.
        told(
                live,
                live.plusDays(4),
                1,
                "By 5 Jan 2027 nothing had been banked for 1 day, since 4 Jan 2027, and UGX 70,000 was waiting. If it"
                        + " was banked, record the banking.",
                day(live, 50_000, 0, 0, 0),
                day(live.plusDays(3), 10_000, 0, 0, 10_000, true),
                day(live.plusDays(4), 20_000, 0, 0, 0));
    }

    @Test
    void aBankingTwoDaysAgoIsNotUnbankedGrowing() {
        Book b = book(0, day(D.minusDays(2), 50_000, 0, 0, 50_000), day(D, 20_000, 0, 0, 0));
        assertThat(signals(b, D.minusDays(2))).isEmpty();
    }

    @Test
    void aRecordEnteredAfterItsDayIsACause() {
        Book b = book(0, day(D, 100_000, 0, 0, 60_000));
        List<Cause> c = causes(
                b,
                D,
                List.of(),
                List.of(),
                List.of(),
                List.of(new CashGapRules.Late("savings", id(41), D, 40_000, D.plusDays(2))));
        assertThat(c).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.ENTERED_LATE);
            assertThat(x.enteredOn()).isEqualTo(D.plusDays(2));
            assertThat(x.words())
                    .isEqualTo("Savings of UGX 40,000 for 10 Mar 2026 was entered on 12 Mar 2026, after the day. Check"
                            + " that it belongs to that day.");
        });
    }

    @Test
    void anImportedDayHasNoSignal() {
        Book b = book(-50_000, day(D, 0, 0, 0, 0, true));
        assertThat(signals(b, null)).isEmpty();
    }

    @Test
    void atMostFiveCausesMostLikelyFirst() {
        LocalDate went = D.minusDays(1);
        Book b = book(0, day(went, 0, 600_000, 0, 0), day(D, 0, 0, 0, 0));
        List<CashGapRules.Expense> many = new ArrayList<>();
        for (int i = 1; i <= 8; i++) {
            many.add(new CashGapRules.Expense(id(100 + i), went, 10_000L * i, "Shop", "Item " + i));
        }
        List<Cause> c = causes(b, went, many, List.of(), List.of(), List.of());
        assertThat(c).hasSize(CashGapCauses.MAX_CAUSES);
        assertThat(c).extracting(Cause::amountMinor).containsExactly(80_000L, 70_000L, 60_000L, 50_000L, 40_000L);
    }

    @Test
    void aCatchUpBankingOfEarlierDaysCashIsNotASurplus() {
        // Nothing banked on the two days before; today banks their 90,000 with today's 30,000.
        Book b = book(
                0,
                day(D.minusDays(2), 50_000, 0, 0, 0),
                day(D.minusDays(1), 40_000, 0, 0, 0),
                day(D, 30_000, 0, 0, 120_000));
        assertThat(signals(b, D.minusDays(2))).isEmpty();
        assertThat(causes(
                        b,
                        D.minusDays(2),
                        List.of(new CashGapRules.Expense(id(51), D, 90_000, "Shop", "Item")),
                        List.of(),
                        List.of(),
                        List.of()))
                .isEmpty();
        // Banked more than every day's cash together: the part no earlier day explains is still a surplus.
        Book more = book(
                0,
                day(D.minusDays(2), 50_000, 0, 0, 0),
                day(D.minusDays(1), 40_000, 0, 0, 0),
                day(D, 30_000, 0, 0, 150_000));
        assertThat(signals(more, D.minusDays(2))).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo(CashGapCauses.BANKED_DIFFERS);
            assertThat(x.amountMinor()).isEqualTo(120_000);
        });
    }

    @Test
    void aCashSaleBiggerThanTheGapIsNoCauseThoughAMobileMoneySaleMatchesIt() {
        // Banked 10,000 less than expected; a 35,000 cash sale cannot explain it.
        Book b = book(0, day(D, 100_000, 0, 0, 90_000));
        List<Cause> c = causes(
                b,
                D,
                List.of(),
                List.of(),
                List.of(
                        new Sale(id(61), "S-000061", "cash", 35_000),
                        new Sale(id(62), "S-000062", "mobile_money", 35_000)),
                List.of());
        assertThat(c).isEmpty();
    }

    @Test
    void onlyRecordsThatTakeCashOutAndAreMoreThanADayLateAreCauses() {
        Book b = book(0, day(D, 100_000, 0, 0, 60_000));
        List<Cause> c = causes(
                b,
                D,
                List.of(),
                List.of(),
                List.of(),
                List.of(
                        // A withdrawal brings cash in: never a cause.
                        new CashGapRules.Late("withdrawal", id(71), D, 40_000, D.plusDays(5)),
                        // Entered the next morning: not late.
                        new CashGapRules.Late("expense", id(72), D, 40_000, D.plusDays(1)),
                        new CashGapRules.Late("restock", id(73), D, 40_000, D.plusDays(3))));
        assertThat(c).singleElement().satisfies(x -> {
            assertThat(x.recordId()).isEqualTo(id(73));
            assertThat(x.words())
                    .isEqualTo("A cash restock of UGX 40,000 for 10 Mar 2026 was entered on 13 Mar 2026, after"
                            + " the day. Check that it belongs to that day.");
        });
    }

    @Test
    void unbankedCashWithinTheToleranceIsNotGrowing() {
        LocalDate banked = D.minusDays(5);
        Book b = book(0, day(banked, 50_000, 0, 0, 50_000), day(D.minusDays(1), 300, 0, 0, 0), day(D, 200, 0, 0, 0));
        assertThat(CashGapRules.signals(D, of(b, banked, 1_000))).isEmpty();
        assertThat(CashGapRules.signals(D, of(b, banked, 0)))
                .extracting(Signal::code)
                .containsExactly(CashGapCauses.UNBANKED_GROWING);
    }

    @Test
    void theRunBelowZeroIsLookedForOverTheLast31DaysOnly() {
        Day[] days = new Day[40];
        LocalDate first = D.minusDays(40);
        days[0] = day(first, 0, 100_000, 0, 0);
        for (int i = 1; i < 40; i++) {
            days[i] = day(first.plusDays(i), 1_000, 0, 0, 0);
        }
        Book b = book(50_000, days);
        Signal opening = CashGapRules.signals(D, of(b, first, 0)).getFirst();
        assertThat(opening.code()).isEqualTo(CashGapCauses.OPENING_BELOW_ZERO);
        assertThat(opening.since()).isNull();
    }
}
