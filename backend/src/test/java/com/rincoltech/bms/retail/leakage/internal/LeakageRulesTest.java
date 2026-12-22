package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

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
import java.util.UUID;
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
        List<Acts> many = List.of(new Acts(SHOP, SELLER, 5, 200_000, 100_000));
        List<Draft> found = LeakageRules.findings(input(List.of(), 1_200_000, many, many, List.of()));
        assertThat(found).extracting(Draft::sellerId).containsExactly(SELLER, SELLER);
        assertThat(found).extracting(Draft::impactMinor).containsExactly(150_000L, 150_000L);
        assertThat(found)
                .extracting(d -> d.words().apply(CODES))
                .containsExactly(
                        "Shop 1: Seller A cancelled 5 sales worth UGX 200,000 more than 30 minutes after the sale in the"
                                + " last 4 weeks, against UGX 100,000 in the 8 weeks before.",
                        "Shop 1: Seller A recorded 5 returns worth UGX 200,000 in the last 4 weeks, against UGX 100,000"
                                + " in the 8 weeks before.");
        // Their usual, too few, and a shop with nothing sold before: quiet.
        for (Acts quiet : List.of(new Acts(SHOP, SELLER, 5, 200_000, 250_000), new Acts(SHOP, SELLER, 2, 200_000, 0))) {
            assertThat(LeakageRules.findings(input(List.of(), 1_200_000, List.of(quiet), List.of(quiet), List.of())))
                    .isEmpty();
        }
        assertThat(LeakageRules.findings(input(List.of(), 0, many, many, List.of())))
                .isEmpty();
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

    private static final LocalDate MON = LocalDate.of(2026, 11, 30);

    private static BankedDay day(int n, long expected, long banked) {
        return day(n, expected, banked, 0);
    }

    private static BankedDay day(int n, long expected, long banked, long withdrawn) {
        return new BankedDay(SHOP, MON.plusDays(n), expected, banked, false, 0, withdrawn);
    }

    private static List<Draft> cash(BankedDay... days) {
        return LeakageRules.findings(input(List.of(), 0, List.of(), List.of(), List.of(days)));
    }

    private static final BankedDay[] THREE = {day(0, 100_000, 70_000), day(1, 100_000, 70_000), day(2, 100_000, 70_000)
    };

    private static List<Draft> cashThen(BankedDay... more) {
        List<BankedDay> all = new ArrayList<>(List.of(THREE));
        all.addAll(List.of(more));
        return cash(all.toArray(BankedDay[]::new));
    }

    /** Issue #1382: the shop, the days and the amounts, and never a person. */
    @Test
    void cashShortNamesTheShopAndTheDaysAndNobody() {
        List<Draft> found = cash(THREE);
        assertThat(found).hasSize(1);
        Draft d = found.getFirst();
        assertThat(d.kind()).isEqualTo("cash_short");
        assertThat(d.sellerId()).isNull();
        assertThat(d.impactMinor()).isEqualTo(90_000);
        assertThat(d.days()).containsExactly(MON, MON.plusDays(1), MON.plusDays(2));
        assertThat(d.words().apply(CODES))
                .isEqualTo("Shop 1: the cash banked was UGX 90,000 less than the cash book expected, on 3 days"
                        + " (30 Nov, 1 and 2 Dec). Open those days to see who sold.");
    }

    @Test
    void whatALaterDayMakesUpComesOffTheTotalAndOffNoDay() {
        Draft d = cashThen(day(3, 100_000, 130_000)).getFirst();
        assertThat(d.impactMinor()).isEqualTo(60_000);
        assertThat(d.words().apply(CODES))
                .isEqualTo("Shop 1: the cash banked was UGX 90,000 less than the cash book expected, on 3 days"
                        + " (30 Nov, 1 and 2 Dec). Later days came to UGX 30,000 more than expected; at most UGX 60,000 is"
                        + " still missing. Open those days to see who sold.");
        // All of it made up, or all but small change: nothing to tell, and the count starts again.
        assertThat(cashThen(day(3, 100_000, 190_000))).isEmpty();
        assertThat(cashThen(day(3, 100_000, 180_000))).isEmpty();
        assertThat(cashThen(day(3, 100_000, 190_000), day(4, 100_000, 50_000))).isEmpty();
        // Banked ahead of time makes up nothing later.
        assertThat(cash(day(-1, 100_000, 190_000), THREE[0], THREE[1], THREE[2]))
                .hasSize(1);
    }

    @Test
    void cashDrawnFromTheBankAndBankedAgainHidesNoShortage() {
        Draft d = cashThen(day(3, 100_000, 100_000, 90_000), day(4, 100_000, 190_000))
                .getFirst();
        assertThat(d.impactMinor()).isEqualTo(90_000);
        assertThat(d.words().apply(CODES)).doesNotContain("Later days");
        Draft some = cashThen(day(3, 100_000, 220_000, 90_000)).getFirst();
        assertThat(some.words().apply(CODES))
                .contains("Later days came to UGX 30,000 more than expected, cash drawn from the bank not counted; at"
                        + " most UGX 60,000 is still missing.");
    }

    /** A shop that banks once a week made up its waiting days: the short ones are still told. */
    @Test
    void aDayWithNothingBankedIsWaitingAndNotShort() {
        assertThat(cash(day(0, 100_000, 0), day(1, 100_000, 0), day(2, 100_000, 0)))
                .isEmpty();
        Draft d = cashThen(day(3, 100_000, 0), day(4, 100_000, 0), day(5, 100_000, 300_000))
                .getFirst();
        assertThat(d.impactMinor()).isEqualTo(90_000);
    }

    /** Each day's money banked the next morning, under that morning's date. */
    @Test
    void aShopThatBanksTheDayBeforesMoneyIsNotShort() {
        assertThat(cash(
                        day(0, 100_000, 0),
                        day(1, 130_000, 100_000),
                        day(2, 160_000, 130_000),
                        day(3, 190_000, 160_000)))
                .isEmpty();
        // The day before had banked its own: this is a shortage, whatever it happens to equal.
        assertThat(cash(
                        day(0, 100_000, 100_000),
                        day(1, 130_000, 100_000),
                        day(2, 130_000, 100_000),
                        day(3, 130_000, 100_000)))
                .hasSize(1);
    }

    @Test
    void smallChangeAndImportedDaysAreNotShort() {
        assertThat(cash(day(0, 100_000, 98_000), day(1, 100_000, 98_000), day(2, 100_000, 98_000)))
                .isEmpty();
        List<BankedDay> tolerated = new ArrayList<>();
        List<BankedDay> imported = new ArrayList<>();
        for (int n = 0; n < 4; n++) {
            tolerated.add(new BankedDay(SHOP, MON.plusDays(n), 100_000, 70_000, false, 30_000, 0));
            imported.add(new BankedDay(SHOP, MON.plusDays(n), 100_000, 10_000, true, 0, 0));
        }
        assertThat(cash(tolerated.toArray(BankedDay[]::new))).isEmpty();
        assertThat(cash(imported.toArray(BankedDay[]::new))).isEmpty();
    }

    @Test
    void manyShortDaysNameTheLastFive() {
        Draft d = cashThen(day(3, 100_000, 70_000), day(4, 100_000, 70_000), day(5, 100_000, 70_000))
                .getFirst();
        assertThat(d.days()).hasSize(5).startsWith(MON.plusDays(1));
        assertThat(d.words().apply(CODES))
                .contains(
                        "UGX 180,000 less than the cash book expected, on 6 days (the last 5: 1, 2, 3, 4 and 5 Dec).");
    }
}
