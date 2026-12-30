package com.rincoltech.bms.core.approvals;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import java.util.UUID;

/**
 * The 202 body of a route whose action now waits for a second person (ADR-091 decision 5): nothing changed yet, and the request is
 * on Approvals, where its maker can see or cancel it.
 */
@Schema(name = "ApprovalWaiting")
public record ApprovalWaiting(
        @Schema(description = "The pending approval request", requiredMode = Schema.RequiredMode.REQUIRED)
        UUID approvalId,

        @Schema(description = "The action type, as on the request", requiredMode = Schema.RequiredMode.REQUIRED)
        String actionType,

        @Schema(description = "The amount the checker sees, in minor units")
        Long amountMinor,

        String currency,

        @JsonInclude(JsonInclude.Include.NON_NULL)
        @Schema(
                description =
                        "Absent while the request waits. Only on an entry sent again after its first answer was forgotten"
                                + " (ADR-249): how the request ended, rejected, cancelled, expired or stale")
        String status) {

    public ApprovalWaiting(UUID approvalId, String actionType, Long amountMinor, String currency) {
        this(approvalId, actionType, amountMinor, currency, null);
    }
}
