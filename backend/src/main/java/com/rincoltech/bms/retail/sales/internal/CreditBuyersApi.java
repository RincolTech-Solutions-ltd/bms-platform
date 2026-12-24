package com.rincoltech.bms.retail.sales.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** Who owes on credit sales, one row a buyer (issue #1509; chapter 7 section 7.11.20). */
final class CreditBuyersApi {

    private CreditBuyersApi() {}

    @Schema(
            name = "RetailCreditBuyersPart",
            description = "Every buyer of one part together, whatever page was asked for")
    record Part(
            long buyers,

            @Schema(description = "Their credit sales that still owe")
            long sales,

            @Schema(description = "Everything these buyers owe, late or not")
            long owedMinor) {}

    @Schema(name = "RetailCreditDebtor")
    record Buyer(
            @Schema(description = "Tells the buyers apart: the record's id, or the name typed in with the sale")
            String key,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The buyer's record; absent for a name typed in with the sale")
            UUID customerId,

            String name,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "The phone written on one of these sales")
            String contact,

            @Schema(description = "Credit sales that still owe")
            long salesCount,

            @Schema(description = "Everything this buyer owes, an unpaid delivery fee on the account included")
            long owedMinor,

            @Schema(description = "The part of owed_minor past its due date")
            long lateMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The part of owed_minor that is a delivery fee, paid on its order (issue #385)")
            Long deliveryFeeMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The earliest due date of what is owed; absent when no sale has one")
            LocalDate dueDate,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Days from as_of to due_date; below zero when it has passed")
            Integer daysLeft) {}

    @Schema(name = "RetailCreditBuyers")
    record Buyers(
            @Schema(description = "The business day the days are counted from")
            LocalDate asOf,

            String currency,

            @Schema(description = "A debt due within this many days is due soon")
            int soonDays,

            @Schema(description = "Every buyer the search finds, with all they owe; late, soon and later add up to it")
            Part all,

            @Schema(description = "Buyers with a debt past its due date")
            Part late,

            @Schema(description = "Buyers with nothing late and a debt due within soon_days")
            Part soon,

            @Schema(description = "Buyers whose earliest debt is due after that, or has no due date")
            Part later,

            @Schema(description = "The debts past their due date alone")
            long lateMinor,

            @Schema(description = "The debts due within soon_days alone, whoever owes them")
            long soonMinor,

            @Schema(
                    description =
                            "The debts due after that or with no due date; late_minor, soon_minor and later_minor add up to all.owed_minor")
            long laterMinor,

            List<Buyer> items,

            boolean hasMore,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "Ask again with offset = next_offset")
            Integer nextOffset,

            FiguresCover covers) {}
}
