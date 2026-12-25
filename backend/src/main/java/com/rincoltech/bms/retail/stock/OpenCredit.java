package com.rincoltech.bms.retail.stock;

/**
 * What a credit sale still owes and who owes it: the SQL that Credit control, Customer ageing and Credit sales share (issues #149,
 * #196 and #1509), so the pages never give two sums for one debt. A credit sale is open while its total, with the delivery fee of
 * its order left on the buyer's account (issue #385), is above what was paid on it.
 *
 * <p>Every fragment reads {@code retail_sales} under the alias given, a constant of the caller and never caller text.
 */
public final class OpenCredit {

    private OpenCredit() {}

    /** The delivery fee left on the buyer's account and not yet paid; nothing for a sale without one. */
    public static String fee(String sale) {
        return "coalesce((SELECT o.delivery_fee_minor FROM retail_customer_orders o" + " WHERE o.sale_id = " + sale
                + ".id AND o.fee_method = 'account' AND o.fee_paid_at IS NULL), 0)";
    }

    /** What the sale still owes, its unpaid delivery fee included. */
    public static String owed(String sale) {
        return "(" + sale + ".total_minor - " + sale + ".paid_minor + " + fee(sale) + ")";
    }

    /** True for a sale that still owes. */
    public static String open(String sale) {
        return sale + ".payment_method = 'credit' AND " + sale + ".status = 'completed' AND (" + sale
                + ".total_minor > " + sale + ".paid_minor OR " + fee(sale) + " > 0)";
    }

    /** A credit buyer is their record, or the name typed in with the sale (ignoring case). */
    public static String buyer(String sale) {
        return "coalesce(" + sale + ".customer_id::text, 'n:' || lower(btrim(" + sale + ".buyer_name)))";
    }
}
