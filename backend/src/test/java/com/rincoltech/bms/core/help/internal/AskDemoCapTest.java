package com.rincoltech.bms.core.help.internal;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** FR-DEMO-05: the demo business has its own, smaller Ask BMS cap a day (issue #1106, ADR-163 decision 6). */
class AskDemoCapTest {

    private static AskProperties with(Integer daily, Integer demoDaily) {
        return new AskProperties("", daily, demoDaily, null, null, null, null, null, null, null, null, null);
    }

    @Test
    void frDemo05_theDemoCapIsTwentyByDefaultAndNeverAboveTheBusinessCap() {
        assertThat(with(null, null).demoDailyQuestions()).isEqualTo(20);
        assertThat(with(null, 5).demoDailyQuestions()).isEqualTo(5);
        assertThat(with(10, 50).demoDailyQuestions()).isEqualTo(10);
        assertThat(with(null, 0).demoDailyQuestions()).isZero();
    }
}
