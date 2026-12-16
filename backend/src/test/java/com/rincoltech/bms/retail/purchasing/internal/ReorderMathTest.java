package com.rincoltech.bms.retail.purchasing.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.reports.SalesPace;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

/**
 * The rules of the reorder brain (issue #1150, ADR-177): the blended pace, the run-out test against the supplier's lead days,
 * and the suggestion in whole packs. Fabricated quantities only.
 */
class ReorderMathTest {

    static BigDecimal q(String v) {
        return new BigDecimal(v);
    }

    @Test
    void theRecentFourWeeksCountTwiceOverEightyFourDays() {
        // 28 sold in the last 4 weeks, all of them also in the last 8: 56 over 84 days, two thirds of one a day.
        assertThat(ReorderMath.blendedSold(q("28"), q("28"))).isEqualByComparingTo("56");
        assertThat(ReorderMath.blendedSold(null, q("12"))).isEqualByComparingTo("12");
        assertThat(ReorderMath.BLEND_DAYS).isEqualTo(84);
    }

    @Test
    void daysLeftIsTheEveningReportsRoundingDownAndNegativeStockIsNone() {
        assertThat(ReorderMath.daysLeft(q("2"), q("56"))).isEqualTo(3);
        assertThat(ReorderMath.daysLeft(q("-5"), q("56"))).isZero();
        assertThat(ReorderMath.daysLeft(q("10"), BigDecimal.ZERO)).isZero();
        // The same function the evening report rounds with (#1144): 6 left, 30 sold in 30 days, 6 days.
        assertThat(SalesPace.daysLeft(q("6"), q("30"), 30)).isEqualTo(6);
        assertThat(SalesPace.daysLeft(q("6.9"), q("30"), 30)).isEqualTo(6);
    }

    @Test
    void anItemRunsOutWhenLeftAndOnOrderLastFewerThanLeadPlusReviewDays() {
        // Two thirds a day: lead 7 plus review 7 needs 9.33.
        assertThat(ReorderMath.runsOut(q("2"), BigDecimal.ZERO, q("56"), 7)).isTrue();
        assertThat(ReorderMath.runsOut(q("10"), BigDecimal.ZERO, q("56"), 7)).isFalse();
        // What is on order counts, so building the orders twice does not order twice.
        assertThat(ReorderMath.runsOut(q("2"), q("8"), q("56"), 7)).isFalse();
        // Exactly enough is not running out: 7 at half a day lasts the 14 days.
        assertThat(ReorderMath.runsOut(q("7"), BigDecimal.ZERO, q("42"), 7)).isFalse();
        // A longer lead time lists an item a short one does not.
        assertThat(ReorderMath.runsOut(q("10"), BigDecimal.ZERO, q("20"), 7)).isFalse();
        assertThat(ReorderMath.runsOut(q("10"), BigDecimal.ZERO, q("20"), 60)).isTrue();
        // Negative stock is none; an item with stock that did not sell never runs out by pace.
        assertThat(ReorderMath.runsOut(q("-3"), BigDecimal.ZERO, q("1"), 7)).isTrue();
        assertThat(ReorderMath.runsOut(q("4"), q("0"), q("0"), 7)).isFalse();
    }

    @Test
    void anItemOutForTheWholeWindowStaysListedAsOutNowWithOnePack() {
        // It sold nothing because there was none: out now, unless something is already on order.
        assertThat(ReorderMath.runsOut(q("0"), q("0"), q("0"), 7)).isTrue();
        assertThat(ReorderMath.runsOut(q("-2"), null, null, 7)).isTrue();
        assertThat(ReorderMath.runsOut(q("0"), q("10"), q("0"), 7)).isFalse();
        assertThat(ReorderMath.daysLeft(q("0"), q("0"))).isZero();
        // With no pace the suggestion is the least an order holds: one carton of 12.
        assertThat(ReorderMath.suggest(q("0"), q("0"), q("0"), 7, q("12"))).isEqualByComparingTo("1");
    }

    @Test
    void theSuggestionCoversLeadAndTwoWeeksInWholePacksAndNeverLessThanOne() {
        // 14 needed for 7 + 14 days at two thirds a day, 2 left: 12 pieces, or 2 cartons of 10, or 1 carton of 24.
        assertThat(ReorderMath.suggest(q("2"), BigDecimal.ZERO, q("56"), 7, BigDecimal.ONE))
                .isEqualByComparingTo("12");
        assertThat(ReorderMath.suggest(q("2"), BigDecimal.ZERO, q("56"), 7, q("10")))
                .isEqualByComparingTo("2");
        assertThat(ReorderMath.suggest(q("2"), BigDecimal.ZERO, q("56"), 7, q("24")))
                .isEqualByComparingTo("1");
        // On order is taken off.
        assertThat(ReorderMath.suggest(q("2"), q("5"), q("56"), 7, BigDecimal.ONE))
                .isEqualByComparingTo("7");
        // More than enough still suggests one pack, the least an order can hold.
        assertThat(ReorderMath.suggest(q("20"), BigDecimal.ZERO, q("56"), 7, BigDecimal.ONE))
                .isEqualByComparingTo("1");
        // Lead 14: 18.67 needed, 16.67 short, 17 pieces.
        assertThat(ReorderMath.suggest(q("2"), BigDecimal.ZERO, q("56"), 14, BigDecimal.ONE))
                .isEqualByComparingTo("17");
        // An item sold by the metre rounds up to whole metres: 2.1 needed, 0.5 left.
        assertThat(ReorderMath.suggest(q("0.5"), BigDecimal.ZERO, q("8.4"), 7, BigDecimal.ONE))
                .isEqualByComparingTo("2");
    }

    @Test
    void aSupplierWithNoLeadDaysUsesSeven() {
        assertThat(ReorderMath.leadDays(null)).isEqualTo(7);
        assertThat(ReorderMath.leadDays(3)).isEqualTo(3);
        assertThat(ReorderMath.leadDays(0)).isZero();
    }
}
