package com.rincoltech.bms.retail.cashbook.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Bodies of the {@code /retail} cash book routes (chapter 7 section 7.11.21; ADR-022). A field
 * marked {@link #PROFIT_ONLY} is absent, not null, without {@code retail.profit.read} in the
 * record's branch: it is a savings amount, the suggestion, a cash restock total or a figure that
 * embeds one of them (ADR-022 decision 13).
 */
final class CashbookApi {

    static final String VOID_LANDS_ON =
            "Issue #1132, ADR-166: the day a void of this record made now by the caller would correct: the record's own"
                    + " day when it is earlier, its till is not closed (cash records only), it is within 7 days or the"
                    + " caller may back-date, and its month is open; else today. Absent when the record is voided or"
                    + " imported, or the caller may not void it.";
    static final String PROFIT_ONLY = "Present only with retail.profit.read in the record's branch";
    /** Issue #814: the day's savings on the expected-to-bank answer. */
    static final String SAVINGS_LINE = "Present with retail.profit.read in the branch, or while the owner's setting"
            + " salespeople_see_savings_amount is on (issue #814, ADR-115 decision 11)";
    /** Issue #799: a saved day's suggestion is sent to no one; only a voided record keeps it, for profit read. */
    static final String SAVED_DAY_SUGGESTION =
            "Present only with retail.profit.read in the record's branch and only on a voided record: an active record"
                    + " is a saved day, whose suggestion is sent to no one (issue #799)";

    static final long MAX_MINOR = 10_000_000_000_000L;
    static final String DATE_REASON = "Why the entry has a date before today; needed then, and only a holder of"
            + " retail.entry.backdate may send such a date (ADR-120). Leave the date out and the server dates it today";

    /** The reason of an expense or of savings (ADR-137): asked of the owner for an earlier day, optional for a recent one. */
    static final String RECENT_DATE_REASON =
            "Why the entry has a date before today. Anyone who records it may choose today or one of"
                    + " the last 7 days with no reason (optional, 300 characters at most); an older day, with a reason of 3 or more"
                    + " characters, is for a holder of retail.entry.backdate (ADR-137, ADR-120). A day whose cash was banked, or before the"
                    + " shop's first live day, is refused. Leave the date out and the server dates it today";

    private CashbookApi() {}

    // ------------------------------------------------------------------------------------ setup

    @Schema(name = "RetailCashExpenseItem")
    record ExpenseItem(UUID id, String name, boolean requiresExplanation, boolean active, int version) {}

    @Schema(name = "RetailCashExpenseCategory")
    record ExpenseCategory(
            UUID id,
            String name,
            UUID expenseAccountId,
            boolean active,
            int sortOrder,
            int version,
            List<ExpenseItem> items) {}

    @Schema(name = "RetailCashExpenseCategoryList")
    record ExpenseCategoryList(List<ExpenseCategory> items) {}

    @Schema(name = "RetailCashCategoryRequest")
    record CategoryRequest(@NotBlank @Size(max = 100) String name, UUID expenseAccountId) {}

    @Schema(name = "RetailCashCategoryPatch")
    record CategoryPatch(
            @Size(max = 100) String name,

            @Schema(description = "A postable expense account; send the nil UUID to go back to operating expenses")
            UUID expenseAccountId,

            Boolean active,
            Integer sortOrder) {}

    @Schema(name = "RetailCashItemRequest")
    record ItemRequest(@NotBlank @Size(max = 100) String name, Boolean requiresExplanation, Boolean reuseExisting) {}

    @Schema(name = "RetailCashItemPatch")
    record ItemPatch(@Size(max = 100) String name, Boolean requiresExplanation, Boolean active) {}

    @Schema(name = "RetailCashParty")
    record Party(UUID id, String name, String contact, String kind, boolean active) {}

    @Schema(name = "RetailCashPartyPage")
    record PartyPage(List<Party> items, String nextCursor) {}

    @Schema(name = "RetailCashPartyRequest")
    record PartyRequest(
            @NotBlank @Size(max = 200) String name,
            @Size(max = 100) String contact,

            @NotBlank @Schema(allowableValues = {"owner", "staff", "related_entity", "supplier", "other"})
            String kind,

            @Schema(
                    description =
                            "Issue #1039, ADR-147: when a party of this kind and name (case blind, trimmed) is switched"
                                    + " off, true switches that same party back on and answers it (200) instead of 409 party_switched_off;"
                                    + " it needs retail.expense.manage. Ignored when no switched-off party has the name.")
            Boolean switchOn,

            @Schema(description = NewRecordRefs.CLIENT_REF_DOC)
            UUID clientRef) {}

    @Schema(name = "RetailCashVoidRequest")
    record VoidRequest(
            @Size(max = 300)
            @Schema(
                    description =
                            "Needed while the Owner asks for reasons; optional when require_change_reasons is off, and then 'Voided' is kept (ADR-148)")
            String reason) {}

    // ---------------------------------------------------------------------------------- savings

    @Schema(name = "RetailSavingsSuggestion")
    record SavingsSuggestion(
            UUID branchId,
            LocalDate businessDate,
            long totalSoldMinor,

            @Schema(description = "Opaque; echo it on the create call", requiredMode = Schema.RequiredMode.REQUIRED)
            String suggestionToken,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY + "; absent for every caller once the day has an active savings record"
                            + " (issue #799)")
            Long suggestedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long dailyProfitMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = PROFIT_ONLY + "; the branch's expenses recorded for the day, voided ones left out")
            Long dayExpensesMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY + "; the most the day may save, never below 0: profit less expenses, or"
                            + " the profit alone with savings_basis before (issue #1065); for a saved day, under the"
                            + " rate and basis the record was saved with")
            Long availableMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) UUID existingId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            PROFIT_ONLY + ", or for a record made while salespeople_see_savings_amount is on (ADR-115)"
                                    + "; the amount of the active record for the day, if any")
            Long existingAmountMinor,

            @Schema(
                    description = "True when this caller may save an amount different from the suggestion: with"
                            + " retail.savings.overwrite, or with salespeople_see_savings_amount on when no saved record of"
                            + " the day was voided (replacing a saved amount needs retail.savings.overwrite; ADR-115);"
                            + " false once the day has an active savings record (issue #799)")
            boolean mayChangeAmount,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY + "; the tenant's savings rate in basis points (5000 is half), the one"
                            + " the suggestion used, so the screen can explain it (issue #1001); set by the Owner"
                            + " since issue #1065; for a saved day, the rate the record was saved under (5000 for a"
                            + " record made before V166)")
            Integer savingsRateBp,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY + "; what the suggestion and the cap were taken from: after (profit less"
                            + " expenses) or before (profit before expenses), the Owner's setting (issue #1065); for a"
                            + " saved day, the basis the record was saved under (after for a record made before V166)",
                    allowableValues = {"after", "before"})
            String savingsBasis) {}

    @Schema(name = "RetailSavingsRequest")
    record SavingsRequest(
            UUID branchId,
            LocalDate businessDate,

            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            String suggestionToken,

            @PositiveOrZero @Max(MAX_MINOR) @Schema(description = "Needs retail.profit.read; omit to take the default")
            Long amountMinor,

            @Size(max = 300) @Schema(description = "Optional, even when the amount differs from the suggestion")
            String overwriteReason,

            @Size(max = 300) @Schema(description = RECENT_DATE_REASON)
            String dateReason,

            @Valid OfflineEntry offline) {

        /** An earlier day the owner chose, with its reason, is judged as sent online (ADR-067 decision 13). */
        SavingsRequest {
            offline = OfflineEntry.unlessChosen(offline, dateReason);
        }

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        SavingsRequest forKey() {
            return new SavingsRequest(
                    branchId, businessDate, suggestionToken, amountMinor, overwriteReason, dateReason, null);
        }
    }

    @Schema(name = "RetailSavings")
    record Savings(
            UUID id,
            UUID branchId,
            LocalDate businessDate,
            String currency,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long amountMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = SAVED_DAY_SUGGESTION)
            Long suggestedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Boolean overwritten,

            long totalSoldMinor,
            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailSavingsPage")
    record SavingsPage(List<Savings> items, String nextCursor) {}

    // JUSTIFICATION-A3: issue #827 asks for four nested levels with a total each; one record per level is the smallest
    // shape.
    /**
     * Issue #827: the active savings records a seller may see, grouped by shop, year, month and the person who saved, with
     * the sum of the amount saved at each level. Amounts saved only: no profit, no suggestion, no sales.
     */
    @Schema(name = "RetailSavingsGroups")
    record SavingsGroups(
            long totalMinor,
            List<SavingsShop> shops,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "RetailSavingsShop")
    record SavingsShop(UUID branchId, long totalMinor, List<SavingsYear> years) {}

    @Schema(name = "RetailSavingsYear")
    record SavingsYear(int year, long totalMinor, List<SavingsMonth> months) {}

    @Schema(name = "RetailSavingsMonth")
    record SavingsMonth(@Schema(description = "1 to 12") int month, long totalMinor, List<SavingsPerson> people) {}

    @Schema(name = "RetailSavingsPerson")
    record SavingsPerson(
            @Schema(description = "Null on a record brought in from an earlier system with no person")
            UUID userId,

            String name,
            long totalMinor,
            List<SavedDay> records) {}

    @Schema(name = "RetailSavedDay")
    record SavedDay(UUID id, LocalDate businessDate, long amountMinor) {}

    // --------------------------------------------------------------------------------- banking

    @Schema(name = "RetailBankingExpected")
    record BankingExpected(
            UUID branchId,
            LocalDate businessDate,
            long cashTakingsMinor,
            long cashSaleVoidsMinor,
            long expenseVoidsMinor,
            long advanceVoidsMinor,
            long repaymentVoidsMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long cashPurchasesMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = SAVINGS_LINE)
            Long savingsMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY
                            + "; without it the voids are folded into expected_after_savings_minor only (issue #847)")
            Long savingsVoidsMinor,

            long expensesMinor,
            long advancesOutMinor,
            long repaymentsInMinor,

            @Schema(
                    description = "Takings less voids, expenses and advances paid out, plus repayments; before"
                            + " cash purchases and savings, so it carries no cost and no profit")
            long cashExpectedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long expectedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #814, ADR-115 decision 11: cash expected less the day's savings (plus their voids),"
                                    + " never less the cash purchases; present only without retail.profit.read, while the owner's"
                                    + " setting salespeople_see_savings_amount is on. Below zero when the savings are more"
                                    + " than the cash expected; the form then shows 0 and says so (issue #847)")
            Long expectedAfterSavingsMinor,

            long bankedSoFarMinor) {}

    @Schema(name = "RetailBankingRequest")
    record BankingRequest(
            UUID branchId,
            LocalDate businessDate,
            @NotNull @Positive @Max(MAX_MINOR) Long amountMinor,
            Instant bankedAt,
            @Size(max = 100) String reference,

            @Size(max = 300) @Schema(description = DATE_REASON)
            String dateReason,

            @Valid OfflineEntry offline) {

        /** An earlier day the owner chose, with its reason, is judged as sent online (ADR-067 decision 13). */
        BankingRequest {
            offline = OfflineEntry.unlessChosen(offline, dateReason);
        }

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        BankingRequest forKey() {
            return new BankingRequest(branchId, businessDate, amountMinor, bankedAt, reference, dateReason, null);
        }
    }

    @Schema(name = "RetailBanking")
    record Banking(
            UUID id,
            UUID branchId,
            LocalDate businessDate,
            String currency,
            long amountMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long expectedMinor,

            Instant bankedAt,
            String reference,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long differenceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY,
                    allowableValues = {"ok", "shortfall", "surplus", "not_banked"})
            String flag,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            List<String> warnings,

            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailBankingPage")
    record BankingPage(List<Banking> items, String nextCursor) {}

    // ----------------------------------------------------------------------------- withdrawals

    @Schema(name = "RetailWithdrawalRequest")
    record WithdrawalRequest(
            UUID branchId,
            LocalDate businessDate,
            @NotNull @Positive @Max(MAX_MINOR) Long amountMinor,
            Instant withdrawnAt,
            @Size(max = 300) String purpose,

            @Size(max = 300) @Schema(description = DATE_REASON)
            String dateReason,

            @Valid OfflineEntry offline) {

        /** An earlier day the owner chose, with its reason, is judged as sent online (ADR-067 decision 13). */
        WithdrawalRequest {
            offline = OfflineEntry.unlessChosen(offline, dateReason);
        }

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        WithdrawalRequest forKey() {
            return new WithdrawalRequest(branchId, businessDate, amountMinor, withdrawnAt, purpose, dateReason, null);
        }
    }

    @Schema(name = "RetailWithdrawal")
    record Withdrawal(
            UUID id,
            UUID branchId,
            LocalDate businessDate,
            String currency,
            long amountMinor,
            Instant withdrawnAt,
            String purpose,
            List<String> warnings,
            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailWithdrawalPage")
    record WithdrawalPage(List<Withdrawal> items, String nextCursor) {}

    // ---------------------------------------------------------------------------------- expenses

    @Schema(name = "RetailExpenseRequest")
    record ExpenseRequest(
            UUID branchId,
            LocalDate businessDate,
            @NotNull UUID categoryId,
            @NotNull UUID itemId,
            UUID partyId,
            @NotNull @Positive @Max(MAX_MINOR) Long amountMinor,
            @Size(max = 500) String explanation,
            UUID receiptDocumentId,

            @Size(max = 300) @Schema(description = RECENT_DATE_REASON)
            String dateReason,

            @Valid OfflineEntry offline,

            // Issue #1134 (ADR-167): left out of the key's hash when not sent, so a phone's request from before keeps
            // its key.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Where the money came from: cash (the shop's drawer, the default when not sent), savings"
                                    + " (the shop's savings; needs retail.profit.read at the shop) or bank (needs"
                                    + " retail.withdrawal.record). Savings and bank are refused above their balance.",
                    allowableValues = {"cash", "savings", "bank"})
            String paidFrom) {

        /** An earlier day the owner chose, with its reason, is judged as sent online (ADR-067 decision 13). */
        ExpenseRequest {
            offline = OfflineEntry.unlessChosen(offline, dateReason);
        }

        /**
         * What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13) and without its receipt
         * photo (issue #819, ADR-124): a phone that keeps an expense whose answer was lost drops the photo from the copy it
         * sends later, and that copy is the same expense under the same key.
         */
        ExpenseRequest forKey() {
            return new ExpenseRequest(
                    branchId,
                    businessDate,
                    categoryId,
                    itemId,
                    partyId,
                    amountMinor,
                    explanation,
                    null,
                    dateReason,
                    null,
                    paidFrom);
        }
    }

    @Schema(name = "RetailExpense")
    record Expense(
            UUID id,
            UUID branchId,
            LocalDate businessDate,
            UUID categoryId,
            String categoryName,
            UUID itemId,
            String itemName,
            UUID partyId,
            String partyName,
            String currency,
            long amountMinor,
            String explanation,
            UUID receiptDocumentId,
            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @Schema(
                    description = "Where the money came from (issue #1134): cash (the drawer), savings or bank",
                    allowableValues = {"cash", "savings", "bank"})
            String paidFrom,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailExpensePage")
    record ExpensePage(List<Expense> items, String nextCursor) {}

    // ---------------------------------------------------------------------------------- advances

    @Schema(name = "RetailAdvanceRequest")
    record AdvanceRequest(
            UUID branchId,
            LocalDate businessDate,
            @NotNull UUID partyId,
            UUID takenByPartyId,
            @NotNull @Positive @Max(MAX_MINOR) Long principalMinor,
            @Size(max = 300) String purpose,

            @Size(max = 300) @Schema(description = DATE_REASON)
            String dateReason,

            // Left out of the key's hash when absent, so a key stored before ADR-152 still replays (review of #1057).
            @JsonInclude(JsonInclude.Include.NON_NULL) @Valid
            OfflineEntry offline,

            // Left out of the key's hash when absent, so a key stored before ADR-154 still replays.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #1055 (ADR-154): the temporary id the phone gave this advance, so a repayment kept"
                                    + " on the phone before the advance was sent names it in its route. Made once under it")
            UUID clientRef) {

        /** An earlier day the owner chose, with its reason, is judged as sent online (issue #1055, ADR-152). */
        AdvanceRequest {
            offline = OfflineEntry.unlessChosen(offline, dateReason);
        }

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        AdvanceRequest forKey() {
            return new AdvanceRequest(
                    branchId,
                    businessDate,
                    partyId,
                    takenByPartyId,
                    principalMinor,
                    purpose,
                    dateReason,
                    null,
                    clientRef);
        }
    }

    @Schema(name = "RetailRepaymentRequest")
    record RepaymentRequest(
            @Schema(description = "The branch that receives the money; defaults to the advance's branch")
            UUID branchId,

            @NotNull @Positive @Max(MAX_MINOR) Long amountMinor,

            @NotBlank @Schema(allowableValues = {"cash", "mobile_money", "bank"})
            String method,

            LocalDate paidOn,

            @Size(max = 300) @Schema(description = DATE_REASON)
            String dateReason,

            // Left out of the key's hash when absent, so a key stored before ADR-152 still replays (review of #1057).
            @JsonInclude(JsonInclude.Include.NON_NULL) @Valid
            OfflineEntry offline) {

        /** An earlier day the owner chose, with its reason, is judged as sent online (issue #1055, ADR-152). */
        RepaymentRequest {
            offline = OfflineEntry.unlessChosen(offline, dateReason);
        }

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        RepaymentRequest forKey() {
            return new RepaymentRequest(branchId, amountMinor, method, paidOn, dateReason, null);
        }
    }

    @Schema(name = "RetailRepayment")
    record Repayment(
            UUID id,
            UUID advanceId,
            UUID branchId,
            String currency,
            long amountMinor,
            String method,
            LocalDate paidOn,

            @Schema(description = "The advance's balance after this repayment, on the create call only")
            @JsonInclude(JsonInclude.Include.NON_NULL)
            Long balanceMinor,

            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailAdvance")
    record Advance(
            UUID id,
            String advanceNo,
            UUID branchId,
            LocalDate businessDate,
            UUID partyId,
            String partyName,
            UUID takenByPartyId,
            String takenByName,
            String currency,
            long principalMinor,
            long repaidMinor,
            long balanceMinor,
            String purpose,
            String note,
            @JsonInclude(JsonInclude.Include.NON_NULL) List<Repayment> repayments,
            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailAdvancePage")
    record AdvancePage(List<Advance> items, String nextCursor) {}

    // JUSTIFICATION-A3: issue #1277's list of every repayment needs the advance and the person beside each repayment.
    /** Issue #1277: a repayment in the list of every repayment, with the advance and the person who repaid. */
    @Schema(name = "RetailRepaymentListed")
    record RepaymentListed(
            UUID id,
            UUID advanceId,
            String advanceNo,
            UUID partyId,
            String partyName,
            UUID branchId,
            String currency,
            long amountMinor,
            String method,
            LocalDate paidOn,
            UUID by,
            String byName,
            Instant at,
            boolean voided,
            Instant voidedAt,
            String voidReason,
            boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = VOID_LANDS_ON)
            LocalDate voidLandsOn) {}

    @Schema(name = "RetailRepaymentPage")
    record RepaymentPage(List<RepaymentListed> items, String nextCursor) {}

    // ----------------------------------------------------------------------------------- reports

    @Schema(name = "RetailCashDailyRow")
    record CashDay(
            UUID branchId,
            LocalDate businessDate,
            boolean ledgerBasis,
            boolean historical,
            long cashTakingsMinor,
            long cashSaleVoidsMinor,
            long expenseVoidsMinor,
            long advanceVoidsMinor,
            long repaymentVoidsMinor,
            long bankingVoidsMinor,
            long withdrawalVoidsMinor,
            long expensesMinor,
            long advancesOutMinor,
            long repaymentsInMinor,
            long withdrawalsInMinor,
            long bankedMinor,
            long cashExpectedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long cashPurchasesMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long savingsMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long savingsVoidsMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long openingMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long closingMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long otherMovementsMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long expectedToBankMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long unbankedRunningMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long dailyProfitMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "Issue #1146, ADR-172: what looks wrong on the day, each a code of"
                            + " GET /retail/reports/cash/why (opening_below_zero, banked_differs, unbanked_growing); empty"
                            + " when the day looks right. The app shows its one small Why? control only when it is not"
                            + " empty. " + PROFIT_ONLY)
            List<String> checks,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY + "; the banking report's flag of the day (issue #1164)",
                    allowableValues = {"ok", "shortfall", "surplus", "not_banked"})
            String bankingFlag,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            PROFIT_ONLY
                                    + "; the banking report's difference of the day, banked less expected to bank (issue #1164)")
            Long bankingDifferenceMinor) {}

    @Schema(name = "RetailCashDailyReport")
    record CashDailyReport(
            LocalDate from,
            LocalDate to,
            String currency,
            List<CashDay> items,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "RetailCashGapSignal", description = "Something that looks wrong on the day (issue #1146, ADR-172)")
    record GapSignal(
            @Schema(allowableValues = {"opening_below_zero", "banked_differs", "unbanked_growing"})
            String code,

            @Schema(description = "The opening below zero, banked less expected, or the unbanked running total")
            long amountMinor,

            @Schema(description = "unbanked_growing: the days with nothing banked; else 0")
            int days,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "opening_below_zero: the day the cash went below zero and stayed there, when among the last 31 days with movement")
            LocalDate since) {}

    @Schema(
            name = "RetailCashGapCause",
            description = "One likely cause, worked out by a fixed rule (issue #1146, ADR-172)")
    record GapCause(
            @Schema(
                    allowableValues = {
                        "cash_expense_on_small_day",
                        "cash_restock_on_small_day",
                        "cash_sale_like_mobile_money",
                        "banking_not_recorded",
                        "entered_late"
                    })
            String code,

            @Schema(description = "The signal it explains") String signal,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The record's day; for banking_not_recorded the last banking, absent when never")
            LocalDate businessDate,

            long amountMinor,

            @Schema(allowableValues = {"expense", "restock", "sale", "savings", "banking"})
            String recordKind,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The record to open to fix it; absent for banking_not_recorded")
            UUID recordId,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "entered_late: the day it was entered")
            LocalDate enteredOn,

            @Schema(description = "The cause in plain words")
            String words) {}

    @Schema(name = "RetailCashGapExplanation")
    record GapExplanation(
            UUID branchId,
            LocalDate businessDate,
            String currency,
            List<GapSignal> signals,

            @Schema(description = "Most likely first, at most 5")
            List<GapCause> causes) {}

    // JUSTIFICATION-A3: the request and answer of the new mobile money statement match (#1147, ADR-175).
    @Schema(name = "RetailMomoMatchRequest")
    record MomoMatchRequest(
            @Schema(description = "Left out only when the caller's scope holds one branch")
            UUID branchId,

            @NotBlank
            @Size(max = 500000)
            @Schema(
                    description =
                            "The MTN MoMo or Airtel Money statement as CSV text, or the SMS lines pasted one after another")
            String text) {}

    @Schema(name = "RetailMomoRecord", description = "A record of the shop a statement line matched (issue #1147)")
    record MomoRecord(
            @Schema(allowableValues = {"sale", "credit_payment", "account_payment"})
            String kind,

            @Schema(
                    description =
                            "The sale's id (sale), the payment's (credit_payment) or the receipt's (account_payment)")
            UUID id,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The sale to open: the sale itself, or the credit sale a payment was made on")
            UUID saleId,

            @Schema(description = "The sale number or the receipt number")
            String ref,

            @Schema(allowableValues = {"cash", "mobile_money"})
            String method,

            long amountMinor,
            LocalDate businessDate) {}

    @Schema(name = "RetailMomoLine", description = "One payment into the mobile money line, read from the statement")
    record MomoLine(
            @Schema(description = "The line or message of the text it was read from, from 1")
            int line,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(allowableValues = {"mtn", "airtel"})
            String provider,

            @JsonInclude(JsonInclude.Include.NON_NULL) String transactionId,
            long amountMinor,

            @Schema(description = "As the statement shows it, in the business's time")
            java.time.LocalDateTime paidAt,

            @Schema(
                    description = "False when the statement gives this line a date only: paid_at is then the start of"
                            + " that day, not a time to show")
            boolean hasTime,

            @JsonInclude(JsonInclude.Include.NON_NULL) String senderName,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "The last four digits only")
            String senderPhone,

            @Schema(allowableValues = {"matched", "wrong_method", "unmatched"})
            String status,

            @JsonInclude(JsonInclude.Include.NON_NULL) MomoRecord record,

            @Schema(description = "What agreed: amount, day, phone, name, time")
            List<String> reasons,

            @Schema(
                    description = "A line with a date and no time or id, with the amount, day and sender of a line"
                            + " above it: kept, but it may be the same payment")
            boolean possibleDuplicate) {}

    @Schema(name = "RetailMomoSkipped", description = "A line of the text not read, and why")
    record MomoSkipped(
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
            name = "RetailMomoMatch",
            description = "A mobile money statement matched to a shop's money (issue #1147, ADR-175)")
    record MomoMatch(
            UUID branchId,
            String currency,
            @Schema(allowableValues = {"csv", "sms"}) String format,
            @JsonInclude(JsonInclude.Include.NON_NULL) LocalDate from,
            @JsonInclude(JsonInclude.Include.NON_NULL) LocalDate to,
            int matched,
            int wrongMethod,
            int unmatched,

            @Schema(description = "Every payment read, oldest first")
            List<MomoLine> lines,

            @Schema(description = "Mobile money sales and payments saved in the shop that no statement line matched")
            List<MomoRecord> notOnStatement,

            List<MomoSkipped> skipped) {}

    @Schema(name = "RetailBankingEntry")
    record BankingEntry(UUID id, long amountMinor, Instant bankedAt, UUID by, String byName, boolean voided) {}

    @Schema(name = "RetailBankingDay")
    record BankingDay(
            UUID branchId,
            LocalDate businessDate,
            boolean historical,
            long cashExpectedMinor,
            long bankedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long expectedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long differenceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = PROFIT_ONLY,
                    allowableValues = {"ok", "shortfall", "surplus", "not_banked"})
            String flag,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = PROFIT_ONLY + "; absent on an imported day")
            Long unbankedRunningMinor,

            List<BankingEntry> entries) {}

    @Schema(name = "RetailBankingReport")
    record BankingReport(LocalDate from, LocalDate to, String currency, List<BankingDay> items) {}

    @Schema(name = "RetailExpenseGroup")
    record ExpenseGroup(String key, String label, UUID branchId, long totalMinor, long count) {}

    @Schema(name = "RetailExpenseReport")
    record ExpenseReport(
            LocalDate from,
            LocalDate to,
            String currency,
            String groupBy,
            long totalMinor,
            long count,
            List<ExpenseGroup> items,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    // JUSTIFICATION-A3: the new route's answer (issue #1868); no existing record carries one step of a cash list.
    /**
     * One row of a step of a cash list (issue #1868, FR-RET-158): a shop, a person, a year, a month, a day, a category or an item,
     * with what its records come to.
     */
    @Schema(name = "RetailCashStep")
    record CashStep(
            @Schema(
                    description = "The shop, person, category or item id, or the year (2026), month (2026-10) or day;"
                            + " the nil id for records that name no person, category or item")
            String key,

            String label,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "A year, a month or a day: its first day")
            LocalDate from,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "A year, a month or a day: its last day")
            LocalDate to,

            @Schema(description = "The records counted, voided ones left out")
            long count,

            long voidedCount,

            @Schema(description = "Of the records counted, those brought in from the old app")
            long importedCount,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "What the records counted come to; absent when the caller may not see the amount"
                            + " of one of them (savings, ADR-115)")
            Long totalMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Advances only: what is still owed of the advances counted")
            Long owedMinor) {}

    @Schema(name = "RetailCashSteps")
    record CashSteps(
            String list,
            String level,
            String currency,
            List<CashStep> items,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "RetailSavingsDay")
    record SavingsDay(
            UUID branchId,
            LocalDate businessDate,
            long totalSoldMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long amountMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = SAVED_DAY_SUGGESTION)
            Long suggestedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Boolean overwritten,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = PROFIT_ONLY)
            Long dailyProfitMinor) {}

    /** Issue #1134 (ADR-167): an expense paid from the shop's savings, shown only where the caller reads profit. */
    @Schema(name = "RetailSavingsSpending")
    record SavingsSpending(
            UUID expenseId,
            UUID branchId,
            LocalDate businessDate,
            String categoryName,
            String itemName,
            long amountMinor) {}

    @Schema(name = "RetailSavingsReport")
    record SavingsReport(
            LocalDate from,
            LocalDate to,
            String currency,
            List<SavingsDay> items,

            @Schema(
                    description = "Expenses paid from savings in the period, not voided, newest first; only shops where"
                            + " the caller holds retail.profit.read (issue #1134)")
            List<SavingsSpending> spending,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The total of spending; absent without retail.profit.read in any shop asked for")
            Long spentMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "What the savings hold at the end of the period, from the ledger's savings reserve, over"
                                    + " the shops where the caller holds retail.profit.read; absent when there is none (issue #1134)")
            Long balanceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "RetailAdvanceParty")
    record AdvanceParty(
            UUID partyId,
            String partyName,
            long count,
            long principalMinor,
            long repaidMinor,
            long balanceMinor,
            LocalDate oldestAdvanceDate) {}

    @Schema(name = "RetailAdvanceReport")
    record AdvanceReport(
            String currency,
            long balanceMinor,
            List<AdvanceParty> items,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers,

            @JsonInclude(JsonInclude.Include.NON_NULL) LocalDate asOf) {}
}
