package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Locale;
import org.junit.jupiter.api.Test;

/** Issue #1774: a day in a sentence reads as a person writes it, in English whatever the server's own language is. */
class DayWordsTest {

    @Test
    void aDayAndAMomentAreInWords() {
        Locale before = Locale.getDefault();
        Locale.setDefault(Locale.FRANCE);
        try {
            assertThat(DayWords.of(LocalDate.of(2026, 9, 2))).isEqualTo("2 Sep 2026");
            assertThat(DayWords.utc(Instant.parse("2026-12-29T21:05:59.123Z"))).isEqualTo("29 Dec 2026 21:05 UTC");
        } finally {
            Locale.setDefault(before);
        }
    }
}
