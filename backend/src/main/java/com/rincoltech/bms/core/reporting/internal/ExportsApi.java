package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.internal.RunStore.Run;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Map;
import java.util.UUID;

/** The bodies of {@code /api/v1/exports} (chapter 7 section 7.11.8, issue #1243, ADR-196). */
final class ExportsApi {

    private ExportsApi() {}

    @Schema(name = "ExportRequest")
    record ExportRequest(
            @Schema(description = "The screen's export, for example retail.export.sales")
            String exportKey,

            @Schema(description = "xlsx or pdf") String format,

            @Schema(
                    description =
                            "The level and the filters on screen: level, branch_id, from, to and the screen's own;"
                                    + " shop, period and exported_on are set by the server")
            Map<String, Object> params) {}

    /**
     * An export: a report run of a screen's Export. Its file is fetched with {@code POST /documents/{document_id}/download-url}
     * and saved under {@code file_name}.
     */
    @Schema(name = "Export")
    record ExportView(
            UUID id,
            String exportKey,
            String format,

            @Schema(description = "queued, running, ready, failed or cancelled")
            String status,

            @Schema(description = "The normalised parameters, as printed on the file")
            Map<String, Object> params,

            Integer rowCount,

            @Schema(description = "Set once ready and until the file expires")
            UUID documentId,

            @Schema(
                    description =
                            "The name the file is saved under, for example Mango Tree Shop Sales Shop A 2026"
                                    + " (exported 18 Dec 2026).xlsx")
            String fileName,

            @Schema(description = "True when the file is told ready by a push notice as well (a large export)")
            boolean notifies,

            Instant expiresAt,
            boolean expired,
            String error) {}

    /** The file name of an Export run (ADR-196 decision 3), from what its prepare froze. */
    static String fileName(String business, ScreenExport def, Run run) {
        return fileName(business, def, run.params(), run.asOf(), run.format());
    }

    static String fileName(
            String business, ScreenExport def, Map<String, Object> params, LocalDate asOf, String format) {
        Object exported = params.get(ScreenExports.EXPORTED_ON);
        LocalDate on;
        try {
            on = exported == null ? asOf : LocalDate.parse(String.valueOf(exported));
        } catch (java.time.format.DateTimeParseException e) {
            on = asOf;
        }
        return ScreenExports.fileName(
                business,
                def.fileReport(),
                text(params.get(ScreenExports.SHOP)),
                text(params.get(ScreenExports.PERIOD)),
                on,
                format);
    }

    private static String text(Object value) {
        return value == null ? null : String.valueOf(value);
    }
}
