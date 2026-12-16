package com.rincoltech.bms.retail.stock;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Goods just bought, added through Quick add and paid from the branch's cash or mobile money (issue #646, ADR-101 amendment of
 * 28 Oct 2026), or owed to a supplier, and the lists of Add many (issue #1161, ADR-174). Stock cannot depend on purchasing, so purchasing supplies the restock here as a port: one purchase of one line,
 * dated today, with no supplier, recorded exactly as Buy stock records it (its movement, its journal entry against the
 * payment's account, the item's buying price and the cash book). Runs in Quick add's transaction and throws an
 * {@code ApiException} to refuse.
 */
public interface QuickAddPurchase {

    /**
     * @param branchId where the goods are, already checked for {@code retail.purchase.create}
     * @param qty how many, in the item's base unit, more than 0
     * @param costMinor what one cost, more than 0
     * @param method {@code cash} or {@code mobile_money}
     * @param level issue #695: the package the goods were bought in and the price of one, or null; the whole packages are
     *     then one line at that price, as Buy stock records a pack, and only the pieces left over are at {@code costMinor},
     *     so the money that leaves is what was paid for the packages
     */
    default Bought buy(UUID branchId, UUID productId, BigDecimal qty, long costMinor, String method, Level level) {
        return buy(List.of(new Share(branchId, qty)), productId, costMinor, method, null, level);
    }

    /**
     * Issue #1161: one item split across shops, one purchase whose line names each shop's quantity, so each shop's share is
     * money out of that shop's own cash or mobile money, as Buy stock pays a delivery to several shops.
     *
     * @param shares each shop and its quantity (more than 0, in the item's base unit), each shop once, each already checked
     *     for {@code retail.purchase.create}
     * @param method {@code cash}, {@code mobile_money} or (issue #1161) {@code credit}, owed to {@code supplierId}
     * @param supplierId the supplier owed on credit, else null; refused as Buy stock refuses a credit purchase without one
     */
    Bought buy(List<Share> shares, UUID productId, long costMinor, String method, UUID supplierId, Level level);

    /**
     * Issue #1161: Add many with "I just bought these": the items of one list, bought at one shop and paid from its cash or
     * mobile money, as one purchase of one line per item, dated today, with no supplier.
     */
    Bought buyAll(UUID branchId, List<Item> items, String method, UUID supplierId);

    /** A shop and how many of the item went there. */
    record Share(UUID branchId, BigDecimal qty) {}

    /** Issue #1161: one item of a list bought, how many and what one cost. */
    record Item(UUID productId, BigDecimal qty, long costMinor) {}

    /** Issue #695: a package of the item and the price paid for one. */
    record Level(UUID unitId, long costMinor) {}

    /** The purchase recorded, the money that left the accounts, and what left each shop's account (issue #1161). */
    record Bought(UUID purchaseId, String purchaseNo, long totalMinor, Map<UUID, Long> paidByBranch) {}
}
