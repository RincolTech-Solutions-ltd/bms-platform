package com.rincoltech.bms.lending.insights.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** The response bodies of How my lending is doing ({@code /api/v1/lending/performance}, issue #1256, ADR-199). */
final class PerformanceApi {

    private PerformanceApi() {}

    /**
     * One portfolio card: a branch, or every branch shown together ({@code branchId} null). Every amount is integer minor
     * units; the loans are those active today.
     */
    @Schema(name = "LendingPortfolioCard")
    record Card(
            UUID branchId,
            String name,

            @Schema(description = "Principal still out on loan")
            long principalOutstandingMinor,

            @Schema(description = "Interest still to come on the schedules of the active loans, due or not")
            long interestExpectedMinor,

            @Schema(description = "Principal outstanding plus interest expected")
            long toCollectMinor,

            @Schema(description = "Principal outstanding of the loans more than 30 days late")
            long par30Minor,

            @Schema(description = "PAR30 over principal outstanding, in basis points; null with nothing outstanding")
            Long par30Bp,

            long activeLoans,
            long activeBorrowers,

            @Schema(
                    description = "Repayments and recoveries from the first of this month to today, a reversed one"
                            + " left out")
            long collectedThisMonthMinor,

            @Schema(description = "What is overdue on the active loans today")
            long arrearsMinor,

            long arrearsLoans) {}

    @Schema(name = "LendingPortfolioCards")
    record Cards(
            LocalDate asOf,
            String currency,

            @Schema(description = "One card per branch, only when there is more than one")
            List<Card> branches,

            @Schema(description = "Every branch the person may see, together")
            Card together,

            @Schema(
                    description = "all (the person sees every branch: All branches together) or yours (a person who"
                            + " sees some branches only: Your branch)")
            String togetherLabel,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    /** One period of a level of the drill, or the total of the level. Every amount is integer minor units. */
    @Schema(name = "LendingIncomePeriod")
    record Period(
            @Schema(description = "The first day of the period, clipped to the range asked")
            LocalDate start,

            @Schema(description = "The last day of the period, clipped to the range asked and to today")
            LocalDate end,

            long interestMinor,

            @Schema(description = "Fees collected with repayments and upfront fees taken at disbursement")
            long feesMinor,

            long penaltiesMinor,

            @Schema(description = "Interest, fees and penalties collected")
            long grossMinor,

            @Schema(description = "Money that came back on loans written off earlier")
            long recoveredMinor,

            @Schema(description = "Loans written off in the period")
            long writtenOffMinor,

            @Schema(description = "Expenses posted for the lending in the period (not the shop's, not write-offs)")
            long expensesMinor,

            @Schema(description = "Gross plus recovered, less written off and expenses")
            long netMinor,

            @Schema(description = "Repayments and recoveries, principal included: the cash in, not income")
            long collectedMinor,

            @Schema(description = "Principal lent out in the period: context, not income")
            long disbursedMinor,

            long disbursedLoans) {}

    @Schema(name = "LendingIncomePeriods")
    record Periods(String grain, LocalDate from, LocalDate to, String currency, List<Period> rows, Period total) {}

    @Schema(name = "LendingExpenseKind")
    record ExpenseKind(String name, long amountMinor) {}

    /** The statement of one period: its figures, the expenses by kind, and the arrears today as context. */
    @Schema(name = "LendingStatement")
    record Statement(
            LocalDate from,
            LocalDate to,
            String currency,
            Period figures,
            List<ExpenseKind> expenseKinds,

            @Schema(description = "What is overdue on the active loans today, whatever the period")
            long arrearsNowMinor,

            long arrearsNowLoans,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}
}
