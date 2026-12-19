package com.rincoltech.bms.core.reporting;

/**
 * A vertical's sheets in the business's own copy of its data, "Download my data" (issue #334, ADR-074). The core never
 * names a vertical (chapter 5 section 5.4.3): a vertical exposes a bean of this type and the workbook carries its sheets
 * when the business has {@link #module()} switched on. The section runs in the run's one read-only snapshot transaction
 * with the tenant bound and no user, exactly as {@link ReportDefinition#query} does: it reads every branch, never the
 * clock, and writes plain tables, a sheet each, with plain column names.
 */
public interface DataExportSection {

    /** The module that must be switched on for the business, for example {@code retail}. */
    String module();

    /** Where the section's sheets go among the others: lower first. */
    int order();

    /** Reads the business's rows and writes them, table by table. */
    void write(DataExportSheets sheets);

    /**
     * The permission that shows buying prices in the app, for the section's cost and profit columns (ADR-191): a copy made
     * for someone who holds it in every branch carries them, any other copy leaves them out, and the weekly email carries
     * them only when the Owner has ticked "Include cost and profit in the weekly copy". Null (the default) for a section
     * with no such columns.
     */
    default String costPermission() {
        return null;
    }

    /**
     * The lines of the workbook's Read me sheet for this section's sheets, in the order the sheets are written (ADR-192):
     * each sheet's title, what it holds in plain words and the columns that link it to other sheets. Empty by default.
     */
    default java.util.List<ReadMe> readMe() {
        return java.util.List.of();
    }

    /**
     * True when the section's sheets leave out a column that is empty on every row (ADR-192), so a business sees only the
     * columns it uses. False by default: the sheet keeps every column.
     */
    default boolean dropEmptyColumns() {
        return false;
    }

    /**
     * The section's combined sheets (issue #1272, ADR-202), written straight after Read me and before every other sheet of
     * the workbook, the core's included: for retail, Overview (one row per item, a block of figures per shop, then the
     * totals) and Shops at a glance (one row per shop). The same rules apply as in {@link #write}: cost and profit columns
     * named in {@code costs} are dropped from a copy whose reader may not see them. Columns are never dropped for being
     * empty, so every shop keeps its block. Nothing by default.
     */
    default void writeSummary(DataExportSheets sheets) {}

    /** The Read me lines of {@link #writeSummary}'s sheets, listed before the core's sheets. Empty by default. */
    default java.util.List<ReadMe> summaryReadMe() {
        return java.util.List.of();
    }

    /**
     * True when the section's dated sheets keep only the rows of the period the copy was asked for ({@link
     * DataExportSheets#from}, ADR-202); its undated sheets, stock balances among them, always show today. False by default:
     * the section writes every row whatever the period.
     */
    default boolean followsPeriod() {
        return false;
    }

    /** One line of the Read me sheet. */
    record ReadMe(String sheet, String holds, String keys) {}
}
