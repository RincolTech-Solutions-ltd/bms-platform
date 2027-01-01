package com.rincoltech.bms.core.reporting;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The words and file names of a screen's Export (issue #1243, ADR-196 decision 3). Every business and shop name is
 * fabricated.
 */
class ScreenExportsTest {

    private static final LocalDate TODAY = LocalDate.parse("2026-12-18");

    @Test
    void aCountIsSingularForOne() {
        // Issue #1310: the Total of a register said "1 members".
        assertThat(ScreenExports.counted(1, "member", "members")).isEqualTo("1 member");
        assertThat(ScreenExports.counted(0, "member", "members")).isEqualTo("0 members");
        assertThat(ScreenExports.counted(2, "loan", "loans")).isEqualTo("2 loans");
    }

    @Test
    void theFileNameFollowsThePatternOfTheIssue() {
        assertThat(ScreenExports.fileName("Mango Tree Shop", "Sales", "Shop A", "2026", TODAY, "xlsx"))
                .isEqualTo("Mango Tree Shop Sales Shop A 2026 (exported 18 Dec 2026).xlsx");
        assertThat(ScreenExports.fileName("Mango Tree Shop", "Cash summary", "All shops", "14 Dec 2026", TODAY, "pdf"))
                .isEqualTo("Mango Tree Shop Cash summary All shops 14 Dec 2026 (exported 18 Dec 2026).pdf");
    }

    @Test
    void aNameKeepsOnlyCharactersEveryPhoneAndComputerAccepts() {
        assertThat(ScreenExports.fileName("Test: Shop/One \"Ltd\"", "Stock", "Kampala*Road?", null, TODAY, "xlsx"))
                .isEqualTo("Test Shop One Ltd Stock Kampala Road (exported 18 Dec 2026).xlsx");
        assertThat(ScreenExports.safe("Café Àlpha <one>|two\ttab")).isEqualTo("Cafe Alpha one two tab");
        assertThat(ScreenExports.safe("..Trailing dots..")).isEqualTo("Trailing dots");
        assertThat(ScreenExports.fileName("", "", "", "", TODAY, "pdf")).isEqualTo("Export (exported 18 Dec 2026).pdf");
    }

    @Test
    void aLongNameIsCutAndKeepsTheExportedDateAndTheExtension() {
        String name = ScreenExports.fileName("Test Business ".repeat(20), "Sales", "All shops", "2026", TODAY, "xlsx");
        assertThat(name.length()).isLessThanOrEqualTo(ScreenExports.MAX_NAME + ".xlsx".length());
        assertThat(name).endsWith(" (exported 18 Dec 2026).xlsx");
    }

    @Test
    void aNameCutJustAfterADotDoesNotEndInADot() {
        // Review of #1280: the cut stem is cleaned again, so no name ends "... ." before the exported date.
        int room = ScreenExports.MAX_NAME - " (exported 18 Dec 2026)".length();
        String business = "A".repeat(room - 1) + ".BBBBBBBBBB";
        assertThat(ScreenExports.fileName(business, "Sales", null, null, TODAY, "xlsx"))
                .isEqualTo("A".repeat(room - 1) + " (exported 18 Dec 2026).xlsx");
    }

    @Test
    void thePeriodIsAYearAMonthOrADayWhenItIsOne() {
        assertThat(ScreenExports.periodWords(LocalDate.parse("2026-01-01"), LocalDate.parse("2026-12-31"), TODAY))
                .isEqualTo("2026");
        // A year or a month that runs to today is the screen's own group, so it is named as one.
        assertThat(ScreenExports.periodWords(LocalDate.parse("2026-01-01"), TODAY, TODAY))
                .isEqualTo("2026");
        assertThat(ScreenExports.periodWords(LocalDate.parse("2026-12-01"), TODAY, TODAY))
                .isEqualTo("Dec 2026");
        assertThat(ScreenExports.periodWords(LocalDate.parse("2026-11-01"), LocalDate.parse("2026-11-30"), TODAY))
                .isEqualTo("Nov 2026");
        assertThat(ScreenExports.periodWords(LocalDate.parse("2026-12-14"), LocalDate.parse("2026-12-14"), TODAY))
                .isEqualTo("14 Dec 2026");
        assertThat(ScreenExports.periodWords(LocalDate.parse("2026-12-08"), LocalDate.parse("2026-12-14"), TODAY))
                .isEqualTo("8 Dec 2026 to 14 Dec 2026");
        assertThat(ScreenExports.periodWords(null, null, TODAY)).isEqualTo("All days");
    }

    @Test
    void theShopIsAllShopsItsOwnNameOrHowMany() {
        assertThat(ScreenExports.shopWords(List.of("Test Shop A", "Test Shop B"), true))
                .isEqualTo("All shops");
        assertThat(ScreenExports.shopWords(List.of("Test Shop A"), false)).isEqualTo("Test Shop A");
        assertThat(ScreenExports.shopWords(List.of("Test Shop A", "Test Shop B"), false))
                .isEqualTo("2 shops");
    }

    @Test
    void aGroupOfATimeLevelIsInWords() {
        assertThat(ScreenExports.periodKey("year", "2026")).isEqualTo("2026");
        assertThat(ScreenExports.periodKey("month", "2026-12")).isEqualTo("Dec 2026");
        assertThat(ScreenExports.periodKey("month", "2026-12-01")).isEqualTo("Dec 2026");
        assertThat(ScreenExports.periodKey("day", "2026-12-14")).isEqualTo("14 Dec 2026");
    }

    @Test
    void theHeadIsOneLineOfTheShopsAndTheDaysAndASmallMadeLine() {
        // Issue #1885: one line under the title, no box of settings, no time zone after the time.
        assertThat(ScreenExports.headLine("Head Office", java.util.Map.of("period", "3 Dec 2026 to 1 Jan 2027")))
                .isEqualTo("Head Office, 3 Dec 2026 to 1 Jan 2027");
        assertThat(ScreenExports.headLine(null, java.util.Map.of("period", "Dec 2026")))
                .isEqualTo("All shops, Dec 2026");
        assertThat(ScreenExports.headLine("2 shops", java.util.Map.of())).isEqualTo("2 shops");
        assertThat(ScreenExports.madeWords(
                        java.time.Instant.parse("2027-01-01T20:19:00Z"), java.time.ZoneId.of("Africa/Kampala")))
                .isEqualTo("Made 1 Jan 2027, 23:19");
        assertThat(ScreenExports.HEAD_PARAMS).contains("level", "branch_id", "from", "to", "for_staff");
    }

    @Test
    void aFileForStaffSaysSoInItsFileNameOnly() {
        // Issue #1881, #1885: the file name of a file made for staff says so; its title does not (ScreenExport#title).
        assertThat(ScreenExports.reportWords("Sales", java.util.Map.of("for_staff", "true")))
                .isEqualTo("Sales for staff");
        assertThat(ScreenExports.reportWords("Sales", java.util.Map.of())).isEqualTo("Sales");
        assertThat(ScreenExports.reportWords("Sales", java.util.Map.of("for_staff", "false")))
                .isEqualTo("Sales");
        assertThat(ScreenExports.forStaff(java.util.Map.of("for_staff", true))).isTrue();
        assertThat(ScreenExports.fileName("Mango Tree Shop", "Sales for staff", "Shop A", "2026", TODAY, "pdf"))
                .isEqualTo("Mango Tree Shop Sales for staff Shop A 2026 (exported 18 Dec 2026).pdf");
    }
}
