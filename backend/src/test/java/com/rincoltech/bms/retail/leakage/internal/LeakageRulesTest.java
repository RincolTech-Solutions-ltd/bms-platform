package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ActSale;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Acts;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.OverLimit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerFigures;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Window2;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.ShopCash;
import com.rincoltech.bms.retail.reports.ShopDayCash.NotBanked;
import java.time.LocalDate;
import java.util.List;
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
            List<SellerFigures> sellers, long salesBefore, List<Acts> voids, List<Acts> returns, List<ShopCash> cash) {
        return new LeakageRules.Input(
                "UGX",
                List.of(new ShopSales(SHOP, 600_000, salesBefore)),
                List.of(),
                List.of(),
                List.of(),
                sellers,
                voids,
                returns,
                cash,
                TODAY,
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
                "cash_not_banked",
                "cash_below_zero",
                "cash_no_bankings",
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

    /** A shop that takes UGX 100,000 a day in cash, with what it holds and the days ago it banked. */
    private static List<Draft> cash(long held, int... bankedDaysAgo) {
        List<LocalDate> days =
                IntStream.of(bankedDaysAgo).mapToObj(TODAY::minusDays).toList();
        return cash(new NotBanked(held, days.isEmpty() ? null : days.getLast(), days, 60, 6_000_000));
    }

    private static List<Draft> cash(NotBanked c) {
        return LeakageRules.findings(input(List.of(), 0, List.of(), List.of(), List.of(new ShopCash(SHOP, c))));
    }

    /** Issue #1382: the cash book's own figure and the last banking, and nothing inferred from them. */
    @Test
    void cashNotBankedAboveAWeeksTakingsIsToldAsTheCashBookHasIt() {
        List<Draft> found = cash(700_001, 3);
        assertThat(found).hasSize(1);
        Draft d = found.getFirst();
        assertThat(d.kind()).isEqualTo("cash_not_banked");
        assertThat(d.sellerId()).isNull();
        assertThat(d.opens()).isNull();
        assertThat(d.link()).isEqualTo("/staff/retail/cash-summary");
        assertThat(d.impactMinor()).isEqualTo(700_001);
        assertThat(d.words().apply(CODES))
                .isEqualTo(
                        "Shop 1: by the cash book, UGX 700,001 in cash has not been banked. The last banking recorded was on"
                                + " 14 Dec. Check that the money is in the shop. If it was banked, record the banking.");
        // Seven days' takings is what a shop that banks once a week holds.
        assertThat(cash(700_000, 3)).isEmpty();
        assertThat(cash(700_001, 400).getFirst().words().apply(CODES)).contains("was on 12 Nov 2025.");
    }

    @Test
    void cashIsToldWhenNothingWasBankedForLongerThanTheShopsOwnHabit() {
        // Every day: today and yesterday may still be waiting.
        assertThat(cash(200_000, 6, 5, 4, 3, 2)).isEmpty();
        assertThat(cash(300_000, 7, 6, 5, 4, 3).getFirst().words().apply(CODES))
                .isEqualTo(
                        "Shop 1: by the cash book, UGX 300,000 in cash has not been banked. The last banking recorded was on"
                                + " 14 Dec. Check that the money is in the shop. If it was banked, record the banking.");
        // Once a week.
        assertThat(cash(650_000, 29, 22, 15, 8)).isEmpty();
        assertThat(cash(650_000, 30, 23, 16, 9)).hasSize(1);
        // Up to one day's takings is change in the till, and three bankings show no habit.
        assertThat(cash(100_000, 30, 29, 28, 27, 26)).isEmpty();
        assertThat(cash(300_000, 30, 29, 28)).isEmpty();
    }

    @Test
    void aShopThatNeverRecordsABankingIsToldOnlyThat() {
        for (long held : new long[] {500_000, 5_000_000, 90_000_000}) {
            Draft d = cash(held).getFirst();
            assertThat(d.kind()).isEqualTo("cash_no_bankings");
            assertThat(d.impactMinor()).isZero();
            assertThat(d.words().apply(CODES))
                    .isEqualTo(
                            "Shop 1: no banking is recorded in the app, so the cash book can't show how much of the cash is"
                                    + " banked.");
        }
        // Every cash sale refunded: no usual takings.
        assertThat(cash(new NotBanked(50_000, TODAY.minusDays(3), List.of(TODAY.minusDays(3)), 9, 0)))
                .isEmpty();
        // New books, and a shop with no cash.
        assertThat(cash(new NotBanked(600_000, null, List.of(), 6, 600_000))).isEmpty();
        assertThat(cash(0)).isEmpty();
    }

    @Test
    void cashBelowZeroIsToldAsSomethingNotRecorded() {
        Draft d = cash(-50_000, 3).getFirst();
        assertThat(d.kind()).isEqualTo("cash_below_zero");
        assertThat(d.impactMinor()).isEqualTo(50_000);
        assertThat(d.words().apply(CODES))
                .isEqualTo(
                        "Shop 1: the cash book shows UGX 50,000 less than zero in cash, so something is not recorded,"
                                + " or recorded wrongly.");
        assertThat(cash(-50_000).getFirst().kind()).isEqualTo("cash_below_zero");
        assertThat(cash(-19_999, 3)).isEmpty();
    }
}
