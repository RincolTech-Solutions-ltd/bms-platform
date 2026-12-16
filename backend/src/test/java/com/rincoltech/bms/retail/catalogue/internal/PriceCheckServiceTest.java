package com.rincoltech.bms.retail.catalogue.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import org.junit.jupiter.api.Test;

/**
 * Issue #1145, ADR-171, FR-RET-122: the suggested price of an item to check. The margin from before the cost went up is
 * kept as a ratio and never below the floor, then rounded up to the ending the business's own prices use, at least 50 for
 * UGX. Every amount is fabricated.
 */
class PriceCheckServiceTest {

    @Test
    void frRet122_theOldMarginIsKeptAsARatioRoundedUp() {
        // Bought at 1,000 and sold at 1,500; now costs 1,300: 1,300 x 1.5 = 1,950.
        assertThat(PriceCheckService.target(1_300, 1_301, 1_000L, 1_500L)).isEqualTo(1_950);
        // 7 x 10 / 3 = 23.33, rounded up so the margin is never cut.
        assertThat(PriceCheckService.target(7, 8, 3L, 10L)).isEqualTo(24);
    }

    @Test
    void frRet122_theFloorWinsOverAThinOldMargin() {
        // The old margin gives 5,250 but the minimum profit asks for 7,000.
        assertThat(PriceCheckService.target(5_000, 7_000, 4_000L, 4_200L)).isEqualTo(7_000);
    }

    @Test
    void frRet122_withNoEarlierCostTheFloorIsTheTarget() {
        assertThat(PriceCheckService.target(5_000, 7_000, null, null)).isEqualTo(7_000);
        assertThat(PriceCheckService.target(5_000, 5_001, 0L, 900L)).isEqualTo(5_001);
    }

    @Test
    void frRet122_aShopWhosePricesEndInFiveHundredRoundsToFiveHundred() {
        // Half end in 000, all in 500: 500 is the ending they share.
        long[] prices = {1_500, 2_000, 2_500, 3_500, 4_000, 6_000};
        assertThat(PriceCheckService.step(3_120, prices)).isEqualTo(500);
        assertThat(PriceCheckService.step(7_200, prices)).isEqualTo(500);
        assertThat(PriceCheckService.roundUp(7_200, 500)).isEqualTo(7_500);
    }

    @Test
    void frRet122_aShopWhosePricesEndInThousandsRoundsToAThousandEvenOnSmallerPrices() {
        long[] dear = {12_000, 15_000, 20_000, 25_000, 30_000, 41_000};
        assertThat(PriceCheckService.step(23_400, dear)).isEqualTo(1_000);
        assertThat(PriceCheckService.roundUp(23_400, 1_000)).isEqualTo(24_000);
        // Decision 6 drops the old cap of a tenth of the price: a shop pricing in thousands gets 8,000 for 7,200.
        long[] thousands = {3_000, 5_000, 6_000, 8_000, 9_000, 12_000};
        assertThat(PriceCheckService.step(7_200, thousands)).isEqualTo(1_000);
        assertThat(PriceCheckService.roundUp(7_200, 1_000)).isEqualTo(8_000);
    }

    @Test
    void frRet122_anEndingIsNeverBiggerThanThePriceItself() {
        // Fewer than five prices near 900, so every price is read: all end in 1,000, but 900 rounds to 100s.
        long[] prices = {1_000, 2_000, 3_000, 4_000, 50_000};
        assertThat(PriceCheckService.step(900, prices)).isEqualTo(100);
    }

    @Test
    void frRet122_rougherPricesGiveASmallerStepAndNoneGivesOne() {
        // Most end in 50 but not in 100: rounds to 50.
        long[] fifties = {1_150, 1_250, 1_350, 1_450, 1_550, 1_600};
        assertThat(PriceCheckService.step(1_420, fifties)).isEqualTo(50);
        // Odd prices: no ending of their own.
        long[] odd = {1_013, 1_207, 1_391, 1_444, 1_589};
        assertThat(PriceCheckService.step(1_420, odd)).isEqualTo(1);
        assertThat(PriceCheckService.step(1_420, new long[0])).isEqualTo(1);
    }

    @Test
    void frRet122_theStepIsReadFromNearbyPricesWhenThereAreEnough() {
        // Cheap items end in 50, dear ones in 1,000: a cheap target rounds to 50, a dear one to 1,000.
        long[] prices = {150, 250, 350, 450, 550, 12_000, 16_000, 21_000, 25_000, 30_000};
        assertThat(PriceCheckService.step(320, prices)).isEqualTo(50);
        assertThat(PriceCheckService.step(520, prices)).isEqualTo(50);
        assertThat(PriceCheckService.step(21_300, prices)).isEqualTo(1_000);
    }

    @Test
    void frRet122_aShillingPriceIsNeverFinerThanFiftyAndNeverAboveTheMostAllowed() {
        assertThat(PriceCheckService.suggest(1_420, 1, "UGX")).isEqualTo(1_450);
        assertThat(PriceCheckService.suggest(1_420, 10, "UGX")).isEqualTo(1_450);
        assertThat(PriceCheckService.suggest(1_420, 500, "UGX")).isEqualTo(1_500);
        assertThat(PriceCheckService.suggest(1_420, 1, "KES")).isEqualTo(1_420);
        assertThat(PriceCheckService.suggest(RetailCatalogue.MAX_AMOUNT_MINOR - 1, 1_000, "UGX"))
                .isEqualTo(RetailCatalogue.MAX_AMOUNT_MINOR);
        assertThat(PriceCheckService.suggest(Long.MAX_VALUE - 10, 1_000, "UGX"))
                .isEqualTo(RetailCatalogue.MAX_AMOUNT_MINOR);
    }

    @Test
    void frRet122_theStepIsWorkedOutPerOrderOfMagnitude() {
        assertThat(PriceCheckService.decade(9)).isZero();
        assertThat(PriceCheckService.decade(1_000)).isEqualTo(3);
        assertThat(PriceCheckService.decade(9_999)).isEqualTo(3);
        assertThat(PriceCheckService.decade(10_000)).isEqualTo(4);
    }

    @Test
    void frRet122_roundingNeverGoesDown() {
        assertThat(PriceCheckService.roundUp(7_000, 500)).isEqualTo(7_000);
        assertThat(PriceCheckService.roundUp(7_001, 500)).isEqualTo(7_500);
        assertThat(PriceCheckService.roundUp(7_001, 1)).isEqualTo(7_001);
    }
}
