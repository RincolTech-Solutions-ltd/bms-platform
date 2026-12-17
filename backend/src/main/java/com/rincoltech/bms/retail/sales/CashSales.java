package com.rincoltech.bms.retail.sales;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * What the cash book reads from sales (ADR-022 decisions 9 and 10), in the caller's transaction. A
 * sale counts on its own {@code sale_date} whether or not it is voided later; its void shows on the
 * day the void is made, in the tenant's zone, as a separate line, so a past day is never rewritten. Cash refunded on a
 * customer return (issue #201) counts with the voids on the day it was paid out, and the cash of a voided return comes
 * back as takings on the day of its void, for the same reason.
 */
public interface CashSales {

    /**
     * Per day from {@code from} to {@code to} for one branch. Days with nothing are absent.
     *
     * @param zone the tenant's time zone, used for the day of a void
     */
    Map<LocalDate, Day> days(UUID branchId, LocalDate from, LocalDate to, ZoneId zone);

    /**
     * @param cashTakingsMinor cash sales by sale date plus cash payments on credit sales by paid-on date, plus the cash
     *     refund of a return voided on this day, plus the delivery fees of customer orders paid in cash on the day of delivery (or, left on the account, on the day they
     *     were paid)
     * @param cashSaleVoidsMinor total of the cash sales voided on this day, payments on account reversed on it, and cash
     *     refunded on customer returns on it, and the cash delivery fees of orders whose sale was voided on it
     * @param totalSoldMinor total of the completed (not voided) sales dated this day, any payment method
     * @param hasHistorical true when an imported row contributes to the day
     */
    record Day(long cashTakingsMinor, long cashSaleVoidsMinor, long totalSoldMinor, boolean hasHistorical) {}

    /**
     * The completed (not voided) cash and mobile money sales of one branch on one sale date, for the cash book's "why"
     * (issue #1146, ADR-172): a cash sale with the same total as a mobile money sale of the day may be money recorded under
     * the wrong method. Imported sales are left out, and so is an edit (a sale with {@code money_day}), whose money counts
     * on another day.
     */
    List<Sale> cashAndMobileSales(UUID branchId, LocalDate day);

    /** @param method {@code cash} or {@code mobile_money} */
    record Sale(UUID id, String saleNo, String method, long totalMinor) {}

    // JUSTIFICATION-A3: the mobile money statement match (#1147) is a new read of this port, its method and its row
    // type.
    /**
     * The money of one branch from {@code from} to {@code to} that a mobile money statement can be matched to (issue #1147,
     * ADR-175): the completed cash and mobile money sales by sale date (imported sales left out; an edit by the sale date
     * it keeps, the day the buyer paid, so a sale edited from cash to mobile money is matched when the check is run
     * again), the mobile money payments on credit sales by paid-on date (those a payment on account allocated left out,
     * since the payment on account is listed itself), and the posted mobile money payments on account taken at the
     * branch. A cash payment on a credit sale or on account is never read: only a cash sale can be a suspected wrong
     * method, since only a sale can be edited to another way of paying.
     */
    List<Received> receivedBetween(UUID branchId, LocalDate from, LocalDate to);

    /**
     * @param kind {@code sale}, {@code credit_payment} (the id is the payment's) or {@code account_payment} (the id is the
     *     receipt's)
     * @param saleId the sale's id (for a sale, its own id; for a credit payment, the credit sale's), null for a payment on
     *     account
     * @param ref the sale number or the receipt number
     * @param method {@code cash} (a sale only) or {@code mobile_money}
     * @param contact the customer's contact as typed, or null
     * @param name the customer's or the buyer's name, or null
     */
    record Received(
            String kind,
            UUID id,
            UUID saleId,
            String ref,
            String method,
            long amountMinor,
            LocalDate day,
            java.time.Instant enteredAt,
            String contact,
            String name) {}
}
