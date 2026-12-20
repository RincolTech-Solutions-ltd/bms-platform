package com.rincoltech.bms.retail.reports.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

/** The stocked lists' value at selling price: blank when too large for an amount, as Stock value (review of #1320). */
class SalesAnalysisExportValueTest {

    @Test
    void aValueTooLargeForAnAmountIsBlankAndTheRestAreValued() {
        assertThat(SalesAnalysisExport.valueAtPrice(new BigDecimal("2.500"), 1_000))
                .isEqualTo(2_500L);
        assertThat(SalesAnalysisExport.valueAtPrice(new BigDecimal("99999999999.999"), Long.MAX_VALUE / 2))
                .isNull();
    }
}
