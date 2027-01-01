package com.rincoltech.bms.retail.sales.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.sales.internal.CustomerOrdersRepository.StoredLine;
import com.rincoltech.bms.retail.sales.internal.SalesRepository.LinePricing;
import com.rincoltech.bms.retail.sales.internal.SalesService.Agreement;
import java.math.BigDecimal;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Issues #1656 and #1660: what an agreed line keeps, and when it is sold at its price though a strict list has none for it. */
class AgreementTest {

    static final UUID LIST = UUID.randomUUID();
    static final UUID SELLER = UUID.randomUUID();

    /** 5 rolls of 100 at {@code price} a roll, resolved at {@code resolved}, from a break of 2 rolls when a list priced it. */
    static StoredLine rolls(String source, long price, Long resolved) {
        boolean list = "list".equals(source) || "override".equals(source);
        return new StoredLine(
                1,
                UUID.randomUUID(),
                "ITM-0001",
                "Test Lamp",
                new BigDecimal("5.000"),
                UUID.randomUUID(),
                "Roll",
                price,
                5 * price,
                new BigDecimal("500.000"),
                source,
                "override".equals(source) ? "Test regular customer price" : null,
                "override".equals(source) ? SELLER : null,
                list ? LIST : null,
                list ? new BigDecimal("2.000") : null,
                resolved);
    }

    @Test
    void onlyAPriceAgreedOnAnOrderNeedsNoneInTheList() {
        assertThat(Agreement.ofOrder(rolls("list", 9_000, 9_000L), false).needsNoListPrice())
                .isTrue();
        assertThat(Agreement.ofOrder(rolls(null, 9_000, null), false).needsNoListPrice())
                .isTrue();
        // A corrected sale is not an order.
        assertThat(new Agreement("list", null, null, false, null).needsNoListPrice())
                .isFalse();
    }

    @Test
    void aPriceOfNothingIsAgreedOnlyWhenTheStoredLineSaysWhoSetIt() {
        assertThat(Agreement.ofOrder(rolls("override", 0, 9_000L), false).needsNoListPrice())
                .isTrue();
        assertThat(Agreement.ofOrder(rolls("list", 0, 0L), false).needsNoListPrice())
                .isTrue();
        // The item's own price of 0 means not priced yet, and without price lists the line does not say who set it.
        assertThat(Agreement.ofOrder(rolls("retail", 0, 0L), false).needsNoListPrice())
                .isFalse();
        assertThat(Agreement.ofOrder(rolls(null, 0, null), false).needsNoListPrice())
                .isFalse();
    }

    @Test
    void aSmallPriceOfAPackStaysAgreedWhenItRoundsToNothingPerPiece() {
        assertThat(Agreement.ofOrder(rolls("retail", 40, 40L), true).needsNoListPrice())
                .isTrue();
    }

    @Test
    void aChangedPriceKeepsWhatItWasChangedFrom() {
        StoredLine changed = rolls("override", 8_500, 9_000L);
        assertThat(Agreement.ofOrder(changed, false).kept()).isEqualTo(changed.pricing());
        // Any other line is measured by the list of the day it is sold.
        assertThat(Agreement.ofOrder(rolls("list", 9_000, 9_000L), false).kept())
                .isNull();
        assertThat(Agreement.ofOrder(rolls(null, 9_000, null), false).kept()).isNull();
    }

    @Test
    void aChangedPriceOfAPackIsKeptPerPieceWhenItIsSoldInPieces() {
        assertThat(Agreement.ofOrder(rolls("override", 8_500, 9_000L), true).kept())
                .isEqualTo(new LinePricing(
                        "override", LIST, new BigDecimal("200.000"), 90, "Test regular customer price", SELLER));
    }

    /** Issue #1820: what the price of an order was agreed at is the order's, never the delivery day's. */
    @Test
    void anOrderLineKeepsTheListItsPriceWasAgreedAt() {
        assertThat(Agreement.ofOrder(rolls("list", 9_000, 9_000L), false).ordered())
                .isEqualTo(rolls("list", 9_000, 9_000L).pricing());
        // Sold in pieces, its break is in pieces too.
        assertThat(Agreement.ofOrder(rolls("list", 9_000, 9_000L), true).ordered())
                .isEqualTo(new LinePricing("list", LIST, new BigDecimal("200.000"), 90, null, null));
        // The normal price, and a price of the time before price lists, came from none.
        assertThat(Agreement.ofOrder(rolls("retail", 9_000, 9_000L), false)
                        .ordered()
                        .priceListId())
                .isNull();
        Agreement before = Agreement.ofOrder(rolls(null, 9_000, null), false);
        assertThat(before.ordered().priceListId()).isNull();
        // None is another one than today's, and none when today's price is the normal one too.
        assertThat(before.fromAnotherList(LIST)).isTrue();
        assertThat(before.fromAnotherList(null)).isFalse();
        assertThat(Agreement.ofOrder(rolls("list", 9_000, 9_000L), false).fromAnotherList(LIST))
                .isFalse();
        // A sale being corrected is no order.
        assertThat(new Agreement("list", null, null, false, null).fromAnotherList(LIST))
                .isFalse();
    }
}
