package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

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
}
