package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Cards;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Periods;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Statement;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.LocalDate;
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
 * {@code /api/v1/lending/performance} (chapter 7 section 7.11.22a, issue #1256, ADR-194): How my lending is doing, for the
 * owner and the readers of the lending reports ({@code lending.reports.portfolio}), narrowed to the branches that permission
 * covers; {@code branch_id} (repeatable) narrows further. Dates are business dates; a range that ends after today ends
 * today. Never cached. The explainer of a period is {@code POST /explain}, in {@code lending.advisor}.
 */
@RestController
@RequestMapping(path = "/api/v1/lending/performance", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "lending-performance")
class PerformanceController {

    private final PerformanceService service;

    PerformanceController(PerformanceService service) {
        this.service = service;
    }

    private static <T> ResponseEntity<T> fresh(T body) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(body);
    }

    @GetMapping("/cards")
    @RequiresPermission("lending.reports.portfolio")
    @Operation(
            summary = "The portfolio cards: per branch and all together, principal out, to collect, PAR30, borrowers,"
                    + " collected this month",
            operationId = "getLendingPortfolioCards")
    ResponseEntity<Cards> cards(@RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        return fresh(service.cards(branchIds));
    }

    @GetMapping("/periods")
    @RequiresPermission("lending.reports.portfolio")
    @Operation(
            summary =
                    "One level of the income drill: interest, fees, penalties, write-offs, expenses, gross and net per"
                            + " year, month, week or day",
            operationId = "getLendingIncomePeriods")
    ResponseEntity<Periods> periods(
            @Parameter(description = "year, month, week (from Monday) or day") @RequestParam(name = "grain")
                    String grain,
            @Parameter(description = "The first day; absent: the year of the first thing recorded")
                    @RequestParam(name = "from", required = false)
                    LocalDate from,
            @Parameter(description = "The last day; absent or after today: today")
                    @RequestParam(name = "to", required = false)
                    LocalDate to,
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        return fresh(service.periods(grain, from, to, branchIds));
    }

    @GetMapping("/statement")
    @RequiresPermission("lending.reports.portfolio")
    @Operation(
            summary = "The statement of a period: interest, fees, penalties, less write-offs and expenses, net; arrears"
                    + " now and disbursed as context",
            operationId = "getLendingStatement")
    ResponseEntity<Statement> statement(
            @RequestParam(name = "from", required = false) LocalDate from,
            @RequestParam(name = "to", required = false) LocalDate to,
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds) {
        return fresh(service.statement(from, to, branchIds));
    }
}
