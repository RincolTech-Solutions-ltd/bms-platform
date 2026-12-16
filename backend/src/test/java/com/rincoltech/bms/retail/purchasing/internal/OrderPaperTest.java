package com.rincoltech.bms.retail.purchasing.internal;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * The formatting of the purchase order PDF (issue #1150, ADR-177): a business with no brand colour still gets its order, and
 * quantities print as people read them. Fabricated values only.
 */
class OrderPaperTest {

    @Test
    void theRowTintIsTheBrandColourNearWhiteAndLightGreyWithoutOne() {
        assertThat(OrderPaper.tint("#000000")).isEqualTo("#E0E0E0");
        assertThat(OrderPaper.tint(null)).isEqualTo("#F2F2F2");
        assertThat(OrderPaper.tint("teal")).isEqualTo("#F2F2F2");
    }

    @Test
    void aQuantityLosesItsTrailingZeros() {
        assertThat(OrderPaper.plain("5.000")).isEqualTo("5");
        assertThat(OrderPaper.plain("2.500")).isEqualTo("2.5");
        assertThat(OrderPaper.plain(null)).isEmpty();
    }
}
