package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ActSale;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Acts;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BankedDay;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.OverLimit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerFigures;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Window2;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

/**
 * The seller rules without a database (issue #1152, ADR-195, FR-RET-136): a seller with no normal to set against (a new
 * shop with one seller, or a new seller beside sellers who sold little) is left out rather than failing the whole card,
 * and a seller in a shop of one is set against their own 8 weeks. Every figure here is fabricated.
 */
class LeakageRulesTest {

    static final UUID SHOP = UUID.fromString("00000000-0000-0000-0000-00000000a001");
    static final UUID SELLER = UUID.fromString("00000000-0000-0000-0000-00000000b001");
    static final UUID OTHER = UUID.fromString("00000000-0000-0000-0000-00000000b002");

    static final List<ActSale> NO_SALES = List.of();

    static final Window2 EMPTY = new Window2(0, 0, 0, 0, 0);

    static final Names CODES = new Names() {
        @Override
        public String shop(UUID branchId) {
            return "Shop 1";
        }

        @Override
        public String seller(UUID userId) {
            return userId.equals(SELLER) ? "Seller A" : "Seller B";
        }
    };

    static Window2 sold(int sales, long salesMinor, int discounts, long discountMinor) {
        return new Window2(sales, salesMinor, 20, discounts, discountMinor);
    }

    static LeakageRules.Input input(List<SellerFigures> sellers) {
        return input(sellers, 0, List.of(), List.of(), List.of());
    }

    static LeakageRules.Input input(
            List<SellerFigures> sellers, long salesBefore, List<Acts> voids, List<Acts> returns, List<BankedDay> days) {
        return new LeakageRules.Input(
                "UGX",
                List.of(new ShopSales(SHOP, 600_000, salesBefore)),
                List.of(),
                List.of(),
                List.of(),
                sellers,
                voids,
                returns,
                days,
                LocalDate.of(2026, 11, 20),
                List.of(),
                List.of(),
                List.of(),
                List.of(),
                List.of(),
                new OverLimit(0, 0),
                List.of(),
                List.of());
    }

    /** Every kind has something to do next: an action, with no figure, dash or word of blame in it (ADR-212). */
    @Test
    void everyKindHasANextStepThatClaimsNothing() {
        for (String kind : List.of(
                "expense_growth",
                "expense_outlier",
                "expense_small_repeats",
                "seller_discounts",
                "seller_late_voids",
                "seller_returns",
                "cash_short",
                "stock_used_rising",
                "stock_damaged_rising",
                "stock_count_short",
                "stock_below_zero",
                "credit_overdue",
                "credit_outpacing_collections",
                "credit_over_limit",
                "price_below_floor_sales",
                "price_not_raised")) {
            assertThat(LeakageRules.nextStep(kind))
                    .as(kind)
                    .startsWith("Next: ")
                    .endsWith(".")
                    .doesNotContainPattern("\\d|[\\u2012-\\u2015]|(?i)steal|theft|fraud|lazy|careless|fault");
        }
        assertThat(LeakageRules.nextStep("something_new")).isEmpty();
    }

    @Test
    void theRulesWordsAreFactsWithNoDash() {
        assertThat(LeakageRules.percent(0.256)).isEqualTo("26%");
        assertThat(LeakageRules.change(-0.12)).isEqualTo("fell 12%");
        assertThat(LeakageRules.change(0.001)).isEqualTo("stayed level");
        assertThat(LeakageRules.times(900_000, 100_000)).isEqualTo("9 times");
        assertThat(LeakageRules.severity(600_000, 10_000_000)).isEqualTo("high");
        assertThat(LeakageRules.severity(150_000, 10_000_000)).isEqualTo("medium");
        assertThat(LeakageRules.severity(30_000, 10_000_000)).isEqualTo("low");
        assertThat(LeakageWeekly.countWords(1)).isEqualTo("1 thing");
        assertThat(LeakageWeekly.countWords(4)).isEqualTo("4 things");
    }

    @Test
    void aNewShopWithOneSellerFindsNothingAndDoesNotFail() {
        SellerFigures only = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 4, 100_000), EMPTY);
        assertThatCode(() -> LeakageRules.findings(input(List.of(only)))).doesNotThrowAnyException();
        assertThat(LeakageRules.findings(input(List.of(only)))).isEmpty();
    }

    @Test
    void aNewSellerBesideSellersWhoSoldLittleFindsNothingAndDoesNotFail() {
        SellerFigures fresh = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 4, 100_000), EMPTY);
        SellerFigures quiet = new SellerFigures(SHOP, OTHER, sold(3, 50_000, 0, 0), EMPTY);
        assertThatCode(() -> LeakageRules.findings(input(List.of(fresh, quiet))))
                .doesNotThrowAnyException();
        assertThat(LeakageRules.findings(input(List.of(fresh, quiet)))).isEmpty();
    }

    @Test
    void aSellerInAShopOfOneIsSetAgainstTheirOwnWeeksBefore() {
        SellerFigures only =
                new SellerFigures(SHOP, SELLER, sold(12, 600_000, 4, 120_000), sold(30, 1_000_000, 2, 50_000));
        List<Draft> found = LeakageRules.findings(input(List.of(only)));
        assertThat(found).extracting(Draft::kind).containsExactly("seller_discounts");
        assertThat(found.get(0).impactMinor()).isEqualTo(90_000);
        assertThat(found.get(0).words().apply(CODES))
                .isEqualTo("Shop 1: Seller A took UGX 120,000 off the usual prices on 4 lines of their own sales in the"
                        + " last 4 weeks, 20% of those sales of UGX 30,000 a day; their own usual was 5%.");
    }

    /** Issue #1382: a cancelled sale and a return are told of the person who recorded them, against their own usual. */
    @Test
    void aCancelledSaleAndAReturnAreToldOfWhoRecordedThem() {
        UUID sale = UUID.fromString("00000000-0000-0000-0000-00000000c001");
        List<Acts> voids =
                List.of(new Acts(SHOP, SELLER, 5, 200_000, 100_000, 20, 56, List.of(new ActSale(sale, "S-0001"))));
        List<Acts> back = List.of(new Acts(SHOP, SELLER, 5, 200_000, 50_000, 12, 28, NO_SALES));
        List<Draft> found = LeakageRules.findings(input(List.of(), 1_200_000, voids, back, List.of()));
        assertThat(found).extracting(Draft::sellerId).containsExactly(SELLER, SELLER);
        assertThat(found).extracting(Draft::impactMinor).containsExactly(150_000L, 150_000L);
        assertThat(found)
                .extracting(d -> d.words().apply(CODES))
                .containsExactly(
                        "Shop 1: Seller A cancelled 5 sales more than 30 minutes after the sale in the last 4 weeks, worth"
                                + " UGX 50,000 a week on average; before that it was UGX 12,500 a week.",
                        // Their first record is 4 weeks before the last 4: 50,000 over those, not over 8 weeks.
                        "Shop 1: Seller A recorded 5 returns in the last 4 weeks, worth UGX 50,000 a week on average; before"
                                + " that it was UGX 12,500 a week.");
        assertThat(found.getFirst().opens().getFirst().link()).isEqualTo("/staff/retail/sales/" + sale);
        assertThat(found.getFirst().opens().getFirst().label().apply(CODES)).isEqualTo("sale S-0001");
        // Their usual, too few, and someone with too few days of their own there: nobody is named.
        for (Acts quiet : List.of(
                new Acts(SHOP, SELLER, 5, 200_000, 250_000, 20, 56, NO_SALES),
                new Acts(SHOP, SELLER, 2, 200_000, 0, 20, 56, NO_SALES),
                new Acts(SHOP, SELLER, 5, 200_000, 0, 0, 0, NO_SALES),
                new Acts(SHOP, SELLER, 5, 200_000, 0, LeakageRules.PERSON_FEWEST_DAYS - 1, 56, NO_SALES))) {
            assertThat(LeakageRules.findings(input(List.of(), 1_200_000, List.of(quiet), List.of(quiet), List.of())))
                    .isEmpty();
        }
        assertThat(LeakageRules.findings(input(List.of(), 0, voids, back, List.of())))
                .isEmpty();
    }

    /** A new person beside sellers with a history is not set against them (issue #1382). */
    @Test
    void aNewSellerIsNotNamedForPricesEither() {
        SellerFigures fresh = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 4, 120_000), EMPTY);
        SellerFigures old = new SellerFigures(SHOP, OTHER, sold(12, 600_000, 0, 0), sold(30, 1_000_000, 0, 0));
        assertThat(LeakageRules.findings(input(List.of(fresh, old)))).isEmpty();
    }

    @Test
    void aMarginIsWordedWithoutASign() {
        assertThat(LeakageRules.margin(0.35)).isEqualTo("35%");
        // Sold for 100,000 what cost 120,000: 20,000 of the 120,000 is lost, 17% of the cost and not 20%.
        assertThat(LeakageRules.margin((100_000.0 - 120_000) / 100_000)).isEqualTo("17% below cost");
        assertThat(LeakageRules.margin((50_000.0 - 120_000) / 50_000)).isEqualTo("58% below cost");
        assertThat(LeakageRules.margin(0)).isEqualTo("0%");
        assertThat(LeakageRules.margin(-0.004)).isEqualTo("0%");
        assertThat(LeakageRules.margin((1_000_000.0 - 1_006_000) / 1_000_000)).isEqualTo("1% below cost");
        // Never a hundred percent or more, however little it sold for.
        for (long sold = 1; sold < 120_000; sold = sold * 3 + 1) {
            long shown = Math.round((120_000.0 - sold) / 120_000 * 100);
            assertThat(LeakageRules.margin((sold - 120_000.0) / sold))
                    .isEqualTo(shown + "%" + (shown > 0 ? " below cost" : ""));
        }
    }

    private static final LocalDate TODAY = LocalDate.of(2026, 12, 17);

    private static BankedDay day(int daysAgo, long expected, long banked) {
        return day(daysAgo, expected, banked, 0);
    }

    private static BankedDay day(int daysAgo, long expected, long banked, long withdrawn) {
        return new BankedDay(SHOP, TODAY.minusDays(daysAgo), expected, banked, false, 0, withdrawn);
    }

    private static List<Draft> cash(List<BankedDay> days) {
        return LeakageRules.findings(input(List.of(), 0, List.of(), List.of(), days));
    }

    /** Takings that rise and fall. */
    private static final long[] TAKINGS = {151_000, 98_000, 187_000, 123_000, 174_000, 86_000, 139_000, 110_000, 162_000
    };

    /** Those days, 9 to 1 days ago, each banked in full the same day but for {@code short} on the days ago named. */
    private static List<BankedDay> sameDay(long less, int... ago) {
        List<BankedDay> out = new ArrayList<>();
        for (int n = 9; n >= 1; n--) {
            int back = n;
            long took = TAKINGS[9 - n];
            out.add(day(n, took, IntStream.of(ago).anyMatch(a -> a == back) ? took - less : took));
        }
        return out;
    }

    /** Issue #1382: the shop, the days and the least amount, and never a person. */
    @Test
    void cashShortNamesTheShopAndTheDaysAndNobody() {
        List<Draft> found = cash(sameDay(30_000, 5, 6, 9));
        assertThat(found).hasSize(1);
        Draft d = found.getFirst();
        assertThat(d.kind()).isEqualTo("cash_short");
        assertThat(d.sellerId()).isNull();
        assertThat(d.impactMinor()).isEqualTo(90_000);
        assertThat(d.words().apply(CODES))
                .isEqualTo(
                        "Shop 1: at least UGX 90,000 that should be banked by now is not. Less than the day's own amount was"
                                + " banked on 3 days (8, 11 and 12 Dec). Open those days in the Cash summary to compare the cash book"
                                + " with the bank slips.");
        assertThat(d.opens())
                .extracting(LeakageRules.Open::link)
                .containsExactly(
                        "/staff/retail/cash-summary?day=2026-12-08",
                        "/staff/retail/cash-summary?day=2026-12-11",
                        "/staff/retail/cash-summary?day=2026-12-12");
        assertThat(d.opens().getFirst().label().apply(CODES)).isEqualTo("8 Dec, Shop 1");
        // One short day is told too, once it stayed short.
        assertThat(cash(sameDay(30_000, 5)).getFirst().words().apply(CODES))
                .contains("on 1 day (12 Dec). Open that day in");
        assertThat(cash(sameDay(30_000, 1))).isEmpty();
        assertThat(cash(sameDay(10_000, 5))).isEmpty();
    }

    @Test
    void aDayNeverBankedAndNeverMadeUpIsShort() {
        Draft d = cash(sameDay(TAKINGS[4], 5)).getFirst();
        assertThat(d.impactMinor()).isEqualTo(TAKINGS[4]);
        assertThat(d.words().apply(CODES)).contains("on 1 day (12 Dec)");
    }

    @Test
    void whatIsMadeUpLaterComesOffTheTotalAndOffNoDay() {
        List<BankedDay> some = sameDay(30_000, 5, 6, 9);
        some.set(6, day(3, TAKINGS[6], TAKINGS[6] + 40_000));
        assertThat(cash(some).getFirst().impactMinor()).isEqualTo(50_000);
        assertThat(cash(some).getFirst().words().apply(CODES)).contains("on 3 days (8, 11 and 12 Dec)");
        some.set(6, day(3, TAKINGS[6], TAKINGS[6] + 90_000));
        assertThat(cash(some)).isEmpty();
        // Money banked today for the days before counts today; today's own takings do not.
        List<BankedDay> today = sameDay(30_000, 5, 6, 9);
        today.add(day(0, 70_000, 90_000));
        assertThat(cash(today)).isEmpty();
        today.set(9, day(0, 70_000, 70_000));
        assertThat(cash(today).getFirst().impactMinor()).isEqualTo(90_000);
        today.set(9, day(0, 70_000, 0));
        assertThat(cash(today).getFirst().impactMinor()).isEqualTo(90_000);
    }

    @Test
    void cashDrawnFromTheBankAndBankedAgainHidesNoShortage() {
        List<BankedDay> days = sameDay(30_000, 5, 6, 9);
        days.set(6, day(3, TAKINGS[6], TAKINGS[6] + 90_000, 90_000));
        assertThat(cash(days).getFirst().impactMinor()).isEqualTo(90_000);
    }

    @Test
    void smallChangeAndImportedDaysAreNotShort() {
        assertThat(cash(sameDay(2_000, 1, 2, 3, 4, 5, 6, 7, 8, 9))).isEmpty();
        assertThat(cash(sameDay(30_000, 5, 6, 9).stream()
                        .map(d -> new BankedDay(SHOP, d.day(), d.expectedMinor(), d.bankedMinor(), true, 0, 0))
                        .toList()))
                .isEmpty();
        assertThat(cash(sameDay(30_000, 5, 6, 9).stream()
                        .map(d -> new BankedDay(SHOP, d.day(), d.expectedMinor(), d.bankedMinor(), false, 30_000, 0))
                        .toList()))
                .isEmpty();
    }

    /** The takings of the review, each banked in full the next morning. */
    @Test
    void takingsThatRiseAndFallBankedTheNextMorningAreNotShort() {
        long[] takings = {100, 80, 120, 70, 110, 90, 130, 60, 100};
        List<BankedDay> days = new ArrayList<>();
        for (int i = 0; i < takings.length; i++) {
            days.add(day(9 - i, takings[i] * 1_000, i == 0 ? 0 : takings[i - 1] * 1_000));
        }
        assertThat(cash(days)).isEmpty();
    }

    /**
     * Money that all arrives is never short: random takings, some days shut, banked up to a week late, one or more days together, by a
     * new shop or one with money waiting from before the window, and one that changes how it banks.
     */
    @Test
    void whenAllTheMoneyArrivesNothingIsShort() {
        for (int seed = 0; seed < 40_000; seed++) {
            Random random = new Random(seed);
            int count = random.nextInt(3, 100);
            int step = seed % 4 == 0 ? 50_000 : seed % 4 == 1 ? 10_000 : 100;
            long[] took = new long[count];
            for (int i = 0; i < count; i++) {
                took[i] = random.nextInt(8) == 0 ? 0 : random.nextLong(1, 600_000 / step) * step;
            }
            long[] banked = new long[count];
            int every = 1 + random.nextInt(7);
            int late = random.nextInt(8 - every + 1);
            int changes = random.nextInt(3) == 0 ? random.nextInt(count) : count;
            int next = 0;
            for (int i = 0; i < count; i++) {
                if (i == changes) {
                    every = 1 + random.nextInt(3);
                    late = random.nextInt(2);
                }
                if (i % every == 0) {
                    while (next <= i - late) {
                        banked[i] += took[next++];
                    }
                }
            }
            // The window opens on day 0, or later with money of the days before still waiting.
            int first = Math.max(0, count - 84);
            List<BankedDay> days = new ArrayList<>();
            for (int i = first; i < count; i++) {
                if (took[i] > 0 || banked[i] > 0) {
                    days.add(day(count - i, took[i], banked[i]));
                }
            }
            assertThat(LeakageRules.shortCash(days, TODAY.minusDays(83), TODAY).missingMinor())
                    .as("seed %s, every %s days, %s late, %s", seed, every, late, days)
                    .isZero();
        }
    }

    /** What is told is never more than what is really missing, and money that keeps going missing is found. */
    @Test
    void whatIsToldIsNeverMoreThanWhatIsMissing() {
        int found = 0;
        for (int seed = 0; seed < 5_000; seed++) {
            Random random = new Random(seed);
            List<BankedDay> days = new ArrayList<>();
            long gone = 0;
            int late = random.nextInt(2);
            long before = 0;
            for (int n = 60; n >= 1; n--) {
                long took = random.nextLong(300, 6_000) * 100;
                long due = late == 0 ? took : before;
                long less = random.nextInt(5) == 0 ? Math.min(due, random.nextLong(100, 500) * 100) : 0;
                gone += less;
                days.add(day(n, took, due - less));
                before = took;
            }
            long told = LeakageRules.shortCash(days, TODAY.minusDays(83), TODAY).missingMinor();
            assertThat(told).as("seed %s", seed).isLessThanOrEqualTo(gone);
            found += told > 0 ? 1 : 0;
        }
        assertThat(found).isGreaterThan(4_500);
    }
}
