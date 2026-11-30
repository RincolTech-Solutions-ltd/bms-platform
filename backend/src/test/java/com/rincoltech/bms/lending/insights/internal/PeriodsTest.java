package com.rincoltech.bms.lending.insights.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * The monthly series of a 365 day window (issue #978): thirteen periods when {@code today - 364} falls in the same
 * month of the year as today (a part month at each end), else twelve. The last day of a month always gives twelve;
 * so does the day before it when the window holds a 29 February.
 */
class PeriodsTest {

    @ParameterizedTest(name = "{0}")
    @CsvSource({
        "2026-10-08, 13",
        "2026-11-28, 13",
        "2026-11-29, 13",
        "2026-11-30, 12",
        "2026-12-31, 12",
        "2026-02-28, 12",
        "2026-01-31, 12",
        "2026-04-30, 12",
        "2028-02-28, 12", // not yet holding 2028-02-29: the window starts 2027-03-01
        "2028-02-29, 12", // holds 2028-02-29: the window starts 2027-03-02
        "2028-03-30, 12", // holds 2028-02-29: a day before the month end starts 2027-04-01
        "2028-03-31, 12" // and the month end itself starts 2027-04-02, a part April and a whole March
    })
    void aYearWindowHasThirteenMonthsOnlyWhenItStartsAndEndsInTheSameMonth(LocalDate today, int periods) {
        LocalDate from = today.minusDays(364);
        assertThat(Periods.defaultGrain(from, today)).isEqualTo("month");
        assertThat(Periods.split(from, today, "month")).hasSize(periods);
        assertThat(periods == 13).isEqualTo(from.getMonth() == today.getMonth());
    }
}
