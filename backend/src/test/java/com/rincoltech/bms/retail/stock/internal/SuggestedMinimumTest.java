package com.rincoltech.bms.retail.stock.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

/** FR-RET-141 (issue #1289, ADR-203): a suggested minimum is about a week of sales, rounded up, and at least 1. */
class SuggestedMinimumTest {

    static BigDecimal of(String sold, int days) {
        return SellingStockService.suggested(new BigDecimal(sold), days);
    }

    @Test
    void frRet141AWeekOfSalesRoundedUpAndNeverBelowOne() {
        assertThat(of("30", 30)).isEqualByComparingTo("7");
        assertThat(of("9", 30)).isEqualByComparingTo("3");
        assertThat(of("1", 30)).isEqualByComparingTo("1");
        assertThat(of("0", 30)).isEqualByComparingTo("1");
        assertThat(of("14", 14)).isEqualByComparingTo("7");
        assertThat(of("100", 60)).isEqualByComparingTo("12");
        // A fraction sold (kilograms) still gives a whole number.
        assertThat(of("4.5", 30)).isEqualByComparingTo("2");
    }
}
