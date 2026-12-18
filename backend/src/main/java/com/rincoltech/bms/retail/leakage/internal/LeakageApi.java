package com.rincoltech.bms.retail.leakage.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** Bodies of Where money is leaking (issue #1152, ADR-195). Every figure is profit or cost: retail.profit.read only. */
final class LeakageApi {

    private LeakageApi() {}

    @Schema(
            name = "RetailLeakageReport",
            description =
                    "The patterns where money may be leaking, largest money first, from fixed rules over the shop's"
                            + " own records: the last 4 weeks against the 8 before")
    record Report(
            LocalDate recentFrom,
            LocalDate recentTo,
            LocalDate baseFrom,
            LocalDate baseTo,
            String currency,
            List<Finding> findings,

            @Schema(
                    description = "The top findings in plain words, as the rules wrote them; the write-up route may"
                            + " give the AI assistant's words instead")
            WriteUp writeUp) {}

    @Schema(
            name = "RetailLeakageFinding",
            description = "One pattern, with the figures behind it and where to see them")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Finding(
            @Schema(
                    description = "expense_growth, expense_outlier, expense_small_repeats, seller_discounts,"
                            + " seller_late_voids, seller_returns, seller_margin, seller_cash_short,"
                            + " stock_used_rising, stock_damaged_rising, stock_count_short, stock_below_zero,"
                            + " credit_overdue, credit_outpacing_collections, credit_over_limit,"
                            + " price_below_floor_sales or price_not_raised")
            String kind,

            @Schema(description = "expenses, sellers, stock, credit or prices")
            String area,

            @Schema(description = "high, medium or low, by the money against the last 4 weeks' sales")
            String severity,

            @Schema(description = "The money involved, in minor units; the list is ranked by it")
            long impactMinor,

            @Schema(description = "A plain sentence of facts and figures")
            String sentence,

            @Schema(description = "The app screen that shows the records behind it")
            String link,

            @Schema(description = "The shop; absent for a finding over the whole business")
            UUID branchId) {}

    @Schema(name = "RetailLeakageWriteUp", description = "The top findings in plain words")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record WriteUp(
            @Schema(description = "ai when the AI assistant wrote at least one line, else rules")
            String source,

            @Schema(
                    description = "Why the rules' words show: off (the assistant is off), daily_cap, refused,"
                            + " unavailable; absent when the assistant answered or was not asked")
            String status,

            List<Line> lines) {}

    @Schema(name = "RetailLeakageLine", description = "One line of the write-up and the screen behind it")
    record Line(String text, String link, String kind) {}

    @Schema(
            name = "RetailProfitExplanation",
            description = "Explain this: a period's profit set against the period of the same length just before it,"
                    + " in 1 to 5 plain sentences with the screen behind each (ADR-195)")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Explanation(
            LocalDate from,
            LocalDate to,
            LocalDate previousFrom,
            LocalDate previousTo,

            @Schema(description = "ai when the AI assistant wrote at least one line, else rules (the fixed sentences)")
            String source,

            @Schema(
                    description = "Why the fixed sentences show: off, daily_cap, refused or unavailable; absent when"
                            + " the assistant answered or there was nothing to ask")
            String status,

            @Schema(description = "kind is profit, sales, expenses, credit or category")
            List<Line> lines) {}
}
