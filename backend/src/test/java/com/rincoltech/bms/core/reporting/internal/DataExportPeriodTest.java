package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.reporting.ReportDefinition;
import java.time.LocalDate;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The days of each period of Download all my data (issue #1272, ADR-202, FR-RPT-19). */
class DataExportPeriodTest {

    @Test
    void eachPeriodHasItsDaysAlsoAroundTheNewYear() {
        LocalDate jan = LocalDate.of(2027, 1, 1);
        assertThat(DataExportPeriod.THIS_MONTH.from(jan)).isEqualTo(jan);
        assertThat(DataExportPeriod.THIS_MONTH.to(jan)).isEqualTo(jan);
        assertThat(DataExportPeriod.LAST_MONTH.from(jan)).isEqualTo("2026-12-01");
        assertThat(DataExportPeriod.LAST_MONTH.to(jan)).isEqualTo("2026-12-31");
        assertThat(DataExportPeriod.LAST_MONTH.to(LocalDate.of(2028, 3, 31))).isEqualTo("2028-02-29");
        assertThat(DataExportPeriod.THIS_YEAR.from(LocalDate.of(2026, 12, 19))).isEqualTo("2026-01-01");
        assertThat(DataExportPeriod.ALL_TIME.from(jan)).isNull();
    }

    @Test
    void aRunFromBeforeThePeriodsHeldEverything() {
        assertThat(DataExportPeriod.of(Map.of())).isEqualTo(DataExportPeriod.ALL_TIME);
        assertThat(DataExportPeriod.asked(null)).isEqualTo(DataExportPeriod.THIS_MONTH);
    }

    /**
     * Must-fix 2 of the review of #1291: the weekly copies are a week apart, so one made in a month's first 7 days starts on
     * the 1st of last month and the last days of that month are in a copy; from the 8th it is month to date.
     */
    @Test
    void theWeeklyCopyMadeInAMonthsFirstWeekStartsOnTheFirstOfLastMonth() {
        // Monday 2 November 2026, the 1st (a Sunday, a copy made late) and Monday 9 November.
        assertThat(DataExportPeriod.weeklyFrom(LocalDate.of(2026, 11, 2))).isEqualTo("2026-10-01");
        assertThat(DataExportPeriod.weeklyFrom(LocalDate.of(2026, 11, 1))).isEqualTo("2026-10-01");
        assertThat(DataExportPeriod.weeklyFrom(LocalDate.of(2026, 11, 9))).isEqualTo("2026-11-01");
        // Sunday 8 November, made late in the week of the 2nd: the copy before may have been made on 26 October.
        assertThat(DataExportPeriod.weeklyFrom(LocalDate.of(2026, 11, 8))).isEqualTo("2026-10-01");
        // Monday 4 January 2027: last month is last year.
        assertThat(DataExportPeriod.weeklyFrom(LocalDate.of(2027, 1, 4))).isEqualTo("2026-12-01");
        assertThat(DataExportPeriod.weeklyFrom(LocalDate.of(2026, 10, 31))).isEqualTo("2026-10-01");

        // Whichever day of its week a copy is made, it starts on or before the Monday of the week before, the earliest
        // the copy before it could have been made: no day is left out, over two years.
        for (LocalDate day = LocalDate.of(2026, 1, 12); day.getYear() < 2028; day = day.plusDays(1)) {
            LocalDate weekBefore = day.with(
                            java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.MONDAY))
                    .minusWeeks(1);
            assertThat(DataExportPeriod.weeklyFrom(day))
                    .as("the copy of %s", day)
                    .isBeforeOrEqualTo(weekBefore);
            assertThat(DataExportPeriod.weeklyFrom(day).getDayOfMonth()).isEqualTo(1);
        }

        ReportDefinition.Prepared weekly = new ReportDefinition.Prepared(
                Map.of(DataExportReport.COPY, DataExportReport.WEEKLY, DataExportPeriod.PARAM, "this_month"),
                Map.of(),
                LocalDate.of(2026, 11, 2));
        assertThat(DataExportReport.from(weekly)).isEqualTo("2026-10-01");
        ReportDefinition.Prepared asked = new ReportDefinition.Prepared(
                Map.of(DataExportPeriod.PARAM, "this_month"), Map.of(), LocalDate.of(2026, 11, 2));
        assertThat(DataExportReport.from(asked))
                .as("a copy asked for is this month only")
                .isEqualTo("2026-11-01");
        assertThat(DataExportReport.periodNote(
                        DataExportPeriod.THIS_MONTH, DataExportReport.from(weekly), weekly.asOf()))
                .startsWith("Month to date, with last month in its first week: rows dated 1 Oct 2026 to 2 Nov 2026.");
        assertThat(DataExportReport.periodNote(DataExportPeriod.THIS_MONTH, DataExportReport.from(asked), asked.asOf()))
                .startsWith("This month: rows dated 1 Nov 2026 to 2 Nov 2026.");
    }
}
