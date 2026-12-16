package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.retail.reports.SalesPace;
import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;

/**
 * The arithmetic of the reorder brain (issue #1150, ADR-177), pure so a test pins every rule. The pace comes from {@link
 * SalesPace}, the run-out calculation of the evening report (#1144); this class only blends two of its windows and turns the
 * pace into a quantity.
 *
 * <ul>
 *   <li><b>Pace, seasonality light.</b> The units sold in the last {@value #RECENT_DAYS} days and in the last {@value
 *       #LONG_DAYS} days, added: the recent four weeks count twice, the four before them once, over {@value #BLEND_DAYS} days.
 *       A shop whose sales picked up this month orders for this month, without forgetting the month before.
 *   <li><b>Runs out before the next delivery.</b> What is left plus what is already on order lasts fewer days than the
 *       supplier's lead days plus {@value #REVIEW_DAYS}, the week until the owner looks again.
 *   <li><b>How many.</b> Enough for the lead days and then {@value #COVER_DAYS} days on the shelf, less what is left and on
 *       order, rounded up to whole buying packs (a carton, a roll) where the item has one, else to whole units; never less
 *       than one pack.
 * </ul>
 */
final class ReorderMath {

    static final int RECENT_DAYS = 28;
    static final int LONG_DAYS = 56;
    static final int BLEND_DAYS = RECENT_DAYS + LONG_DAYS;
    static final int DEFAULT_LEAD_DAYS = 7;
    static final int REVIEW_DAYS = 7;
    static final int COVER_DAYS = 14;

    private ReorderMath() {}

    /** Units sold over {@link #BLEND_DAYS} with the recent window counted twice. */
    static BigDecimal blendedSold(BigDecimal recent, BigDecimal longer) {
        return nz(recent).add(nz(longer));
    }

    /** Whole days the stock on the shelf lasts at the blended pace, rounded down, as the evening report rounds. */
    static int daysLeft(BigDecimal qty, BigDecimal blended) {
        return SalesPace.daysLeft(qty, blended, BLEND_DAYS);
    }

    /** The lead days that count: the supplier's, else {@link #DEFAULT_LEAD_DAYS}. */
    static int leadDays(Integer supplierLeadDays) {
        return supplierLeadDays == null ? DEFAULT_LEAD_DAYS : supplierLeadDays;
    }

    /**
     * True when what is left (negative counts as none) and on order lasts fewer than lead plus review days, judged exactly:
     * (left + on order) times {@link #BLEND_DAYS} under blended sold times (lead + review). An item with no sales in the window
     * is listed only when it is out now with nothing on order: it sold nothing because there was none to sell.
     */
    static boolean runsOut(BigDecimal qty, BigDecimal onOrder, BigDecimal blended, int leadDays) {
        if (blended == null || blended.signum() <= 0) {
            return qty.signum() <= 0 && nz(onOrder).signum() <= 0;
        }
        BigDecimal have = qty.max(BigDecimal.ZERO).add(nz(onOrder));
        return have.multiply(BigDecimal.valueOf(BLEND_DAYS))
                        .compareTo(blended.multiply(BigDecimal.valueOf((long) leadDays + REVIEW_DAYS)))
                < 0;
    }

    /**
     * How many to order, in the buying unit: packs of {@code packFactor} base units (1 for the item's own unit), rounded up,
     * at least one.
     */
    static BigDecimal suggest(
            BigDecimal qty, BigDecimal onOrder, BigDecimal blended, int leadDays, BigDecimal packFactor) {
        BigDecimal target = nz(blended)
                .multiply(BigDecimal.valueOf((long) leadDays + COVER_DAYS))
                .divide(BigDecimal.valueOf(BLEND_DAYS), MathContext.DECIMAL64);
        BigDecimal need = target.subtract(qty.max(BigDecimal.ZERO)).subtract(nz(onOrder));
        BigDecimal factor = packFactor == null || packFactor.signum() <= 0 ? BigDecimal.ONE : packFactor;
        BigDecimal packs = need.divide(factor, 0, RoundingMode.CEILING);
        return packs.max(BigDecimal.ONE);
    }

    private static BigDecimal nz(BigDecimal v) {
        return v == null ? BigDecimal.ZERO : v;
    }
}
