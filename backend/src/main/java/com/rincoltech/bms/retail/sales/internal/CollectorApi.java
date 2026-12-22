package com.rincoltech.bms.retail.sales.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Bodies of the credit collector (issue #1151, ADR-179, FR-RET-126). Amounts are integer minor units. Nothing here carries
 * cost or profit, and no reminder's words are stored.
 */
final class CollectorApi {

    private CollectorApi() {}

    @Schema(
            name = "RetailCollectorPromise",
            description = "A buyer's live promise to pay, with what was paid toward it since it was recorded")
    record Promise(
            UUID id,
            LocalDate promisedOn,
            long amountMinor,

            @Schema(
                    description = "Paid on the buyer's credit sales that were owed when the promise was made"
                            + " (cash and mobile money purchases never count), recorded after the promise and dated"
                            + " from the day it was made (made_on) to its day")
            long paidMinor,

            @Schema(description = "waiting, due_today, kept or broken")
            String state) {}

    @Schema(name = "RetailCollectorBuyer", description = "A credit buyer with a record who owes, first to chase first")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Buyer(
            UUID customerId,
            String name,

            @Schema(description = "The buyer's contact as typed on their record; absent when none")
            String contact,

            long owedMinor,

            @Schema(description = "Days since the oldest credit sale the buyer still owes on")
            int daysOwing,

            @Schema(description = "Days past the due date of the oldest overdue sale; absent when none is overdue")
            Integer oldestOverdueDays,

            LocalDate lastPurchaseOn,

            @Schema(description = "agreed, not_asked, stopped or number_changed (a yes given for another number)")
            String consent,

            @Schema(description = "The business day of the last reminder sent; absent when none")
            LocalDate lastRemindedOn,

            @Schema(
                    description = "ok, or why a reminder cannot go now: nothing_owed, no_phone, stopped,"
                            + " number_changed, not_agreed, too_soon or quiet_hours")
            String remind,

            @Schema(description = "The first day another reminder may go; absent when never reminded")
            LocalDate nextRemindOn,

            @Schema(description = "The live promise to pay; absent when none")
            Promise promise) {}

    @Schema(name = "RetailCollectorClosedShop", description = "Owed on the sales of a shop that is closed")
    record ClosedShop(UUID branchId, String name, long owedMinor) {}

    @Schema(
            name = "RetailCreditCollector",
            description = "Who to chase for credit and how: the buyers with a record who owe, the amount owed times the"
                    + " days owing first, as of today in the business time zone")
    record Collector(
            LocalDate asOf,
            String currency,

            @Schema(description = "At most one reminder to a buyer in this many days")
            int remindGapDays,

            @Schema(description = "Every buyer with a record who owes in scope, whatever the row limit")
            int buyerCount,

            @Schema(description = "Owed in scope by every buyer with a record, whatever the row limit")
            long owedMinor,

            @Schema(
                    description = "Owed in scope on sales to a typed name with no record, who are not listed here; with"
                            + " owed_minor it is the total of credit control for the same branches")
            long owedWithoutRecordMinor,

            @Schema(description = "Live promises of the buyers listed whose day is today and not yet kept")
            int promisesDueToday,

            @Schema(description = "Live promises of the buyers listed whose day has passed unpaid")
            int promisesBroken,

            List<Buyer> buyers,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers,

            @Schema(description = "Closed shops counted in the sums that are still owed money, by name")
            List<ClosedShop> closedShops) {}

    @Schema(
            name = "RetailCollectorDraft",
            description = "The reminder our code wrote from the buyer's records, for the owner to edit and send from"
                    + " their own phone. Only given when a reminder may go now")
    record Draft(UUID customerId, String text, long owedMinor, String currency, String contact) {}

    @Schema(name = "RetailCollectorConsentRequest")
    record ConsentRequest(
            @NotNull
            @Pattern(regexp = "agreed|stopped")
            @Schema(description = "agreed: the buyer said yes to reminders; stopped: the buyer said stop")
            String status,

            @Pattern(regexp = "in_person|on_the_phone|in_writing")
            @Schema(description = "How the buyer said yes; required with agreed, refused with stopped")
            String how) {}

    @Schema(name = "RetailCollectorConsent")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Consent(UUID customerId, String consent, String how, Instant changedAt) {}

    @Schema(name = "RetailCollectorReminderRequest")
    record ReminderRequest(
            @NotNull
            @Pattern(regexp = "whatsapp|sms")
            @Schema(description = "The button the owner tapped: whatsapp or sms")
            String channel) {}

    @Schema(name = "RetailCollectorReminder", description = "A reminder recorded as sent from the owner's phone")
    record Reminder(
            UUID id,
            UUID customerId,
            String channel,
            long owedMinor,
            String currency,
            Instant sentAt,
            LocalDate nextRemindOn) {}

    @Schema(name = "RetailCollectorPromiseRequest")
    record PromiseRequest(
            @NotNull @Schema(description = "Today or a day at most 60 days ahead")
            LocalDate promisedOn,

            @NotNull
            @Positive
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(description = "At most what the buyer owes")
            Long amountMinor) {}
}
