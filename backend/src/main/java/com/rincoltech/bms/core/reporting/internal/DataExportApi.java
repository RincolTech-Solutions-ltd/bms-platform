package com.rincoltech.bms.core.reporting.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotNull;
import java.time.Instant;
import java.time.LocalDate;

/** The request and response shapes of the data export routes (chapter 7 section 7.11.8, ADR-074). */
final class DataExportApi {

    private DataExportApi() {}

    @Schema(name = "DataExportStatus")
    record Status(
            @Schema(description = "Whether the Owner is emailed a copy every week (on until switched off)")
            boolean weeklyEmail,

            @Schema(
                    description = "Whether the weekly copy includes cost and profit (off until the Owner ticks it,"
                            + " ADR-191)")
            boolean weeklyCosts,

            @Schema(
                    description = "Whether the caller is the Owner, who alone may switch the weekly email; others see"
                            + " it only")
            boolean owner,

            @Schema(description = "When a workbook of the business's data was last made, by anyone; null when never")
            Instant lastExportAt,

            @Schema(description = "When the weekly email last went to the Owner; null when never")
            Instant lastEmailedAt,

            @Schema(description = "The caller's newest workbook, in any state; null when they never asked for one")
            ReportsApi.RunView latest,

            @Schema(description = "The newest week of the weekly email that has ended; null when none has (ADR-187)")
            WeeklyResult lastWeekly,

            @Schema(
                    description = "The caller's newest ready workbook whose file is still kept, for its date and size;"
                            + " null when none (ADR-188)")
            ReportsApi.RunView lastFile,

            @Schema(
                    description = "Whether nothing in the business changed since the last file was asked for, so Save"
                            + " serves it and no new build is needed; null when there is no file (ADR-188)")
            Boolean lastFileUpToDate,

            @Schema(
                    description = "About how many seconds a workbook takes, from the business's last build (30 when"
                            + " none has finished, ADR-188)")
            long estimateSeconds) {}

    /** The last result of the weekly copy, for the line under the switch (ADR-187). */
    @Schema(name = "DataExportWeeklyResult")
    record WeeklyResult(
            @Schema(description = "The Monday that starts the week")
            LocalDate weekOf,

            @Schema(description = "emailed, failed or skipped")
            String status,

            @Schema(description = "Why it was not sent, a short code such as smtp_timeout; null when it was emailed")
            String reason,

            @Schema(description = "Whether the workbook was attached; false when the email linked to Business set-up")
            Boolean attached,

            @Schema(description = "When the week ended") Instant finishedAt) {}

    @Schema(name = "DataExportSettingsRequest")
    record SettingsRequest(
            @NotNull @Schema(description = "Email the Owner a copy every week")
            Boolean weeklyEmail,

            @Schema(description = "Include cost and profit in the weekly copy (ADR-191); left as it is when absent")
            Boolean weeklyCosts) {}
}
