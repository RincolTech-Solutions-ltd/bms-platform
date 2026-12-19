package com.rincoltech.bms.core.reporting;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Set;

/**
 * Where a {@link DataExportSection} writes its sheets (ADR-074). Money is integer minor units (whole shillings for UGX)
 * in a {@code MONEY} column, a business date a {@code DATE} cell, and a moment is written as the business's date and time
 * in its own time zone ({@link #date}, {@link #time}), never in UTC. A table longer than the split size is cut into more
 * sheets: by year for a table of dated rows, then into numbered parts, so no sheet passes the row cap of a run.
 *
 * <p>Personal data. The weekly copy that goes out by email leaves out the columns that identify or reach a person (phone
 * numbers, ID numbers, date of birth, village, contact details), ADR-074 decision 6: a section names them in {@code
 * personal} and the sheets drop them, header and cells, from that copy. The copy downloaded after signing in keeps them.
 *
 * <p>Cost and profit (ADR-191). A section names its columns of buying prices, cost and profit in {@code costs}; the sheets
 * drop them, header and cells, from a copy whose reader may not see them ({@link #costs}), the same way.
 *
 * <p>Tables are written one after another, as on a {@link ReportOutput}: open a table, write all of its rows, then open the
 * next. Opening a table ends the one before it.
 */
public interface DataExportSheets {

    /** The business's time zone: every date and time of the workbook is in it. */
    ZoneId zone();

    /** The first day of the copy's period, or null when it holds every day (issue #1272, ADR-202). */
    LocalDate from();

    /** The last day of the copy's period: today, or the last day of last month. */
    LocalDate to();

    /** The business date of a moment, or null. */
    LocalDate date(Timestamp at);

    /** The time of day of a moment in the business's time zone, to the minute, for a {@code TIME} column; or null. */
    LocalTime time(Timestamp at);

    /**
     * True when this copy carries the cost and profit columns of the section writing now (ADR-191). A section need not ask:
     * the columns it names in {@code costs} are dropped for it. It may, to skip a read only those columns need.
     */
    boolean costs();

    /** Throws when the run was cancelled or is over time; call it between long reads. */
    void checkpoint();

    /**
     * A table whose rows have no date to split on (products, customers): one sheet, cut into numbered parts only past the
     * split size.
     */
    default Rows table(String key, String title, List<Column> columns) {
        return table(key, title, columns, Set.of(), Set.of());
    }

    /** As {@link #table(String, String, List)}, with the keys of the columns that hold personal data. */
    default Rows table(String key, String title, List<Column> columns, Set<String> personal) {
        return table(key, title, columns, personal, Set.of());
    }

    /**
     * As {@link #table(String, String, List)}, with the keys of the columns that hold personal data and of those that
     * hold cost and profit.
     */
    Rows table(String key, String title, List<Column> columns, Set<String> personal, Set<String> costs);

    /**
     * A table of dated rows written in date order (sales, repayments). A row dated outside the copy's period
     * ({@link #from}, {@link #to}) is left out, so a section reads its rows as they are and need not ask for the period
     * (ADR-202); a list that only happens to be dated (members, loans) is a {@link #register}. When it holds more than the split size (the run's
     * row cap by default), each year gets its own sheet ({@code Sales 2025}, {@code Sales 2026}); otherwise it is one sheet.
     * Year and Month columns, from each row's date, are added after its first date column so a pivot needs no formula
     * (ADR-192).
     *
     * @param rowCount how many rows will be written, counted in the same snapshot
     */
    default DatedRows dated(String key, String title, List<Column> columns, long rowCount) {
        return dated(key, title, columns, rowCount, Set.of(), Set.of());
    }

    /** As {@link #dated(String, String, List, long)}, with the keys of the columns that hold personal data. */
    default DatedRows dated(String key, String title, List<Column> columns, long rowCount, Set<String> personal) {
        return dated(key, title, columns, rowCount, personal, Set.of());
    }

    /**
     * As {@link #dated(String, String, List, long)}, with the keys of the columns that hold personal data and of those
     * that hold cost and profit.
     */
    DatedRows dated(
            String key, String title, List<Column> columns, long rowCount, Set<String> personal, Set<String> costs);

    /**
     * As {@link #dated(String, String, List, long, Set)}, for a list whose rows have a date but stand whatever the period:
     * the members, or the loans, which are still owed long after the month they were made in (ADR-202).
     */
    DatedRows register(String key, String title, List<Column> columns, long rowCount, Set<String> personal);

    interface Rows {
        /** One row, a cell per column, typed as {@link ReportOutput.Table#row} says. */
        void row(Object... cells);

        /** The table's last row, set off as a total; no row may follow it. */
        default void total(Object... cells) {
            row(cells);
        }
    }

    interface DatedRows {
        /** One row on its date, which decides the year sheet; rows must come in date order. */
        void row(LocalDate date, Object... cells);
    }
}
