package com.rincoltech.bms.retail.reports.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;
import java.util.List;

/**
 * Body of the profit drill of Business evaluation (issue #1255, ADR-194): the made so far profit grouped by year, month,
 * week or day, gross and net, with the statement of the whole period asked for. Every figure is profit or cost, so the
 * whole route needs retail.profit.read.
 */
final class ProfitDrillApi {

    private ProfitDrillApi() {}

    @Schema(
            name = "RetailProfitDrillFigures",
            description = "Sales less cost of goods is gross profit; gross profit less own use and damage, bad debts"
                    + " and expenses is net profit")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Figures(
            @Schema(
                    description = "Completed sales less customer returns, by the day of the sale (or of the return);"
                            + " credit sales count on the day they are sold, not when they are paid")
            long salesMinor,

            @Schema(description = "The cost snapshots of the sale lines, less the cost of goods returned to the shelf")
            long costMinor,

            @Schema(description = "Sales less cost of goods")
            long grossMinor,

            @Schema(description = "Own use and damage at their cost, by the day they happened; undone entries left out")
            long ownUseMinor,

            @Schema(
                    description = "What buyers still owed on credit sales written off as bad debts, by the day written"
                            + " off; a delivery fee written off with a sale is not a sale, so it is left out")
            long badDebtsMinor,

            @Schema(
                    description = "Expenses recorded for the period, by their day; voided ones left out; withdrawals,"
                            + " banking and advances to the owner are not expenses")
            long expensesMinor,

            @Schema(description = "Gross profit less own use and damage, bad debts and expenses")
            long netMinor,

            @Schema(
                    description =
                            "Gross profit over sales in basis points, half up; absent when sales are not above zero")
            Long grossMarginBp,

            @Schema(
                    description =
                            "Net profit over sales in basis points, half up; absent when sales are not above zero")
            Long netMarginBp) {}

    @Schema(name = "RetailProfitDrillPeriod", description = "One year, month, week or day of the drill")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Period(
            @Schema(description = "The first day of the period, cut to the from asked for (a week starts on a Monday)")
            LocalDate start,

            @Schema(description = "The last day of the period, cut to the to asked for")
            LocalDate end,

            Figures figures) {}

    @Schema(name = "RetailProfitDrillExpenseCategory", description = "Expenses of one category over the whole period")
    record ExpenseCategory(String category, long amountMinor) {}

    @Schema(name = "RetailProfitDrillStatement", description = "The statement of the whole period asked for")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Statement(
            Figures figures,

            // The largest expense categories of the period, at most five, largest first.
            List<ExpenseCategory> expenseCategories,

            @Schema(description = "Expenses of the other categories, together")
            long otherExpensesMinor,

            @Schema(
                    description = "Of the credit sales of the period, what buyers still owe as of now; not subtracted"
                            + " from profit, since a credit sale counts when it is sold")
            long stillOwedMinor) {}

    @Schema(name = "RetailProfitDrill")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Report(
            @Schema(description = "year, month, week (ISO, Monday first) or day, by the business's own dates")
            String group,

            @Schema(description = "As asked; absent when the drill covers every year")
            LocalDate from,

            @Schema(description = "As asked, or the business's today")
            LocalDate to,

            String currency,

            // Oldest first; only the periods with a figure.
            List<Period> periods,

            Statement statement) {}
}
