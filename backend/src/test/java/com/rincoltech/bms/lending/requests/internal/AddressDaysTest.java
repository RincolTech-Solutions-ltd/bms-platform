package com.rincoltech.bms.lending.requests.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

/** ADR-256: what one address sends a business in any 24 hours, with no refill between. */
class AddressDaysTest {

    private static final Instant START = Instant.parse("2026-10-16T06:00:00Z");

    @Test
    void aFullDayHasToPassBeforeASendingIsForgotten() {
        AddressDays days = new AddressDays(3);
        assertThat(days.take("a", START)).isTrue();
        assertThat(days.take("a", START.plus(Duration.ofHours(12)))).isTrue();
        assertThat(days.take("a", START.plus(Duration.ofHours(13)))).isTrue();
        assertThat(days.take("a", START.plus(Duration.ofHours(23)))).isFalse();
        assertThat(days.take("b", START.plus(Duration.ofHours(23))))
                .as("another address or business")
                .isTrue();
        assertThat(days.take("a", START.plus(Duration.ofHours(24))))
                .as("the first is a day old")
                .isTrue();
        assertThat(days.take("a", START.plus(Duration.ofHours(25)))).isFalse();
    }
}
