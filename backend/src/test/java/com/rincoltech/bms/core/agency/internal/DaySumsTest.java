package com.rincoltech.bms.core.agency.internal;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** How one counter's day adds up (issue #1878, ADR-260, FR-AGB-03). Round fabricated amounts. */
class DaySumsTest {

    @Test
    void fr_agb_03_countedEqualToExpectedIsAllCorrect() {
        // Morning: cash 200,000 and floats 300,000 and 100,000. 50,000 put in from the owner's pocket,
        // 20,000 taken out for an expense. Deposits and withdrawals only move money between cash and
        // float, so the evening total is 630,000.
        DaySums sums = DaySums.of(600_000L, 50_000, 20_000, 630_000L);
        assertThat(sums.start()).isEqualTo(600_000L);
        assertThat(sums.expected()).isEqualTo(630_000L);
        assertThat(sums.counted()).isEqualTo(630_000L);
        assertThat(sums.difference()).isZero();
        assertThat(sums.result()).isEqualTo("correct");
    }

    @Test
    void fr_agb_03_lessThanExpectedIsShortAndMoreIsOver() {
        assertThat(DaySums.of(600_000L, 0, 0, 580_000L).difference()).isEqualTo(-20_000L);
        assertThat(DaySums.of(600_000L, 0, 0, 580_000L).result()).isEqualTo("short");
        assertThat(DaySums.of(600_000L, 10_000, 0, 615_000L).difference()).isEqualTo(5_000L);
        assertThat(DaySums.of(600_000L, 10_000, 0, 615_000L).result()).isEqualTo("over");
    }

    @Test
    void fr_agb_03_noEveningCountHasNoAnswerYet() {
        DaySums sums = DaySums.of(600_000L, 50_000, 0, null);
        assertThat(sums.expected()).isEqualTo(650_000L);
        assertThat(sums.counted()).isNull();
        assertThat(sums.difference()).isNull();
        assertThat(sums.result()).isNull();
    }

    @Test
    void fr_agb_03_noMorningCountHasNoStartAndNoAnswer() {
        DaySums sums = DaySums.of(null, 50_000, 0, 650_000L);
        assertThat(sums.start()).isNull();
        assertThat(sums.expected()).isNull();
        assertThat(sums.difference()).isNull();
        assertThat(sums.result()).isNull();
    }
}
