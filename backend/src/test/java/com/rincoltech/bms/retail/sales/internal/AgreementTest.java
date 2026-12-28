package com.rincoltech.bms.retail.sales.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.sales.internal.SalesService.Agreement;
import org.junit.jupiter.api.Test;

/** Issue #1656: which agreed line is sold at its price when a strict list has none for it. */
class AgreementTest {

    @Test
    void onlyAPriceAgreedOnAnOrderNeedsNoneInTheList() {
        assertThat(new Agreement("list", null).needsNoListPrice(9_000L)).isTrue();
        assertThat(new Agreement(null, null).needsNoListPrice(9_000L)).isTrue();
        // A corrected sale is not an order.
        assertThat(new Agreement("list", null, null).needsNoListPrice(9_000L)).isFalse();
    }

    @Test
    void aPriceOfNothingIsAgreedOnlyWhenSomebodyTypedIt() {
        assertThat(new Agreement("retail", null).needsNoListPrice(0L)).isFalse();
        assertThat(new Agreement(null, null).needsNoListPrice(0L)).isFalse();
        assertThat(new Agreement("override", null).needsNoListPrice(0L)).isTrue();
        assertThat(new Agreement("list", null).needsNoListPrice(null)).isFalse();
    }
}
