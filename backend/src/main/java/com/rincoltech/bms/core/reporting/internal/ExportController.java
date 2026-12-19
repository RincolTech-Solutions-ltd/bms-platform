package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.reporting.internal.ExportsApi.ExportRequest;
import com.rincoltech.bms.core.reporting.internal.ExportsApi.ExportView;
import com.rincoltech.bms.kernel.AuthenticatedEndpoint;
import com.rincoltech.bms.kernel.NoStore;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.util.UUID;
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
}
