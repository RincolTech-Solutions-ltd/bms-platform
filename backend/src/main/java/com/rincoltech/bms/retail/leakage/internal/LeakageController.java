package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Report;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.WriteUp;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** {@code /api/v1/retail/leakage} (issue #1152, ADR-193): read only, the owner and holders of retail.profit.read. */
@RestController
@RequestMapping(path = "/api/v1/retail/leakage", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-leakage")
class LeakageController {

    private final LeakageService service;
    private final LeakageWriter writer;

    LeakageController(LeakageService service, LeakageWriter writer) {
        this.service = service;
        this.writer = writer;
    }

    @GetMapping
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary = "Where money is leaking: findings from fixed rules, the last 4 weeks against the 8 before (issue"
                    + " #1152)",
            operationId = "getRetailLeakage")
    Report report(@RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        return service.forCaller(branchIds).report();
    }

    @GetMapping("/write-up")
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary = "The top findings in plain words by the AI assistant, or the rules' own words (issue #1152)",
            operationId = "getRetailLeakageWriteUp")
    WriteUp writeUp(@RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        // Outside a transaction: the findings read in their own, then the gateway makes its call (ADR-037).
        return writer.write(
                service.forCaller(branchIds), CurrentPrincipal.require().userId());
    }
}
