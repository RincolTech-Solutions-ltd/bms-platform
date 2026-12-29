package com.rincoltech.bms.retail.catalogue;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * How many of each item there are now, from Import items (issue #870, ADR-101 amendment of 6 Nov 2026): the catalogue reads
 * the list and makes the items, and stock adds each row's quantity at the chosen shop as opening stock, through Quick add's own
 * path (one {@code opening} movement against opening balance equity). The catalogue cannot depend on stock, so stock supplies
 * this port. Runs in the import's transaction and throws an {@code ApiException} to refuse.
 */
public interface ImportedStock {

    /**
     * Checks, before anything is made, that the caller may add stock at the branch ({@code retail.stocktake.commit} there; a
     * store or shop that keeps goods), and for a list kept on the phone offline the day its stock is dated, the day
     * it was made, judged as every entry kept offline is (ADR-067 decision 13). Writes nothing.
     *
     * @param branchId the branch asked for, or null for the caller's one branch
     * @param occurredAt with {@code onlineAsOf}, the offline block of a list sent from the phone's outbox; both null online
     */
    Opening check(UUID branchId, Instant occurredAt, Instant onlineAsOf);

    /**
     * Adds each row's quantity to its item's stock at the branch, as opening stock, in the order given. The stock of every item is
     * locked first, as one set in item order, so an import and a sale of the same items never wait for each other (issue #1704);
     * therefore called once for an import, with all its rows.
     */
    void add(Opening at, List<Counted> rows, UUID importId);

    /** The audit row of a list kept offline and dated by the phone; nothing for a list sent online. */
    void recordedOffline(Opening at, Instant occurredAt, Instant onlineAsOf, UUID importId);

    /**
     * Issue #1161 (ADR-174): refuses, with a 403, a caller who may not buy stock ({@code retail.purchase.create}) at the
     * branch, before anything is made, when the list was bought.
     */
    void mayBuy(Opening at);

    /**
     * Issue #1161: the list's quantities bought at the branch, one purchase of a line per item, paid from its cash or mobile
     * money or owed to the supplier, as Buy stock records it, in the import's transaction.
     */
    Paid buy(Opening at, List<Line> lines, String method, UUID supplierId);

    /** How many there are of one item: exactly {@code qty}, more than 0, in the item's own unit. */
    record Counted(UUID productId, BigDecimal qty) {}

    /** One item of a list bought: how many and what one cost. */
    record Line(UUID productId, BigDecimal qty, long costMinor) {}

    /** The purchase recorded and what it cost. */
    record Paid(String purchaseNo, long totalMinor) {}

    /**
     * The branch the stock goes to and the day it is dated: the day a list kept on the phone offline was made, or null for
     * today, read once the stock is locked (issue #1710).
     */
    record Opening(UUID branchId, LocalDate day) {}
}
