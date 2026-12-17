package com.rincoltech.bms.retail.cashbook.internal;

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
 * {@code POST /api/v1/retail/momo-match} (issue #1147, ADR-175): a pasted MTN MoMo or Airtel Money statement matched to one
 * shop's money. A read: it changes nothing and stores nothing, so it takes no {@code Idempotency-Key}; the answer is never
 * cached, since it carries the senders' names.
 */
@RestController
@RequestMapping(path = "/api/v1/retail", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-cashbook")
class MomoMatchController {

    private final MomoMatchService service;

    MomoMatchController(MomoMatchService service) {
        this.service = service;
    }

    /** ADR-055: the cash book is the till's, as on every cash book route. */
    @org.springframework.web.bind.annotation.ModelAttribute
    void requireTill() {
        CashbookSupport.requireTill();
    }

    @PostMapping(path = "/momo-match", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.cashbook.read")
    @Operation(
            summary = "Match a mobile money statement to a shop's sales and payments (issue #1147)",
            operationId = "matchRetailMomoStatement",
            description =
                    "ADR-175: reads the payments into the line from an MTN MoMo or Airtel Money CSV export or pasted SMS"
                            + " lines by fixed rules (lines it cannot read are listed as skipped, never guessed) and matches"
                            + " each, on the same day and the exact amount, to a mobile money sale, a payment on a credit sale or"
                            + " a payment on account of the shop (matched), else to a cash sale (wrong_method: open the sale and"
                            + " use Edit this sale), else unmatched. Stores nothing; the sender's number is masked. 422"
                            + " statement_empty, statement_too_large, statement_too_long (more than 62 days). ADR-055: besides"
                            + " the permission of the route the caller needs retail.till.close, else 403 permission_denied")
    ResponseEntity<CashbookApi.MomoMatch> match(@Valid @RequestBody CashbookApi.MomoMatchRequest body) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(service.match(body.branchId(), body.text()));
    }
}
