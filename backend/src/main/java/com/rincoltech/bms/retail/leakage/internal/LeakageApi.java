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
            description = "The patterns where money may be leaking, largest money first, from fixed rules over the"
                    + " shop's own records: the last 4 weeks against the 8 before")
    record Report(
            LocalDate recentFrom,
            LocalDate recentTo,
            LocalDate baseFrom,
            LocalDate baseTo,
            String currency,
            List<Finding> findings,

            @Schema(description = "The top findings, each with what to do next")
            WriteUp writeUp) {}

    @Schema(
            name = "RetailLeakageFinding",
            description = "One pattern, with the figures behind it and where to see them")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Finding(
            @Schema(
                    description = "expense_growth, expense_outlier, expense_small_repeats, seller_discounts,"
                            + " seller_late_voids, seller_returns, cash_short,"
                            + " stock_used_rising, stock_damaged_rising, stock_count_short, stock_below_zero,"
                            + " credit_overdue, credit_outpacing_collections, credit_over_limit,"
                            + " price_below_floor_sales or price_not_raised")
            String kind,

            @Schema(description = "expenses, sellers, cash, stock, credit or prices")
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
            UUID branchId,

            @Schema(
                    description =
                            "The records behind it to open one by one, at most 5; only for cash_short and seller_late_voids")
            List<Open> opens) {}

    @Schema(name = "RetailLeakageOpen", description = "One record to open: a day of a shop, or a sale")
    record Open(String label, String link) {}

    @Schema(name = "RetailLeakageWriteUp", description = "The top findings, each with what to do next")
    record WriteUp(List<Line> lines) {}

    @Schema(name = "RetailLeakageLine", description = "One line of the write-up and the screen behind it")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Line(
            String text,
            String link,
            String kind,

            @Schema(
                    description =
                            "The records behind it to open one by one, at most 5; only for cash_short and seller_late_voids")
            List<Open> opens) {

        /** With no record of its own to open. */
        Line(String text, String link, String kind) {
            this(text, link, kind, null);
        }
    }

    @Schema(
            name = "RetailProfitExplanation",
            description = "Explain this: a period's profit set against the period of the same length just before"
                    + " it, in 1 to 5 plain sentences with the screen behind each (ADR-195)")
    record Explanation(
            LocalDate from,
            LocalDate to,
            LocalDate previousFrom,
            LocalDate previousTo,

            @Schema(description = "kind is profit, sales, expenses, credit or category")
            List<Line> lines) {}
}
