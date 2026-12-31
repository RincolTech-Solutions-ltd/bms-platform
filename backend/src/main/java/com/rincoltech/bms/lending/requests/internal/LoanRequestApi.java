package com.rincoltech.bms.lending.requests.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** The bodies of the loan request routes (chapter 7 section 7.11.13a). */
final class LoanRequestApi {

    /** The purposes and the largest amount of a loan application, so that every request can become one. */
    static final String PURPOSES = "business|school_fees|medical|agriculture|household|construction|other";

    static final long MAX_MONEY_MINOR = 1_000_000_000_000_000L;

    private LoanRequestApi() {}

    @Schema(name = "PublicLoanRequestPage", description = "What the public page needs to show itself")
    record PublicPage(
            @Schema(description = "False when the link is off or the business takes no requests")
            boolean open,

            String businessName,
            String currency) {}

    @Schema(name = "PublicLoanRequestForm")
    record Form(
            @NotNull @Schema(description = "Made by the page for what is typed now; the same key again changes nothing")
            UUID requestKey,

            @NotBlank @Size(max = 120) String fullName,
            @NotBlank @Size(max = 30) String phone,
            @NotNull @Positive @Max(MAX_MONEY_MINOR) Long amountMinor,
            @NotNull @Pattern(regexp = PURPOSES) String purposeCategory,

            @Size(max = 200) @Schema(description = "Needed when the purpose is other")
            String purposeText,

            @NotNull @Min(1) @Max(520) Integer termCount,
            @NotNull @Pattern(regexp = "week|month") String termUnit) {}

    @Schema(
            name = "PublicLoanRequestAccepted",
            description = "The same words whatever the business knows of the number")
    record Accepted(String message) {}

    @Schema(name = "LoanRequestSummary")
    record Summary(
            @Schema(description = "The link takes requests") boolean open,

            @Schema(description = "The page on the business's own address")
            String link,

            @Schema(description = "Requests nobody has answered")
            long waiting) {}

    @Schema(name = "LoanRequestSettingsRequest")
    record SettingsRequest(@NotNull Boolean open) {}

    @Schema(name = "LoanRequestListItem")
    record Item(
            UUID id,
            String status,
            String fullName,
            long amountMinor,
            String currency,
            String purposeCategory,
            String purposeText,
            int termCount,
            String termUnit,
            int timesSent,
            Instant firstSentAt,
            Instant lastSentAt) {}

    @Schema(name = "LoanRequestPage")
    record Page(List<Item> items, String nextCursor) {}

    @Schema(name = "LoanRequestMember", description = "A member whose main phone number is the one in the request")
    record Match(UUID memberId, String memberNo, String fullName, String status) {}

    @Schema(name = "LoanRequestVersion", description = "What an open request said before a later sending changed it")
    record Version(
            Instant sentAt,
            String fullName,
            long amountMinor,
            String currency,
            String purposeCategory,
            String purposeText,
            int termCount,
            String termUnit) {}

    @Schema(name = "LoanRequest")
    record Detail(
            UUID id,
            String status,
            String fullName,
            @Schema(description = "E.164") String phone,
            long amountMinor,
            String currency,
            String purposeCategory,
            String purposeText,
            int termCount,
            String termUnit,
            int timesSent,
            Instant firstSentAt,
            Instant lastSentAt,

            @Schema(
                    description = "What it said before it was changed, the oldest first: the first version and the last"
                            + " four; empty when it was never changed")
            List<Version> earlier,

            Instant decidedAt,
            String decidedByName,
            UUID loanId,
            String loanNo,
            @Schema(description = "The number is blocked") boolean blocked,

            @Schema(description = "Members with this number whom the caller may read")
            List<Match> members,

            @Schema(description = "A member with this number belongs to a branch the caller may not read")
            boolean memberElsewhere) {}

    @Schema(name = "RefuseLoanRequest")
    record RefuseRequest(
            @Schema(description = "Also drop whatever this number sends from now on")
            Boolean blockPhone) {}

    @Schema(name = "BlockedLoanRequestPhone")
    record Blocked(UUID id, String phone, Instant blockedAt, String blockedByName) {}

    @Schema(name = "BlockedLoanRequestPhones")
    record BlockedList(List<Blocked> items) {}
}
