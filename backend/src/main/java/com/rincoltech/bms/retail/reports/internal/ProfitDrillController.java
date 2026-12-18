package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** {@code GET /api/v1/retail/reports/business-evaluation/profit} (chapter 7 section 7.11.20; FR-RET-133, ADR-194). */
@RestController
@RequestMapping(path = "/api/v1/retail/reports", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-reports")
class ProfitDrillController {

    private final ProfitDrillService drill;

    ProfitDrillController(ProfitDrillService drill) {
        this.drill = drill;
    }

    @GetMapping("/business-evaluation/profit")
    @RequiresPermission("retail.profit.read")
    @Operation(
            summary =
                    "Profit made so far by year, month, week or day, gross and net, with the statement of the range (issue #1255, ADR-194)",
            operationId = "getRetailProfitDrill")
    ProfitDrillApi.Report profit(
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds,
            @RequestParam(name = "group", required = false) String group,
            @RequestParam(name = "from", required = false) LocalDate from,
            @RequestParam(name = "to", required = false) LocalDate to) {
        return drill.drill(branchIds, group, from, to);
    }
}
