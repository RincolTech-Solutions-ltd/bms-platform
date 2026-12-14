package com.rincoltech.bms.retail.imports;

import java.nio.file.Path;
import java.time.LocalDate;

/**
 * Imports a normalised retail export directory into one business, exactly as the {@code import-retail} command does
 * ({@code docs/runbooks/import-retail.md}). The public way in for another module's fabricated export: the demo business's
 * nightly seed (issue #1106, ADR-163) writes Demo Shop as such an export and loads it here, so its history, stock and
 * opening journals go through the same tested code as a real shop's. It is for that seed only: it refuses any business not
 * flagged {@code tenants.is_demo}, so no module can run an import into a live business through it.
 */
public interface RetailExports {

    /**
     * @param firstLiveDate the first live day of the cash book, whose opening journals are dated the day before it
     * @throws IllegalArgumentException for an unknown business, one without retail, or a missing directory; nothing is written
     * @throws IllegalStateException for a business that is not the demo business; nothing is written
     */
    Result importExport(String tenantSlug, Path dir, LocalDate firstLiveDate);

    /** Whether a file failed, and the report the command prints. */
    record Result(boolean failed, String report) {}
}
