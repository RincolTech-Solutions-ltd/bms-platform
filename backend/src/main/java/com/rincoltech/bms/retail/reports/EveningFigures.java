package com.rincoltech.bms.retail.reports;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The figures of one business day for the evening close report (issue #1144, ADR-170), read by the queries the shop screens
 * already run, so each figure agrees with the page that shows it: the sales by way of paying (the dashboard's net sale lines),
 * the day's profit ({@link DailyProfits}, the daily profit page), the top items and the sales per seller (sales analysis), the
 * items about to run out at their sales speed (stock health), the buyers who owe most (credit control), the sales cancelled and
 * the goods taken back (Controls), and through {@link ShopDayCash} the cash book's own figures (expenses by category, savings,
 * cash expected, expected to bank, banked).
 *
 * <p>It reads no principal and applies no permission: it returns cost, profit, savings, staff names and buyer names, so a caller
 * shows it only to someone holding {@code retail.profit.read} over every branch, or sends it only to the numbers the owner set.
 */
public interface EveningFigures {

    /** The active branches that sell (a Store does not), by name; the shops an evening report can cover. */
    List<Shop> shops();

    /**
     * The day {@code date} of the branches {@code branchIds} (every shop when null). Runs in the caller's read transaction, or
     * opens its own.
     */
    Day day(List<UUID> branchIds, LocalDate date);

    /**
     * The sales of each branch on {@code date} up to the clock time {@code until}, net of goods taken back by then, so a day that is
     * still open is set against the same hours. A sale counts at the time it was made; a correction, at the time of the sale it
     * corrects. A branch is left out when the time of any of its sales or returns of the day is not known: an imported one, or
     * one entered on another day.
     */
    Map<UUID, Long> salesUntil(List<UUID> branchIds, LocalDate date, LocalTime until);

    /** Whether the profit of {@code date} counts a credit sale only when it is paid (ADR-043). */
    boolean creditWhenPaid(LocalDate date);

    record Shop(UUID id, String name) {}

    /**
     * One business day.
     *
     * @param shops one entry per branch asked for, in the order of {@link #shops()}
     * @param topItems the five items that sold most by value across the branches
     * @param runningOut items whose stock lasts fewer than {@link #RUN_OUT_DAYS} days at the pace of the last 30 days
     * @param owing the buyers who owe most, now
     * @param sellers the sales each person entered that day, most first
     * @param soldAtLists what was sold at each price list, net of goods taken back, the most first; empty when nothing was
     *     (issue #1817)
     * @param cancels the sales cancelled and the goods taken back that day, newest first; a sale corrected by an edit is not cancelled
     */
    record Day(
            LocalDate date,
            String currency,
            List<ShopDay> shops,
            List<Item> topItems,
            List<RunningOut> runningOut,
            List<Owing> owing,
            List<Seller> sellers,
            List<Cancel> cancels,
            List<SoldAtList> soldAtLists) {

        public Day {
            shops = List.copyOf(shops);
            topItems = List.copyOf(topItems);
            runningOut = List.copyOf(runningOut);
            owing = List.copyOf(owing);
            sellers = List.copyOf(sellers);
            cancels = List.copyOf(cancels);
            soldAtLists = List.copyOf(soldAtLists);
        }
    }

    /** How many days of stock left counts as about to run out: this week. */
    int RUN_OUT_DAYS = 7;

    /** The most sales cancelled, and the most goods taken back, a day lists. */
    int CANCELS = 20;

    /** How many rows each list keeps. */
    int TOP = 5;

    /**
     * One shop's day. The sales are net of goods taken back that day, as on the dashboard; {@code otherMinor} is bank and any
     * other way of paying. The cash figures are the cash book's ({@link ShopDayCash.Cash}).
     */
    record ShopDay(
            UUID branchId,
            String name,
            long salesMinor,
            long saleCount,
            long cashMinor,
            long mobileMoneyMinor,
            long creditMinor,
            long otherMinor,
            long profitMinor,
            ShopDayCash.Cash cash) {}

    /** @param quantity as the sales screens show it, for example {@code 12} or {@code 2.5} */
    record Item(String name, String unit, String quantity, long salesMinor) {}

    record RunningOut(String shop, String name, String unit, String left, int daysLeft) {}

    /** @param overdueMinor the part past its due date; {@code oldestDays} how late the oldest of it is, or null */
    record Owing(String name, long owedMinor, long overdueMinor, Integer oldestDays) {}

    record Seller(String name, long salesMinor, long saleCount) {}

    /** @param name the price list's name as it is now */
    record SoldAtList(String name, long salesMinor) {}

    /**
     * @param kind {@code cancelled} (a sale voided) or {@code returned} (goods taken back)
     * @param by who cancelled it or took the goods back
     * @param seller whose sale it was
     */
    record Cancel(
            String kind,
            String saleNo,
            String shop,
            Instant at,
            String by,
            String seller,
            String reason,
            long valueMinor) {}
}
