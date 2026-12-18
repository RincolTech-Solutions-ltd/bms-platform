package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Explanation;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Report;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.WriteUp;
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
    private final LeakageWriter writer;
    private final ProfitExplainer explainer;

    LeakageController(LeakageService service, LeakageWriter writer, ProfitExplainer explainer) {
        this.service = service;
        this.writer = writer;
        this.explainer = explainer;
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

    @GetMapping("/write-up")
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary = "The top findings in plain words by the AI assistant, or the rules' own words (issue" + " #1152)",
            operationId = "getRetailLeakageWriteUp")
    WriteUp writeUp(@RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        // Outside a transaction: the findings read in their own, then the gateway makes its call (ADR-037).
        return writer.write(
                service.forCaller(branchIds), CurrentPrincipal.require().userId());
    }

    @GetMapping("/explain-profit")
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary =
                    "Explain this: a period's profit against the period before, in plain sentences (issue" + " #1152)",
            operationId = "getRetailProfitExplanation",
            description = "ADR-195. from and to default to this month to today, at most 366 days apart (else 422)."
                    + " The fixed sentences show while the AI assistant is off; with it on, its checked"
                    + " words (purpose profit_explain, under the ADR-037 caps)")
    Explanation explainProfit(
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds,
            @RequestParam(name = "from", required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate from,
            @RequestParam(name = "to", required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
        // Outside a transaction too: the facts read in their own, then the gateway makes its call (ADR-037).
        return explainer.explain(
                service.profitFacts(from, to, branchIds),
                CurrentPrincipal.require().userId());
    }
}
