package com.rincoltech.bms.retail.reports.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.retail.reports.SalesPace;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * {@link SalesPace} with no days limit (issue #1150, ADR-177, review of #1173): the reorder brain asks for every item that sold,
 * so {@code withinDays} is null. It is passed on as null, never unboxed, over the window asked, today included; the repository
 * then leaves the cover filter out ({@code RetailReorderIT} runs that SQL). Every id and figure is fabricated.
 */
class SalesPaceServiceTest {

    static final UUID BRANCH = UUID.fromString("00000000-0000-4000-8000-000000001150");
    static final UUID PRODUCT = UUID.fromString("00000000-0000-4000-8000-000000001151");
    static final LocalDate TODAY = LocalDate.parse("2026-10-08");

    @Test
    void noDaysLimitIsPassedOnAsNullOverTheWholeWindowAndDoesNotFail() {
        StockHealthRepository stock = mock(StockHealthRepository.class);
        LocalDate since = LocalDate.parse("2026-07-17");
        when(stock.pace(List.of(BRANCH), since, TODAY, 84, null, 2_000))
                .thenReturn(List.of(new StockHealthRepository.Pace(
                        BRANCH,
                        PRODUCT,
                        "TST-01",
                        "Test Item 01",
                        "piece",
                        new BigDecimal("2.000"),
                        new BigDecimal("56.000"),
                        1,
                        null)));

        List<SalesPace.ItemPace> pace = new SalesPaceService(stock).pace(List.of(BRANCH), TODAY, 84, null, 2_000);

        // 84 days ending today, today included, start on 17 July.
        verify(stock).pace(List.of(BRANCH), since, TODAY, 84, null, 2_000);
        assertThat(pace).hasSize(1);
        SalesPace.ItemPace p = pace.getFirst();
        assertThat(p.branchId()).isEqualTo(BRANCH);
        assertThat(p.productId()).isEqualTo(PRODUCT);
        assertThat(p.qty()).isEqualByComparingTo("2");
        assertThat(p.sold()).isEqualByComparingTo("56");
        // 2 left at 56 in 84 days lasts 3 days.
        assertThat(SalesPace.daysLeft(p.qty(), p.sold(), 84)).isEqualTo(3);
    }

    @Test
    void aDaysLimitIsPassedOnAsGiven() {
        StockHealthRepository stock = mock(StockHealthRepository.class);
        when(stock.pace(null, TODAY.minusDays(55), TODAY, 56, 5, 10)).thenReturn(List.of());

        assertThat(new SalesPaceService(stock).pace(null, TODAY, 56, 5, 10)).isEmpty();
        verify(stock).pace(null, TODAY.minusDays(55), TODAY, 56, 5, 10);
    }
}
