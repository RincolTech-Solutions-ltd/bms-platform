package com.rincoltech.bms.retail.catalogue;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

/**
 * The items whose own selling price no longer clears their cost or their minimum profit (issue #1145, ADR-171,
 * FR-RET-122), each with a suggested new price, read in the caller's transaction. The Buy stock done screen and Stock
 * then Prices to check read it through {@code GET /api/v1/retail/prices/to-check}; the evening report (issue #1144)
 * calls it in process for its "items below cost or minimum profit" line.
 *
 * <p>The cost an item is checked against is the higher of the last price paid ({@code retail_products.cost_minor})
 * and the highest average cost of a branch that holds it (ADR-079), so an item a sale would refuse at any branch is
 * listed. The floor is {@code bms_retail_profit_floor} for that cost and the item (its category's set, else the general
 * bands, ADR-020 decision 5 as amended); with no band the price must be above the cost. Only the item's own selling
 * price is checked: price lists and the own price of a pack are not.
 *
 * <p>The answer carries cost and floor figures: a caller that shows it to a person drops them unless that person
 * holds {@code retail.profit.read}.
 */
public interface PricesToCheck {

    /** Why an item is listed: its price does not clear its cost, or it clears the cost but not the minimum profit. */
    String BELOW_COST = "below_cost";

    String BELOW_MINIMUM_PROFIT = "below_minimum_profit";

    /**
     * Every active item whose selling price is below its floor, A to Z by name; only those of {@code productIds} when it
     * is not empty (the items of one delivery).
     */
    List<Item> list(Collection<UUID> productIds);

    /**
     * One item to check. {@code floorMinor} is the lowest price allowed (the band's floor, or the cost plus one minor
     * unit with no band); {@code suggestedSellMinor} keeps the item's margin from before its cost went up, never below
     * the floor, rounded up to the business's usual price ending (ADR-171); {@code version} is the product's, for the
     * If-Match of the price change.
     */
    record Item(
            UUID productId,
            String code,
            String description,
            String unit,
            long sellMinor,
            long costMinor,
            long floorMinor,
            String reason,
            long suggestedSellMinor,
            String currency,
            int version) {}
}
