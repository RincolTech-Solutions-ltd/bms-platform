package com.rincoltech.bms.retail.reports;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * The selling pace of items per shop and the days their stock lasts at it: the one run-out calculation of the evening close
 * report (issue #1144, ADR-170) and of the reorder brain (issue #1150, ADR-177). Both read it here, so an item "about to run
 * out" on the owner's WhatsApp and on the Running out page is judged by the same query and the same rounding.
 *
 * <p>It reads no principal and applies no permission: quantities only, no cost and no price. The caller scopes the branches.
 */
public interface SalesPace {

    /**
     * Items sold at the branches {@code branchIds} (every branch when null) in the {@code windowDays} days that end on {@code
     * today}, today included, lowest cover first. With {@code withinDays} only those whose stock lasts fewer than that many days
     * at that pace. At most {@code limit} rows. Inactive items are left out. Runs in the caller's read transaction, or opens its
     * own.
     */
    List<ItemPace> pace(List<UUID> branchIds, LocalDate today, int windowDays, Integer withinDays, int limit);

    /**
     * @param qty the stock at the branch now (may be negative)
     * @param sold the units sold at the branch in the window
     */
    record ItemPace(
            UUID branchId,
            UUID productId,
            String code,
            String description,
            String unit,
            BigDecimal qty,
            BigDecimal sold) {}

    /**
     * Whole days {@code qty} lasts when {@code sold} units go in {@code windowDays} days, rounded down; negative stock counts as
     * none, and an item that did not sell lasts 0 days by this rule (it is never asked about one).
     */
    static int daysLeft(BigDecimal qty, BigDecimal sold, int windowDays) {
        if (sold == null || sold.signum() <= 0) {
            return 0;
        }
        return qty.max(BigDecimal.ZERO)
                .multiply(BigDecimal.valueOf(windowDays))
                .divide(sold, 0, RoundingMode.FLOOR)
                .intValue();
    }
}
