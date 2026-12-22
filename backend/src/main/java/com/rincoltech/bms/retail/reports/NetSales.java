package com.rincoltech.bms.retail.reports;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * What was sold over a period, as Business evaluation, the dashboard and the sales analysis count it (issue #1382): the lines of
 * completed sales less the goods taken back, each on its own day, so a sentence about a period agrees with the figures it stands
 * under. A line written off as damaged gives back its price and not its cost.
 *
 * <p>It applies no permission: cost and profit leave only for a caller holding {@code retail.profit.read}. Runs in the caller's read
 * transaction, or opens its own.
 */
public interface NetSales {

    /** The branches {@code branchIds} (every branch when null) from {@code from} to {@code to}, both included. */
    Total total(List<UUID> branchIds, LocalDate from, LocalDate to);

    /** The same by category, the largest sales first; a category with nothing in the period is left out. */
    List<Category> categories(List<UUID> branchIds, LocalDate from, LocalDate to);

    /**
     * @param creditMinor the part sold on credit, net like the rest; below zero when more was taken back than sold
     * @param saleCount the sales made in the period; goods taken back are not one
     */
    record Total(long salesMinor, long costMinor, long creditMinor, long saleCount) {}

    record Category(UUID id, String name, long profitMinor) {}
}
