package com.rincoltech.bms.lending.loans.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** Request and response bodies of {@code /api/v1/lending/loans} (chapter 7 section 7.11.13). */
final class LoanApi {

    static final String PURPOSES = "business|school_fees|medical|agriculture|household|construction|other";

    /** The largest amount any money field accepts, in minor units (the same bound as loan products). */
    static final long MAX_MONEY_MINOR = 1_000_000_000_000_000L;

    /** Guarantors or pledged items per loan; each pledged item is a row lock held for the whole request. */
    static final int MAX_PARTIES = 20;

    private LoanApi() {}

    @Schema(name = "CreateLoanRequest")
    record CreateLoanRequest(
            @NotNull UUID memberId,
            @NotNull UUID productId,
            @NotNull @Positive @Max(MAX_MONEY_MINOR) Long requestedPrincipalMinor,

            @Positive @Schema(description = "Defaults to the product's default term")
            Integer requestedTermCount,

            @NotNull @Pattern(regexp = PURPOSES) String purposeCategory,
            @Size(max = 300) String purposeText,
            LocalDate proposedDisbursementDate,

            @Schema(
                    description =
                            "The request from the public link this application answers; it is marked taken (ADR-256)")
            UUID loanRequestId) {}

    @Schema(name = "UpdateLoanRequest", description = "Draft only; omitted fields are unchanged")
    record UpdateLoanRequest(
            @Positive @Max(MAX_MONEY_MINOR) Long requestedPrincipalMinor,
            @Positive Integer requestedTermCount,
            @Pattern(regexp = PURPOSES) String purposeCategory,
            @Size(max = 300) String purposeText,
            LocalDate proposedDisbursementDate) {}

    @Schema(name = "LoanGuarantorInput")
    record GuarantorInput(
            @NotNull UUID memberId,
            @NotNull @Positive @Max(MAX_MONEY_MINOR) Long guaranteedAmountMinor,
            @Size(max = 60) String relationship) {}

    @Schema(name = "SetLoanGuarantorsRequest")
    record GuarantorsRequest(
            @NotNull @Valid @Size(max = MAX_PARTIES) List<GuarantorInput> guarantors) {}

    @Schema(name = "LoanPledgeInput")
    record PledgeInput(
            @NotNull UUID collateralId,

            @NotNull @Positive @Max(MAX_MONEY_MINOR) @Schema(description = "At most the item's value")
            Long pledgedValueMinor) {}

    @Schema(name = "SetLoanCollateralRequest")
    record PledgesRequest(
            @NotNull @Valid @Size(max = MAX_PARTIES) List<PledgeInput> collateral) {}

    @Schema(name = "LoanNoteRequest")
    record NoteRequest(@NotBlank @Size(max = 1000) String note) {}

    @Schema(name = "LoanDecisionRequest")
    record DecisionRequest(
            @NotNull @Pattern(regexp = "approve|reject") String decision,

            @Positive
            @Max(MAX_MONEY_MINOR)
            @Schema(description = "Approve only; defaults to the requested principal, never above it")
            Long approvedPrincipalMinor,

            @Positive @Schema(description = "Approve only; defaults to the requested term, never above it")
            Integer approvedTermCount,

            @Size(max = 1000) @Schema(description = "Required on reject")
            String note) {}

    @Schema(name = "LoanGuarantor")
    record Guarantor(UUID memberId, String memberNo, long guaranteedAmountMinor, String relationship, String status) {}

    @Schema(name = "LoanPledge")
    record Pledge(UUID collateralId, String collateralType, long pledgedValueMinor, Long collateralValueMinor) {}

    @Schema(name = "LoanScheduleItem")
    record ScheduleItem(
            int no, LocalDate dueDate, long principalMinor, long interestMinor, long feeMinor, long totalMinor) {}

    @Schema(name = "Loan")
    record LoanResponse(
            UUID id,
            String loanNo,
            UUID branchId,
            UUID memberId,
            String memberNo,

            @Schema(description = "Issue #1405: the borrower's name, as the loan list shows it to the same reader")
            String memberName,

            UUID productId,
            String productCode,
            UUID productVersionId,
            UUID officerUserId,
            String status,
            String channel,
            String purposeCategory,
            String purposeText,
            String currency,
            long requestedPrincipalMinor,
            int requestedTermCount,
            Long approvedPrincipalMinor,
            Integer approvedTermCount,
            String termUnit,
            String interestMethod,
            int interestRateBp,
            String rateUnit,
            String repaymentPattern,
            String instalmentFrequency,
            LocalDate proposedDisbursementDate,
            UUID submittedBy,
            Instant submittedAt,
            UUID appraisedBy,
            UUID approvedBy,
            Instant approvedAt,
            String rejectedReason,
            String cancelledReason,
            List<Guarantor> guarantors,
            List<Pledge> collateral,

            @Schema(
                    description = "FR-ORG-03, FR-ORG-06: from the requested (once approved, the approved) terms and the"
                            + " proposed (else today's) date; display only")
            List<ScheduleItem> provisionalSchedule,

            @Schema(description = "Balances, DPD and dates once disbursed (FR-DIS-04, R-DPD); zeros before")
            ServicingApi.LoanBalances balances,

            @Schema(description = "Issue #918: the loan it renewed and the loan that renewed it; null when neither")
            RenewalApi.Links renewal,

            UUID createdBy,
            Instant createdAt,
            Instant updatedAt,
            int version) {}

    @Schema(name = "LoanListItem")
    record LoanListItem(
            UUID id,
            String loanNo,
            UUID branchId,
            UUID memberId,
            String memberNo,
            String memberName,
            String status,
            String purposeCategory,
            long requestedPrincipalMinor,
            int requestedTermCount,
            Long approvedPrincipalMinor,
            String currency,
            UUID officerUserId,
            LocalDate disbursedOn,
            long totalOutstandingMinor,
            int daysPastDue,
            LocalDate nextDueDate,

            @Schema(
                    description =
                            "Issue #1405: the days late worked out from the schedule as it is read, only in a list of"
                                    + " one member's loans (member_id); absent otherwise. days_past_due is the stored figure")
            Integer daysLateNow,

            Instant createdAt) {

        LoanListItem withDaysLateNow(int days) {
            return new LoanListItem(
                    id,
                    loanNo,
                    branchId,
                    memberId,
                    memberNo,
                    memberName,
                    status,
                    purposeCategory,
                    requestedPrincipalMinor,
                    requestedTermCount,
                    approvedPrincipalMinor,
                    currency,
                    officerUserId,
                    disbursedOn,
                    totalOutstandingMinor,
                    daysPastDue,
                    nextDueDate,
                    days,
                    createdAt);
        }
    }

    @Schema(
            name = "LoanTotals",
            description = "Issue #1404: the running loans of the branches listed, in one currency, whatever the other"
                    + " filters; the sums of the same rows' total_outstanding_minor and arrears")
    record LoanTotals(
            String currency,

            @Schema(description = "Active loans") int loans,

            @Schema(description = "Principal, interest, fees and penalties still owed on them")
            long owedMinor,

            @Schema(description = "Of those, the loans with a payment past its day")
            int lateLoans,

            @Schema(description = "What is past its day on them")
            long lateMinor) {}

    @Schema(name = "LoanPage")
    record LoanPage(
            List<LoanListItem> items,
            String nextCursor,

            @Schema(
                    description = "Issue #1404: on the first page of order=collect without a search, one per currency;"
                            + " absent otherwise")
            List<LoanTotals> totals,

            @Schema(description = "With totals: the business date they are for")
            @JsonInclude(JsonInclude.Include.NON_NULL)
            LocalDate asOf,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "MemberLoanPosition", description = "Issue #1404: what one member owes on their running loans")
    record MemberPosition(
            UUID memberId,
            String currency,
            int loans,
            long owedMinor,

            @Schema(description = "The most days any of them is late; 0 when none is")
            int daysPastDue) {}

    @Schema(name = "MemberLoanPositions")
    record MemberPositions(List<MemberPosition> items) {}

    @Schema(
            name = "LoanHomeSummary",
            description =
                    "The Lending card on Home (issue #471, ADR-072): active loans in the caller's lending.loans.read"
                            + " scope and in the business's currency, read live from the schedule, not from the nightly arrears run")
    record HomeSummary(
            @Schema(description = "The business date the figures are for")
            LocalDate date,

            String currency,

            @Schema(description = "Loans with an instalment due today that is not fully paid")
            int dueTodayCount,

            @Schema(description = "What is still owed on the instalments due today")
            long dueTodayMinor,

            @Schema(description = "Loans with an instalment due before today that is not fully paid")
            int inArrearsCount,

            @Schema(description = "What is still owed on the instalments due before today")
            long inArrearsMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "LoanStatusChange")
    record StatusChange(String fromStatus, String toStatus, UUID changedBy, String reason, Instant at) {}

    @Schema(name = "LoanStatusHistory")
    record StatusHistory(List<StatusChange> items) {}
}
