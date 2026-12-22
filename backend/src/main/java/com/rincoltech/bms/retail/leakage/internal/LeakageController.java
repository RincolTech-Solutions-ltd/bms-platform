package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Explanation;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Report;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** {@code /api/v1/retail/leakage} (issue #1152, ADR-195): read only, the owner and holders of retail.profit.read. */
@RestController
@RequestMapping(path = "/api/v1/retail/leakage", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-leakage")
class LeakageController {

    private final LeakageService service;

    LeakageController(LeakageService service) {
        this.service = service;
    }

    @GetMapping
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary = "Where money is leaking: findings from fixed rules, the last 4 weeks against the 8"
                    + " before (issue #1152)",
            operationId = "getRetailLeakage")
    Report report(@RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        return service.forCaller(branchIds).report();
    }

    @GetMapping("/explain-profit")
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary =
                    "Explain this: a period's profit against the period before, in plain sentences (issue" + " #1152)",
            operationId = "getRetailProfitExplanation",
            description = "ADR-195. from and to default to this month to today, at most 366 days apart (else 422)."
                    + " Our code writes every sentence; no AI is asked (ADR-212)")
    Explanation explainProfit(
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds,
            @RequestParam(name = "from", required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate from,
            @RequestParam(name = "to", required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
        return ProfitExplainer.explain(service.profitFacts(from, to, branchIds));
    }
}
