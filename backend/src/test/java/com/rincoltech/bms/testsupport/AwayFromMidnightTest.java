package com.rincoltech.bms.testsupport;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import org.junit.jupiter.api.Test;

/** Issue #1627: no test on the wall clock has midnight in Kampala in its middle. */
class AwayFromMidnightTest {

    @Test
    void aTestNearMidnightWaitsUntilTheNewDayAndNoOtherTestWaits() {
        assertThat(AwayFromMidnight.waitAt(Instant.parse("2026-12-27T20:59:30Z")))
                .isEqualTo(Duration.ofSeconds(31));
        assertThat(AwayFromMidnight.waitAt(Instant.parse("2026-12-27T21:00:00Z")))
                .isZero();
        assertThat(AwayFromMidnight.waitAt(Instant.parse("2026-12-27T20:57:59Z")))
                .isZero();
        assertThat(AwayFromMidnight.waitAt(Instant.parse("2026-12-27T09:00:00Z")))
                .isZero();
    }

    @Test
    void aTestHasOneDayFromItsStartToItsEndAtEverySecondOfTheLastFiveMinutes() {
        Instant from = Instant.parse("2026-12-27T20:55:00Z");
        for (int s = 0; s < 300; s++) {
            Instant now = from.plusSeconds(s);
            Instant start = now.plus(AwayFromMidnight.waitAt(now));
            assertThat(day(start.plus(AwayFromMidnight.NEAR).minusMillis(1)))
                    .as("a test that starts at %s", start)
                    .isEqualTo(day(start));
        }
    }

    static LocalDate day(Instant at) {
        return LocalDate.ofInstant(at, BusinessClock.DEFAULT_ZONE);
    }
}
