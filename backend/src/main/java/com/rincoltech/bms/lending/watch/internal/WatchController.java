package com.rincoltech.bms.lending.watch.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.lending.watch.internal.WatchApi.LoanWatch;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code GET /api/v1/lending/watch} (chapter 7 section 7.11.22a, ADR-193): Loans to watch for the caller's branches of
 * {@code lending.reports.portfolio}, the owner and the readers of the lending reports. {@code branch_id} narrows it
 * (repeatable, within the caller's scope); the week's note in plain words comes only without it, to a caller who sees
 * every branch. Never cached.
 */
@RestController
@RequestMapping(path = "/api/v1/lending/watch", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "lending-watch")
class WatchController {

    private final WatchService service;

    WatchController(WatchService service) {
        this.service = service;
    }

    @GetMapping
    @RequiresPermission(WatchService.PERMISSION)
    @Operation(
            summary = "Loans to watch: slipping borrowers, missed-payment trends, officer facts, cash"
                    + " discipline and risky patterns, ranked by the money at risk",
            operationId = "getLoanWatch")
    ResponseEntity<LoanWatch> watch(@RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.read(branchIds));
    }
}
