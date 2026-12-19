package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.reporting.DataExportSheets;
import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * The sheets of "Download my data" (issue #334 step 1, ADR-074) without a database: a long dated table is cut into a sheet
 * per year, a year past the split size continues in numbered parts, a short table stays one sheet, and a moment is written
 * as the business's own date and time. The split size is 3 here so every cut is visible with a handful of rows.
 */
class DataExportSheetsTest {

    private static final List<Column> COLUMNS =
            List.of(new Column("date", "Date", Kind.DATE), new Column("amount", "Amount", Kind.MONEY));

    /** Records the tables opened and the rows written to each, in order. */
    static final class Recording implements ReportOutput {

        final Map<String, String> titles = new LinkedHashMap<>();
        final Map<String, List<Column>> columns = new LinkedHashMap<>();
        final Map<String, List<Object[]>> rows = new LinkedHashMap<>();

        @Override
        public Table table(String key, String title, List<Column> columns) {
            titles.put(key, title);
            this.columns.put(key, columns);
            List<Object[]> list = new ArrayList<>();
            rows.put(key, list);
            return new Table() {
                @Override
                public void row(Object... cells) {
                    list.add(cells);
                }

                @Override
                public void total(Object... cells) {
                    throw new AssertionError("the data export writes no totals");
                }
            };
        }

        @Override
        public void note(String text) {}

        @Override
        public long rows() {
            return rows.values().stream().mapToLong(List::size).sum();
        }

        @Override
        public void checkpoint() {}
    }

    private final Recording out = new Recording();
    private final DataExportReport.Sheets sheets = new DataExportReport.Sheets(out, ZoneId.of("Africa/Kampala"), 3);

    @Test
    void aDatedTableLongerThanTheSplitGetsASheetPerYearAndAFullYearContinuesInParts() {
        DataExportSheets.DatedRows sales = sheets.dated("sales", "Sales", COLUMNS, 7);
        LocalDate[] dates = {
            LocalDate.of(2024, 12, 30),
            LocalDate.of(2025, 1, 2),
            LocalDate.of(2025, 3, 4),
            LocalDate.of(2025, 5, 6),
            LocalDate.of(2025, 7, 8),
            LocalDate.of(2026, 1, 1),
            LocalDate.of(2026, 10, 8)
        };
        for (LocalDate d : dates) {
            sales.row(d, d, 1000L);
        }
        assertThat(out.titles)
                .containsExactly(
                        Map.entry("sales_2024", "Sales 2024"),
                        Map.entry("sales_2025", "Sales 2025"),
                        Map.entry("sales_2025_2", "Sales 2025 (2)"),
                        Map.entry("sales_2026", "Sales 2026"));
        assertThat(out.rows.get("sales_2024")).hasSize(1);
        assertThat(out.rows.get("sales_2025")).hasSize(3);
        assertThat(out.rows.get("sales_2025_2")).hasSize(1);
        assertThat(out.rows.get("sales_2026")).hasSize(2);
    }

    @Test
    void aDatedTableWithinTheSplitIsOneSheetWhateverItsYears() {
        DataExportSheets.DatedRows sales = sheets.dated("sales", "Sales", COLUMNS, 3);
        sales.row(LocalDate.of(2024, 1, 1), LocalDate.of(2024, 1, 1), 1L);
        sales.row(LocalDate.of(2026, 1, 1), LocalDate.of(2026, 1, 1), 2L);
        assertThat(out.titles).containsExactly(Map.entry("sales", "Sales"));
        assertThat(out.rows.get("sales")).hasSize(2);
    }

    @Test
    void anEmptyTableStillHasItsSheetAndAnUndatedOneIsCutIntoNumberedParts() {
        sheets.dated("repayments", "Repayments", COLUMNS, 0);
        DataExportSheets.Rows products = sheets.table("products", "Products", COLUMNS);
        for (int i = 0; i < 4; i++) {
            products.row(null, (long) i);
        }
        assertThat(out.titles)
                .containsExactly(
                        Map.entry("repayments", "Repayments"),
                        Map.entry("products", "Products"),
                        Map.entry("products_2", "Products (2)"));
        assertThat(out.rows.get("repayments")).isEmpty();
        assertThat(out.rows.get("products")).hasSize(3);
        assertThat(out.rows.get("products_2")).hasSize(1);
    }

    @Test
    void aMomentIsTheBusinessDateAndTimeNotUtc() {
        // 22:30 UTC on 7 October is 01:30 on 8 October in Kampala (UTC+3).
        Timestamp late = Timestamp.from(Instant.parse("2026-10-07T22:30:00Z"));
        assertThat(sheets.date(late)).isEqualTo(LocalDate.of(2026, 10, 8));
        assertThat(sheets.time(late)).isEqualTo(java.time.LocalTime.of(1, 30));
        assertThat(sheets.date(null)).isNull();
        assertThat(sheets.time(null)).isNull();
    }

    @Test
    void theEmailedCopyLeavesOutThePersonalColumnsHeaderAndCellsAndTheFullCopyKeepsThem() {
        List<Column> members = List.of(
                new Column("member_no", "Member no", Kind.TEXT),
                new Column("phone", "Phone", Kind.TEXT),
                new Column("name", "Name", Kind.TEXT),
                new Column("id_number", "ID number", Kind.TEXT));
        java.util.Set<String> personal = java.util.Set.of("phone", "id_number");

        Recording emailed = new Recording();
        DataExportReport.Sheets weekly = new DataExportReport.Sheets(emailed, ZoneId.of("Africa/Kampala"), 3, false);
        weekly.dated("members", "Members", members, 1, personal)
                .row(LocalDate.of(2026, 10, 8), "M0001", "+256700000001", "Test Member", "CM00000000TEST");
        weekly.table("plain", "Plain", COLUMNS, personal).row(LocalDate.of(2026, 10, 8), 5L);
        assertThat(emailed.columns.get("members")).extracting(Column::key).containsExactly("member_no", "name");
        assertThat(emailed.rows.get("members").get(0)).containsExactly("M0001", "Test Member");
        assertThat(emailed.columns.get("plain")).isEqualTo(COLUMNS);

        Recording full = new Recording();
        new DataExportReport.Sheets(full, ZoneId.of("Africa/Kampala"), 3, true)
                .dated("members", "Members", members, 1, personal)
                .row(LocalDate.of(2026, 10, 8), "M0001", "+256700000001", "Test Member", "CM00000000TEST");
        assertThat(full.columns.get("members")).isEqualTo(members);
        assertThat(full.rows.get("members").get(0)).hasSize(4);
    }

    // JUSTIFICATION-A3: a new test for the new cost columns rule (issue #1246); no existing test
    // covers it.
    /** FR-RPT-15 (ADR-191): cost and profit columns are dropped, header and cells, unless the copy may carry them. */
    @Test
    void costColumnsAreDroppedUnlessTheCopyMayCarryThem() {
        List<Column> lines = List.of(
                new Column("sale_no", "Sale no", Kind.TEXT),
                new Column("line_total", "Line total", Kind.MONEY),
                new Column("line_cost", "Line cost", Kind.MONEY),
                new Column("contact", "Buyer contact", Kind.TEXT));
        java.util.Set<String> costs = java.util.Set.of("line_cost");
        java.util.Set<String> personal = java.util.Set.of("contact");

        Recording plain = new Recording();
        DataExportReport.Sheets without = new DataExportReport.Sheets(plain, ZoneId.of("Africa/Kampala"), 3, true);
        assertThat(without.costs()).as("off unless the run says so").isFalse();
        without.table("lines", "Lines", lines, personal, costs).row("S1", 1000L, 600L, "+256700000001");
        assertThat(plain.columns.get("lines"))
                .extracting(Column::key)
                .containsExactly("sale_no", "line_total", "contact");
        assertThat(plain.rows.get("lines").get(0)).containsExactly("S1", 1000L, "+256700000001");

        Recording weekly = new Recording();
        DataExportReport.Sheets emailed = new DataExportReport.Sheets(weekly, ZoneId.of("Africa/Kampala"), 3, false);
        emailed.costs(true);
        emailed.dated("lines", "Lines", lines, 1, personal, costs)
                .row(LocalDate.of(2026, 10, 8), "S1", 1000L, 600L, "+256700000001");
        assertThat(weekly.columns.get("lines"))
                .extracting(Column::key)
                .containsExactly("sale_no", "line_total", "line_cost");
        assertThat(weekly.rows.get("lines").get(0)).containsExactly("S1", 1000L, 600L);
    }

    // JUSTIFICATION-A3: item 11 of the review of #1250; the dedupe key had no test for the cost columns.
    /**
     * A run with cost and profit and one without are different files (ADR-191): the dedupe key differs, so a run queued
     * before the requester could see buying prices is not handed back to them after. A run without costs keeps the key it
     * always had, so no other report's dedupe changes.
     */
    @Test
    void aCopyWithCostsHasADifferentDedupeKeyAndOneWithoutKeepsTheOldKey() {
        LocalDate day = LocalDate.of(2026, 10, 8);
        ReportDefinition.Prepared plain =
                new ReportDefinition.Prepared(Map.of(), Map.of(DataExportReport.COSTS, List.of()), day);
        ReportDefinition.Prepared costed =
                new ReportDefinition.Prepared(Map.of(), Map.of(DataExportReport.COSTS, List.of("retail")), day);
        DataExportReport report =
                org.mockito.Mockito.mock(DataExportReport.class, org.mockito.Mockito.CALLS_REAL_METHODS);

        assertThat(report.dedupeScope(plain)).isEmpty();
        assertThat(report.dedupeScope(costed)).isEqualTo(Map.of(DataExportReport.COSTS, List.of("retail")));
        String without = RunService.hash(DataExportReport.KEY, "xlsx", plain, report.dedupeScope(plain));
        assertThat(without).isEqualTo(RunService.hash(DataExportReport.KEY, "xlsx", plain, Map.of()));
        assertThat(RunService.hash(DataExportReport.KEY, "xlsx", costed, report.dedupeScope(costed)))
                .isNotEqualTo(without);
    }

    @Test
    void theCostNoteSaysTheWeeklyCopyHasThemBecauseTheOwnerAskedNotBecauseOfWhoReadsIt() {
        assertThat(DataExportReport.costNote(false, true)).contains("the Owner asked for them in the weekly copy");
        assertThat(DataExportReport.costNote(false, false)).contains("made for someone who may see buying prices");
        assertThat(DataExportReport.costNote(true, true))
                .startsWith("Cost and profit are left out of this copy")
                .contains("the Owner asks")
                .doesNotContain("the owner");
    }

    /** FR-RPT-16 (ADR-192): a dated table gets Year and Month after its first date column, from each row's date. */
    @Test
    void aDatedTableGetsYearAndMonthAfterItsDate() {
        List<Column> cols = List.of(
                new Column("sale_no", "Sale no", Kind.TEXT),
                new Column("date", "Date", Kind.DATE),
                new Column("amount", "Amount", Kind.MONEY));
        sheets.dated("sales", "Sales", cols, 1).row(LocalDate.of(2026, 10, 8), "S1", LocalDate.of(2026, 10, 8), 5L);
        assertThat(out.columns.get("sales"))
                .extracting(Column::key)
                .containsExactly("sale_no", "date", "year", "month", "amount");
        assertThat(out.rows.get("sales").get(0)).containsExactly("S1", LocalDate.of(2026, 10, 8), 2026, 10, 5L);
    }

    // ---- the period of the copy (issue #1272, ADR-202) ---------------------------------------------

    @Test
    void eachPeriodRunsFromItsFirstDayToTodayOrTheEndOfLastMonth() {
        LocalDate today = LocalDate.of(2026, 3, 8);
        assertThat(DataExportReport.range("this_month", today)).containsExactly(LocalDate.of(2026, 3, 1), today);
        assertThat(DataExportReport.range("last_month", today))
                .as("February of a year that is not a leap year")
                .containsExactly(LocalDate.of(2026, 2, 1), LocalDate.of(2026, 2, 28));
        assertThat(DataExportReport.range("last_month", LocalDate.of(2026, 1, 15)))
                .as("January's last month is December of the year before")
                .containsExactly(LocalDate.of(2025, 12, 1), LocalDate.of(2025, 12, 31));
        assertThat(DataExportReport.range("this_year", today)).containsExactly(LocalDate.of(2026, 1, 1), today);
        assertThat(DataExportReport.range("all_time", today)).containsExactly(null, today);
        assertThat(DataExportReport.periodWords("last_month", today))
                .isEqualTo("Last month, 1 Feb 2026 to 28 Feb 2026");
        assertThat(DataExportReport.periodWords("all_time", today)).isEqualTo("All time, up to 8 Mar 2026");
    }

    @Test
    void aMissingPeriodIsThisMonthAnUnknownOneIsRefusedAndAnOldRunHeldAllTime() {
        assertThat(DataExportReport.period(null)).isEqualTo("this_month");
        assertThat(DataExportReport.period(" ")).isEqualTo("this_month");
        assertThat(DataExportReport.period("last_month")).isEqualTo("last_month");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> DataExportReport.period("forever"))
                .isInstanceOf(com.rincoltech.bms.kernel.ApiException.class);
        assertThat(DataExportReport.periodOf(Map.of())).isEqualTo("all_time");
        assertThat(DataExportReport.periodOf(Map.of("period", "this_year"))).isEqualTo("this_year");
    }

    @Test
    void aSectionThatFollowsThePeriodKeepsOnlyItsDatedRowsInsideItAndAnUndatedTableKeepsEveryRow() {
        sheets.period(LocalDate.of(2026, 9, 1), LocalDate.of(2026, 9, 30));
        sheets.filter(true);
        DataExportSheets.DatedRows sales = sheets.dated("sales", "Sales", COLUMNS, 2);
        for (LocalDate d : List.of(
                LocalDate.of(2026, 8, 31),
                LocalDate.of(2026, 9, 1),
                LocalDate.of(2026, 9, 30),
                LocalDate.of(2026, 10, 1))) {
            sales.row(d, d, 1L);
        }
        DataExportSheets.Rows products = sheets.table("products", "Products", COLUMNS);
        products.row(LocalDate.of(2020, 1, 1), 1L);
        sheets.filter(false);
        DataExportSheets.DatedRows loans = sheets.dated("loans", "Loans", COLUMNS, 1);
        loans.row(LocalDate.of(2020, 1, 1), LocalDate.of(2020, 1, 1), 1L);

        assertThat(out.rows.get("sales"))
                .extracting(r -> r[0])
                .containsExactly(LocalDate.of(2026, 9, 1), LocalDate.of(2026, 9, 30));
        assertThat(out.rows.get("products")).hasSize(1);
        assertThat(out.rows.get("loans"))
                .as("a section that does not follow the period")
                .hasSize(1);
        assertThat(sheets.from()).isEqualTo(LocalDate.of(2026, 9, 1));
        assertThat(sheets.to()).isEqualTo(LocalDate.of(2026, 9, 30));
    }
}
