package com.rincoltech.bms.retail.evening.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * The bodies of {@code /api/v1/retail/evening-report} (chapter 7 section 7.11.20, issue #1144). {@link Report} is also what a
 * stored day holds, so the page, the picture and the PDF are drawn from one value.
 */
final class EveningApi {

    private EveningApi() {}

    @Schema(name = "RetailEveningReport", description = "The evening close report of one business day")
    record Report(
            LocalDate businessDate,
            String businessName,
            String currency,

            @Schema(description = "The business's time zone, for the times of the day", example = "Africa/Kampala")
            String timezone,

            @Schema(description = "Every shop of the report added up")
            ShopDay total,

            List<ShopDay> shops,

            @Schema(description = "The five items that sold most by value")
            List<Item> topItems,

            @Schema(description = "Items whose stock lasts less than a week at the pace of the last 30 days")
            List<RunningOut> runningOut,

            @Schema(description = "The buyers who owe most, as it stood when the report was made")
            List<Owing> owing,

            List<Seller> sellers,

            @Schema(description = "Sales cancelled and goods taken back that day, newest first")
            List<Cancel> cancels,

            @Schema(
                    description =
                            "At most three What to look at lines, written by our code from these figures; no AI is asked."
                                    + " Empty when they are switched off or there is nothing to tell")
            List<String> aiLines,

            @Schema(description = "Set only on the copy sent to WhatsApp (as_sent=true): when it was queued")
            Instant sentAt,

            @Schema(
                    description =
                            "When a copy of this day was sent to WhatsApp, so the page can offer it; null when none was")
            Instant sentCopyAt,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers,

            @JsonInclude(JsonInclude.Include.NON_EMPTY)
            @Schema(
                    description =
                            "What was sold at each price list, net of goods taken back, the most first; absent when"
                                    + " nothing was, and on a copy sent before issue #1817")
            List<SoldAtList> soldAtLists) {

        Report {
            soldAtLists = soldAtLists == null ? List.of() : List.copyOf(soldAtLists);
        }

        Report withLines(List<String> lines) {
            return new Report(
                    businessDate,
                    businessName,
                    currency,
                    timezone,
                    total,
                    shops,
                    topItems,
                    runningOut,
                    owing,
                    sellers,
                    cancels,
                    List.copyOf(lines),
                    sentAt,
                    sentCopyAt,
                    covers,
                    soldAtLists);
        }

        /** This day as the copy sent at {@code at}; null for a copy not yet sent. */
        Report sent(Instant at) {
            return new Report(
                    businessDate,
                    businessName,
                    currency,
                    timezone,
                    total,
                    shops,
                    topItems,
                    runningOut,
                    owing,
                    sellers,
                    cancels,
                    aiLines,
                    at,
                    at,
                    covers,
                    soldAtLists);
        }

        /** The live figures, naming when a copy was sent, if one was. */
        Report withSentCopy(Instant at) {
            return new Report(
                    businessDate,
                    businessName,
                    currency,
                    timezone,
                    total,
                    shops,
                    topItems,
                    runningOut,
                    owing,
                    sellers,
                    cancels,
                    aiLines,
                    null,
                    at,
                    covers,
                    soldAtLists);
        }
    }

    @Schema(name = "RetailEveningShopDay", description = "One shop's day, or every shop's when branch_id is null")
    record ShopDay(
            UUID branchId,
            String name,
            long salesMinor,
            long saleCount,
            long cashMinor,
            long mobileMoneyMinor,
            long creditMinor,

            @Schema(description = "Bank and any other way of paying")
            long otherMinor,

            long profitMinor,
            long expensesMinor,
            List<Expense> expenses,
            long savingsMinor,

            @Schema(description = "Cash that should be in the drawer at the close")
            long cashExpectedMinor,

            long expectedToBankMinor,
            long bankedMinor,

            @Schema(description = "The day before") Compare yesterday,

            @Schema(description = "The same day of last week")
            Compare lastWeek) {}

    @Schema(name = "RetailEveningCompare")
    record Compare(LocalDate date, long salesMinor, long profitMinor) {}

    @Schema(name = "RetailEveningExpense")
    record Expense(String category, long amountMinor) {}

    @Schema(name = "RetailEveningItem")
    record Item(String name, String unit, String quantity, long salesMinor) {}

    @Schema(name = "RetailEveningRunningOut")
    record RunningOut(String shop, String name, String unit, String left, int daysLeft) {}

    @Schema(name = "RetailEveningOwing")
    record Owing(String name, long owedMinor, long overdueMinor, Integer oldestDays) {}

    @Schema(name = "RetailEveningSeller")
    record Seller(String name, long salesMinor, long saleCount) {}

    @Schema(name = "RetailEveningSoldAtList")
    record SoldAtList(String name, long salesMinor) {}

    @Schema(name = "RetailEveningCancel")
    record Cancel(
            @Schema(description = "cancelled (a sale voided) or returned (goods taken back)")
            String kind,

            String saleNo,
            String shop,
            Instant at,

            @Schema(description = "Who cancelled it or took the goods back")
            String by,

            @Schema(description = "Whose sale it was") String seller,

            String reason,
            long valueMinor) {}

    @Schema(name = "RetailEveningSettings")
    record Settings(
            @Schema(
                    description = "The platform has opened the evening report for the business; switching on is refused"
                            + " otherwise")
            boolean allowed,

            boolean enabled,

            @Schema(description = "The time it goes, HH:mm in the business's time zone", example = "21:30")
            String sendAt,

            @Schema(description = "Up to three WhatsApp numbers, E.164")
            List<String> phones,

            @Schema(description = "The shops it covers; null means every shop")
            List<UUID> branchIds,

            @Schema(
                    description = "Add up to three What to look at lines, written by our code from the day's figures;"
                            + " off by default")
            boolean aiLines,

            LocalDate lastSentOn,
            int version) {}

    @Schema(name = "RetailEveningSettingsRequest")
    record SettingsRequest(
            boolean enabled,

            @NotNull
            @Pattern(regexp = "^([01][0-9]|2[0-3]):[0-5][0-9]$")
            @Schema(description = "HH:mm, from 12:00 to 23:45", example = "21:30")
            String sendAt,

            @NotNull @Size(max = 3) List<@NotBlank @Size(max = 20) String> phones,
            @Size(max = 200) List<UUID> branchIds,

            boolean aiLines,

            @Schema(
                    description = "A changed list of numbers needs proof: the current authenticator code when the"
                            + " person has one, else their password")
            @Size(max = 10)
            String totpCode,

            @Size(max = 200) String password) {

        @Override
        public String toString() {
            return "SettingsRequest[enabled=" + enabled + ", sendAt=" + sendAt + ", numbers=" + phones.size() + "]";
        }
    }
}
