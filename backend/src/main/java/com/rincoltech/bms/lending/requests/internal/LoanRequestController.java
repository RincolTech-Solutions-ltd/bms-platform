package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.BlockedList;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Detail;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Page;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.RefuseRequest;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.SettingsRequest;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Summary;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** {@code /api/v1/lending/loan-requests}: what customers sent from the link, for staff who take applications (issue #1823). */
@RestController
@RequestMapping(path = "/api/v1/lending/loan-requests", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "lending-loan-requests")
class LoanRequestController {

    private final LoanRequestService service;

    LoanRequestController(LoanRequestService service) {
        this.service = service;
    }

    @GetMapping
    @RequiresPermission("lending.loans.create")
    @Operation(
            summary = "Loan requests from the public link, the last sent first; a request belongs to no branch",
            operationId = "listLoanRequests")
    Page list(
            @RequestParam(name = "status", defaultValue = "new") String status,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return service.list(status, limit, cursor);
    }

    @GetMapping("/summary")
    @RequiresPermission("lending.loans.create")
    @Operation(
            summary = "Whether the link is on, its address, and how many requests wait",
            operationId = "getLoanRequestSummary")
    Summary summary() {
        return service.summary();
    }

    @PutMapping("/settings")
    @RequiresPermission("core.settings.manage")
    @Operation(summary = "Switch the public link on or off", operationId = "updateLoanRequestSettings")
    Summary settings(@Valid @RequestBody SettingsRequest request) {
        return service.setOpen(request.open());
    }

    @GetMapping("/blocked")
    @RequiresPermission("lending.loans.create")
    @Operation(summary = "Phone numbers whose requests are dropped", operationId = "listBlockedLoanRequestPhones")
    BlockedList blocked() {
        return service.blocked();
    }

    @DeleteMapping("/blocked/{block_id}")
    @RequiresPermission("lending.loans.create")
    @Operation(summary = "Take requests from this number again", operationId = "unblockLoanRequestPhone")
    ResponseEntity<Void> unblock(@PathVariable("block_id") UUID id) {
        service.unblock(id);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{request_id}")
    @RequiresPermission("lending.loans.create")
    @Operation(
            summary = "One request, with the members whose number it is (within the caller's branches)",
            operationId = "getLoanRequest")
    Detail get(@PathVariable("request_id") UUID id) {
        return service.get(id);
    }

    @PostMapping("/{request_id}/refuse")
    @RequiresPermission("lending.loans.create")
    @Operation(summary = "Refuse a request, and block its number when asked", operationId = "refuseLoanRequest")
    Detail refuse(@PathVariable("request_id") UUID id, @Valid @RequestBody RefuseRequest request) {
        return service.refuse(id, Boolean.TRUE.equals(request.blockPhone()));
    }
}
