package com.rincoltech.bms.lending.insights;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** The display forms of the facts (ADR-004: integers only, no floating point), which the validator reads back. */
class FactDisplayTest {

    @Test
    void amountsAreGroupedInThreesFromIntegerMinorUnits() {
        assertThat(FactDisplay.money(0, "UGX")).isEqualTo("UGX 0");
        assertThat(FactDisplay.money(999, "UGX")).isEqualTo("UGX 999");
        assertThat(FactDisplay.money(1_000, "UGX")).isEqualTo("UGX 1,000");
        assertThat(FactDisplay.money(1_250_000, "UGX")).isEqualTo("UGX 1,250,000");
        assertThat(FactDisplay.money(-1_250_000, "UGX")).isEqualTo("-UGX 1,250,000");
        assertThat(FactDisplay.money(Long.MAX_VALUE, "UGX")).isEqualTo("UGX 9,223,372,036,854,775,807");
        assertThat(FactDisplay.money(125_050, "KES")).isEqualTo("KES 1,250.50");
        assertThat(FactDisplay.money(5, "KES")).isEqualTo("KES 0.05");
        assertThat(FactDisplay.money(-5, "USD")).isEqualTo("-USD 0.05");
    }

    @Test
    void ratesAreRoundedHalfUpToOneDecimalFromBasisPoints() {
        assertThat(FactDisplay.percent(0)).isEqualTo("0.0 percent");
        assertThat(FactDisplay.percent(4)).isEqualTo("0.0 percent");
        assertThat(FactDisplay.percent(5)).isEqualTo("0.1 percent");
        assertThat(FactDisplay.percent(1254)).isEqualTo("12.5 percent");
        assertThat(FactDisplay.percent(1255)).isEqualTo("12.6 percent");
        assertThat(FactDisplay.percent(10_000)).isEqualTo("100.0 percent");
        assertThat(FactDisplay.percent(25)).isEqualTo("0.3 percent");
    }

    @Test
    void countsCarryTheirSeparators() {
        assertThat(FactDisplay.count(1_234_567)).isEqualTo("1,234,567");
        assertThat(FactDisplay.count(-1234)).isEqualTo("-1,234");
    }
}
