package com.rincoltech.bms.lending.insights.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.kernel.RequiresPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;
import java.time.LocalDateTime;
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
 * {@code POST /api/v1/lending/momo-match} (issue #1147, ADR-175): a pasted MTN MoMo or Airtel Money statement matched to the
 * lender's loan repayments and savings deposits, the same matched, wrong method and unmatched view as the shop's. A read:
 * nothing changes or is stored, so no {@code Idempotency-Key}; never cached, since it carries names.
 */
@RestController
@RequestMapping(path = "/api/v1/lending", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "lending-insights")
class LendingMomoMatchController {

    private final LendingMomoMatchService service;

    LendingMomoMatchController(LendingMomoMatchService service) {
        this.service = service;
    }

    @Schema(name = "LendingMomoMatchRequest")
    record Request(
            @Schema(description = "One branch; left out for every branch the caller reads")
            UUID branchId,

            @NotBlank
            @Size(max = 500000)
            @Schema(
                    description =
                            "The MTN MoMo or Airtel Money statement as CSV text, or the SMS lines pasted one after another")
            String text) {}

    @Schema(name = "LendingMomoRecord", description = "A repayment or deposit a statement line matched (issue #1147)")
    record MatchedRecord(
            @Schema(allowableValues = {"loan_repayment", "savings_deposit"})
            String kind,

            @Schema(description = "The transaction's id") UUID id,

            @Schema(description = "The loan's id (loan_repayment) or the savings account's (savings_deposit)")
            UUID parentId,

            @Schema(description = "The branch of that loan or savings account, whose permissions decide its reversal")
            UUID branchId,

            @Schema(description = "The receipt number, else the loan or account number")
            String ref,

            @Schema(allowableValues = {"cash", "mtn_momo", "airtel_money"})
            String paymentMethodKey,

            long amountMinor,
            LocalDate valueDate,
            String memberNo,
            String memberName) {}

    @Schema(name = "LendingMomoLine", description = "One payment into the mobile money line, read from the statement")
    record Line(
            @Schema(description = "The line or message of the text it was read from, from 1")
            int line,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(allowableValues = {"mtn", "airtel"})
            String provider,

            @JsonInclude(JsonInclude.Include.NON_NULL) String transactionId,
            long amountMinor,

            @Schema(description = "As the statement shows it, in the business's time")
            LocalDateTime paidAt,

            @Schema(
                    description = "False when the statement gives this line a date only: paid_at is then the start of"
                            + " that day, not a time to show")
            boolean hasTime,

            @JsonInclude(JsonInclude.Include.NON_NULL) String senderName,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "The last four digits only")
            String senderPhone,

            @Schema(allowableValues = {"matched", "wrong_method", "unmatched"})
            String status,

            @JsonInclude(JsonInclude.Include.NON_NULL) MatchedRecord record,

            @Schema(description = "What agreed: amount, day, phone, name, time")
            List<String> reasons,

            @Schema(
                    description = "A line with a date and no time or id, with the amount, day and sender of a line"
                            + " above it: kept, but it may be the same payment")
            boolean possibleDuplicate) {}

    @Schema(name = "LendingMomoSkipped", description = "A line of the text not read, and why")
    record Skipped(
            int line,

            @Schema(
                    allowableValues = {
                        "not_money_in",
                        "not_completed",
                        "unreadable",
                        "no_date",
                        "future_date",
                        "duplicate"
                    })
            String reason) {}

    @Schema(
            name = "LendingMomoMatch",
            description = "A mobile money statement matched to repayments and deposits (ADR-175)")
    record Answer(
            String currency,
            @Schema(allowableValues = {"csv", "sms"}) String format,
            @JsonInclude(JsonInclude.Include.NON_NULL) LocalDate from,
            @JsonInclude(JsonInclude.Include.NON_NULL) LocalDate to,
            int matched,
            int wrongMethod,
            int unmatched,

            @Schema(description = "Every payment read, oldest first")
            List<Line> lines,

            @Schema(description = "Mobile money repayments and deposits saved that no statement line matched")
            List<MatchedRecord> notOnStatement,

            List<Skipped> skipped) {}

    @PostMapping(path = "/momo-match", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("lending.loans.read")
    @Operation(
            summary = "Match a mobile money statement to loan repayments and savings deposits (issue #1147)",
            operationId = "matchLendingMomoStatement",
            description =
                    "ADR-175: reads the payments into the line from an MTN MoMo or Airtel Money CSV export or pasted SMS"
                            + " lines by fixed rules (lines it cannot read are listed as skipped, never guessed) and matches"
                            + " each, on the exact amount within a day either side, to a mobile money repayment (branches of"
                            + " lending.loans.read) or deposit (branches of lending.savings.read), by the member's phone and"
                            + " name first (matched), else to a cash one (wrong_method: reverse it and record it again), else"
                            + " unmatched. Stores nothing; the sender's number is masked. 404 for a branch outside the scope;"
                            + " 422 statement_empty, statement_too_large, statement_too_long (more than 62 days)")
    ResponseEntity<Answer> match(@Valid @RequestBody Request body) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(service.match(body.branchId(), body.text()));
    }
}
