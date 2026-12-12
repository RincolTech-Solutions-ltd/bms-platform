package com.rincoltech.bms.retail.sales.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.stock.Quantities;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

/**
 * Issue #1064: the lowest price per unit sold named to a cost reader ({@code SalesService.lowestUnitPrice}). It is the
 * smallest whole price whose line total, rounded half up once as the sale rounds it, reaches the line's floor: that
 * price is accepted and one less is refused. Every amount is fabricated.
 */
class LowestUnitPriceTest {

    /** The answer, checked against the sale's own rounding: it reaches the floor and one less does not. */
    static long lowest(String qty, long lineFloorMinor) {
        BigDecimal q = new BigDecimal(qty);
        long p = SalesService.lowestUnitPrice(q, lineFloorMinor);
        assertThat(Quantities.value(q, p)).as("%s at %d", qty, p).isGreaterThanOrEqualTo(lineFloorMinor);
        assertThat(Quantities.value(q, p - 1)).as("%s at %d", qty, p - 1).isLessThan(lineFloorMinor);
        return p;
    }

    @Test
    void oneUnitIsTheFloorItself() {
        assertThat(lowest("1", 5_500)).isEqualTo(5_500);
    }

    @Test
    void aFractionalQuantityThatDividesEvenly() {
        // 2.5 at 5,500 is exactly 13,750.
        assertThat(lowest("2.5", 13_750)).isEqualTo(5_500);
    }

    @Test
    void aTinyQuantityUsesTheHalfUpRoundingOfTheLineTotal() {
        // 0.001 at 5,500 is 5.5, rounded half up to 6: the floor of 6 is reached at 5,500, not at 6,000.
        assertThat(lowest("0.001", 6)).isEqualTo(5_500);
    }

    @Test
    void aTwelvePiecePack() {
        // A pack of 12 pieces at a floor of 5,500 a piece: one pack floors at 66,000, two packs at 132,000.
        assertThat(lowest("1", Quantities.value(new BigDecimal("12"), 5_500))).isEqualTo(66_000);
        assertThat(lowest("2", Quantities.value(new BigDecimal("24"), 5_500))).isEqualTo(66_000);
    }

    @Test
    void aFloorThatDoesNotDivideEvenlyRoundsUp() {
        // 3 at 5,500 is 16,500, one short of 16,501: the lowest is 5,501.
        assertThat(lowest("3", 16_501)).isEqualTo(5_501);
        // 2.5 at 5,500 is 13,750, one short of 13,751: 5,501 comes to 13,752.5, rounded to 13,753.
        assertThat(lowest("2.5", 13_751)).isEqualTo(5_501);
        // 7 units with a floor of 10: 1 each is 7, 2 each is 14.
        assertThat(lowest("7", 10)).isEqualTo(2);
    }
}
