package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** The one display form of an amount (issue #1148, ADR-176): the currency's exponent applied to integer minor units. */
class MoneyDisplayTest {

    @Test
    void shillingsHaveNoMinorUnit() {
        assertThat(Money.display(1_250_000, "UGX")).isEqualTo("UGX 1,250,000");
        assertThat(Money.display(0, "UGX")).isEqualTo("UGX 0");
        assertThat(Money.display(-5_000, "UGX")).isEqualTo("-UGX 5,000");
    }

    @Test
    void twoDecimalCurrenciesShowMajorUnitsAndCents() {
        assertThat(Money.display(125_000, "USD")).isEqualTo("USD 1,250.00");
        assertThat(Money.display(125_050, "KES")).isEqualTo("KES 1,250.50");
        assertThat(Money.display(5, "TZS")).isEqualTo("TZS 0.05");
        assertThat(Money.display(-99, "KES")).isEqualTo("-KES 0.99");
        assertThat(Money.exponent("USD")).isEqualTo(2);
        assertThat(Money.exponent("UGX")).isZero();
    }

    @Test
    void anUnknownCurrencyThrowsInsteadOfGuessingNoDecimals() {
        assertThatThrownBy(() -> Money.display(125_000, "EUR"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("EUR");
        assertThatThrownBy(() -> Money.exponent("ZAR")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> Money.exponent(null)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void theLargestAmountsStillGroup() {
        assertThat(Money.display(Long.MAX_VALUE, "UGX")).isEqualTo("UGX 9,223,372,036,854,775,807");
        assertThat(Money.display(Long.MIN_VALUE, "UGX")).isEqualTo("-UGX 9,223,372,036,854,775,808");
    }
}
