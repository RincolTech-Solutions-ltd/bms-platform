package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.help.FigureQuestions;
import com.rincoltech.bms.kernel.RequiresPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code POST /api/v1/retail/reports/ask} (chapter 7 section 7.11.20, issue #1148, ADR-176, FR-AIA-11): Ask your shop. Saves
 * nothing and moves no money, so no idempotency key. Not transactional: the question may wait on a provider, and each report
 * query opens its own read transaction.
 */
@RestController
@RequestMapping(path = "/api/v1/retail/reports", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-reports")
class AskShopController {

    private final AskShopService service;

    AskShopController(AskShopService service) {
        this.service = service;
    }

    @PostMapping(path = "/ask", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.sale.read")
    @Operation(
            summary = "Ask your shop: a plain question about the shops' own figures, answered with the figure from the"
                    + " report behind it and a link to that report; the model only picks the report (issue #1148)",
            operationId = "askRetailFigures")
    ResponseEntity<FigureQuestions.Answer> ask(@Valid @RequestBody FigureQuestions.Asked body) {
        // Never cached, as the lending question route: an answer holds the asker's own figures.
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.ask(body.question()));
    }
}
