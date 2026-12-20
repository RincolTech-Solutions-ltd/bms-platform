package com.rincoltech.bms.lending.insights.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Period;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The two edge cases of How my lending is doing's Export from the review of #1328 (issue #1317, ADR-196): the together card's
 * name when there are no shop cards, and a closed shop's column kept whenever its days hold anything, not only a net.
 * Fabricated shops and figures.
 */
class PerformanceExportTest {

    static final LocalDate DAY = LocalDate.of(2026, 10, 1);

    static Period period(long gross, long expenses, long net, long disbursed) {
        return new Period(DAY, DAY, gross, 0, 0, gross, 0, 0, expenses, net, 0, disbursed, disbursed == 0 ? 0 : 1);
    }

    @Test
    void theTogetherCardIsNamedForTheOneShopOrTheOneOpenShop() {
        UUID head = UUID.randomUUID();
        UUID closed = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        Map<UUID, String> one = Map.of(head, "Test Head Office");
        assertThat(PerformanceExport.oneShop(one, Set.of())).isEqualTo("Test Head Office");

        Map<UUID, String> withClosed = new LinkedHashMap<>();
        withClosed.put(head, "Test Head Office");
        withClosed.put(closed, "Test Branch Three");
        assertThat(PerformanceExport.oneShop(withClosed, Set.of(closed))).isEqualTo("Test Head Office");

        Map<UUID, String> two = new LinkedHashMap<>(withClosed);
        two.put(other, "Test Branch Two");
        assertThat(PerformanceExport.oneShop(two, Set.of(closed))).isEqualTo("All shops together");
        assertThat(PerformanceExport.oneShop(Map.of(), Set.of())).isEqualTo("All shops together");
    }

    @Test
    void aPeriodIsEmptyOnlyWhenItHoldsNothingAtAll() {
        assertThat(PerformanceExport.nothing(period(0, 0, 0, 0))).isTrue();
        // Income and expenses that cancel out: a zero net, and still something in the days.
        assertThat(PerformanceExport.nothing(period(5_000, 5_000, 0, 0))).isFalse();
        // Money lent out and nothing earned yet.
        assertThat(PerformanceExport.nothing(period(0, 0, 0, 100_000))).isFalse();
    }
}
