package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.lending.advisor.internal.ExplainLendingService.Explanation;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code POST /api/v1/lending/performance/explain} (chapter 7 section 7.11.22a, issue #1256, ADR-199): Explain this, on a
 * period of How my lending is doing, for the owner and the readers of the lending reports. A POST because an answer may
 * cost a call to the assistant; it moves no money, so it takes no Idempotency-Key. Never cached by the browser.
 */
@RestController
@RequestMapping(path = "/api/v1/lending/performance", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "lending-performance")
class ExplainLendingController {

    private final ExplainLendingService service;

    ExplainLendingController(ExplainLendingService service) {
        this.service = service;
    }

    @Schema(name = "LendingExplainRequest")
    record ExplainRequest(
            @NotNull LocalDate from,
            @NotNull LocalDate to,

            @Schema(description = "Narrows to these branches, within those the person may see")
            List<UUID> branchId) {}

    @PostMapping(path = "/explain", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("lending.reports.portfolio")
    @Operation(
            summary = "Explain this: 3 to 5 plain sentences on a period against the one before, from computed"
                    + " figures; our own choice of them when the AI assistant is off",
            operationId = "explainLendingPeriod")
    ResponseEntity<Explanation> explain(@Valid @RequestBody ExplainRequest request) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(service.explain(request.from(), request.to(), request.branchId()));
    }
}
