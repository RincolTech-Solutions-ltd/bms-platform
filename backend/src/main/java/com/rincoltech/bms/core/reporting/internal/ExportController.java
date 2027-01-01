package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.documents.Documents;
import com.rincoltech.bms.core.reporting.internal.ExportsApi.ExportRequest;
import com.rincoltech.bms.core.reporting.internal.ExportsApi.ExportView;
import com.rincoltech.bms.kernel.AuthenticatedEndpoint;
import com.rincoltech.bms.kernel.NoStore;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.responses.ApiResponses;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/exports} (chapter 7 section 7.11.8, issue #1243, ADR-196): a screen's Export button. Open to any signed-in
 * staff user; what they may export is decided per export, from its own permission and its prepare, as for a report run.
 * Nothing is cached.
 */
@RestController
@RequestMapping(path = "/api/v1/exports", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "reports")
class ExportController {

    private final ExportService exports;

    ExportController(ExportService exports) {
        this.exports = exports;
    }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    @AuthenticatedEndpoint(kind = "staff")
    @Operation(
            summary =
                    "Export what a screen shows, as xlsx or pdf; an identical request by the same user while one is open"
                            + " returns that one (always 202: the file is made by the report runner, at once for a small export)",
            operationId = "createExport")
    ResponseEntity<ExportView> create(
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody ExportRequest request,
            HttpServletResponse response) {
        NoStore.apply(response);
        ExportView view = exports.request(idempotencyKey, request);
        // The request's transaction has committed: a queued export is started now, not at the runner's next tick.
        exports.wake(view);
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(view);
    }

    @GetMapping("/{run_id}")
    @AuthenticatedEndpoint(kind = "staff")
    @Operation(
            summary = "One export of the caller: its status, its file and the name the file is saved under",
            operationId = "getExport")
    ExportView get(@PathVariable("run_id") UUID runId, HttpServletResponse response) {
        NoStore.apply(response);
        return exports.get(runId);
    }

    // JUSTIFICATION-A3: one new read route (issue #1881), the same file response shape as the receipt PDF's.
    @GetMapping(
            path = "/{run_id}/file",
            produces = {MediaType.APPLICATION_PDF_VALUE, RunExecutor.XLSX, MediaType.APPLICATION_JSON_VALUE})
    @AuthenticatedEndpoint(kind = "staff")
    @Operation(
            summary = "The file of one ready export of the caller, from the app's own address so a phone can share it;"
                    + " the same checks and audit entry as its signed download address (issue #1881)",
            operationId = "getExportFile")
    @ApiResponses({
        @ApiResponse(
                responseCode = "200",
                description = "The file, as an attachment under its own name",
                content = {
                    @Content(mediaType = "application/pdf", schema = @Schema(type = "string", format = "binary")),
                    @Content(mediaType = RunExecutor.XLSX, schema = @Schema(type = "string", format = "binary"))
                }),
        @ApiResponse(
                responseCode = "404",
                description = "No such export of the caller",
                content = @Content(mediaType = "application/json", schema = @Schema(type = "object"))),
        @ApiResponse(
                responseCode = "409",
                description = "export_not_ready: the file is not made yet",
                content = @Content(mediaType = "application/json", schema = @Schema(type = "object"))),
        @ApiResponse(
                responseCode = "410",
                description = "report_expired: the file is gone",
                content = @Content(mediaType = "application/json", schema = @Schema(type = "object"))),
        @ApiResponse(
                responseCode = "413",
                description = "file_too_large: larger than the app serves itself; take it from the Export sheet",
                content = @Content(mediaType = "application/json", schema = @Schema(type = "object")))
    })
    ResponseEntity<byte[]> file(@PathVariable("run_id") UUID runId, HttpServletRequest request) {
        Documents.ServedFile file =
                exports.file(runId, Boolean.TRUE.equals(request.getAttribute(Documents.ENDED_BUSINESS_ATTRIBUTE)));
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(file.contentType()))
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .header(HttpHeaders.PRAGMA, "no-cache")
                .header("X-Content-Type-Options", "nosniff")
                .header(
                        HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment()
                                .filename(file.name())
                                .build()
                                .toString())
                .body(file.bytes());
    }
}
