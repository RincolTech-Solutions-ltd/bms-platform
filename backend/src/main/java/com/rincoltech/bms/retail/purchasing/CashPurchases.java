package com.rincoltech.bms.retail.purchasing;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * What the cash book reads from purchasing (ADR-022 decisions 9 and 10), in the caller's
 * transaction: restocks paid in cash leave the till, valued at the line costs of the branch's own
 * quantities, rounded per line as the journal entry is. So do cash payments to suppliers (issue #198), on
 * the day they were paid, net of the cash a reversal put back on the day it was reversed.
 */
public interface CashPurchases {

    /** Cash restock cost per purchase date for one branch, {@code from} to {@code to}; empty days are absent. */
    Map<LocalDate, Long> byDay(UUID branchId, LocalDate from, LocalDate to);

    /** The purchase dates in the range with an imported (historical) cash restock: those days have no journal. */
    Set<LocalDate> historicalDays(UUID branchId, LocalDate from, LocalDate to);

    /**
     * The restocks paid in cash from one branch's till with a purchase date in the range, not voided and not imported, each
     * valued at the branch's own lines as {@link #byDay} values them, for the cash book's "why" (issue #1146, ADR-172).
     *
     * @param zone the tenant's zone, for the day each was entered
     */
    List<Restock> cashRestocks(UUID branchId, LocalDate from, LocalDate to, ZoneId zone);

    /** @param enteredOn the day it was entered, in the tenant's zone */
    record Restock(UUID id, String purchaseNo, LocalDate purchasedOn, long amountMinor, LocalDate enteredOn) {}
}
