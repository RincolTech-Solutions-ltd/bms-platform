package com.rincoltech.bms.retail.reports;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Why a shop's cash looks wrong on a day (issue #1146, ADR-172): what looks wrong (the signals) and the likely causes, each
 * worked out by a fixed rule from the records, most likely first. The cash book answers it ({@code retail.cashbook}); it sits
 * here, beside {@link DailyProfits}, so a report such as the evening close report (issue #1144) can show the top cause
 * without depending on the cash book, which no retail module but the importer may do (ADR-022 decision 1).
 *
 * <p>It reads in the caller's transaction (one is opened when there is none) for the bound tenant, and applies no
 * permission: the figures behind every signal (the opening, the expected amount to bank, the unbanked running total) are
 * for holders of {@code retail.profit.read} only (ADR-022 decision 13), so a caller shows the answer only to them.
 */
public interface CashGapCauses {

    /** The signals, in the order they are listed. */
    String OPENING_BELOW_ZERO = "opening_below_zero";

    String BANKED_DIFFERS = "banked_differs";

    String UNBANKED_GROWING = "unbanked_growing";

    /** The causes. */
    String CASH_EXPENSE_ON_SMALL_DAY = "cash_expense_on_small_day";

    String CASH_RESTOCK_ON_SMALL_DAY = "cash_restock_on_small_day";

    String CASH_SALE_LIKE_MOBILE_MONEY = "cash_sale_like_mobile_money";

    String BANKING_NOT_RECORDED = "banking_not_recorded";

    String ENTERED_LATE = "entered_late";

    /** The branch and day, read for the bound tenant. */
    Explanation explain(UUID branchId, LocalDate date);

    /**
     * Something that looks wrong on the day.
     *
     * @param amountMinor the opening below zero, the difference banked less expected, or the unbanked running total
     * @param days for {@link #UNBANKED_GROWING}, the days with nothing banked; else 0
     * @param since for {@link #OPENING_BELOW_ZERO}, the day the cash went below zero and stayed there, when that day is
     *     among the last 31 days with movement; else null
     */
    record Signal(String code, long amountMinor, int days, LocalDate since) {}

    /**
     * One likely cause, with the record to open to fix it.
     *
     * @param signal the signal it explains
     * @param businessDate the day of the record, or of the last banking for {@link #BANKING_NOT_RECORDED} (null when the
     *     shop never banked)
     * @param amountMinor the record's amount, or the unbanked running total for {@link #BANKING_NOT_RECORDED}
     * @param recordKind {@code expense}, {@code restock}, {@code sale}, {@code savings} or {@code banking};
     *     {@code banking} with no id for a banking not recorded
     * @param recordId the record, or null
     * @param enteredOn for {@link #ENTERED_LATE}, the day it was entered in the shop's zone; else null
     * @param words the cause in plain words, every number in them taken from the fields above; they may hold names a
     *     person typed (an expense item), so they are shown, never sent to a model
     */
    record Cause(
            String code,
            String signal,
            LocalDate businessDate,
            long amountMinor,
            String recordKind,
            UUID recordId,
            LocalDate enteredOn,
            String words) {}

    /**
     * @param signals empty when nothing looks wrong (then {@code causes} is empty too)
     * @param causes most likely first, at most {@link #MAX_CAUSES}
     */
    record Explanation(
            UUID branchId, LocalDate businessDate, String currency, List<Signal> signals, List<Cause> causes) {

        /** The first cause, or null: what a report shows in one line. */
        public Cause topCause() {
            return causes.isEmpty() ? null : causes.getFirst();
        }
    }

    int MAX_CAUSES = 5;
}
