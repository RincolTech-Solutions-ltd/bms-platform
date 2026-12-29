package com.rincoltech.bms.retail.catalogue;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.PositiveOrZero;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * The prices of a price list set where an item is added (Quick add) or restocked (Buy stock), in the caller's transaction and
 * under its Idempotency-Key (issue #1613, ADR-243). The rules are those of the price list routes: the {@code price_lists}
 * capability and {@code retail.pricelist.manage}, a unit the item is sold in, one price per unit at a time, nothing deleted and
 * every write audited. A price counts from now, also when the one it replaces started today.
 */
public interface WholesalePrices {

    /** The list made with a business's first wholesale price. */
    String LIST_NAME = "Wholesale";

    /** What a request says of the list, for the OpenAPI description on both routes. */
    String LIST_DOC =
            "Issue #1613 (ADR-243): the price list wholesale_prices go in, one that is switched on. Left out: the"
                    + " list named Wholesale, made when the business has no list at all; else its only list that is switched on; else"
                    + " 422, so the person chooses";

    String REF_DOC = "Issue #1613 (ADR-243): without wholesale_list_id, the temporary id a phone gave the list"
            + " Wholesale it showed (no list of another name is used), so a sale it priced from that list names the same list once both are sent";

    String PRICES_DOC =
            "Issue #1613 (ADR-243): prices of the item in the wholesale list, one per unit, from any quantity and from"
                    + " now on (price_lists capability, retail.pricelist.manage); saved with the rest or not at all. Send only the"
                    + " prices to change";

    /** One price: {@code unitId} null is the item's own unit; {@code clear} takes the price off instead. */
    @Schema(
            name = "RetailWholesalePrice",
            description = "Issue #1613: a wholesale price of one unit, or clear to take it off")
    record Price(
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The item's own unit when left out, or one of the packs it is sold in")
            UUID unitId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @PositiveOrZero
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(description = "For one of the unit, in minor units; required unless clear is true")
            Long priceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "True takes the unit's price off the list; sent without price_minor")
            Boolean clear) {}

    /** The prices of one item; {@code field} is where they stand in the request ({@code lines[0].wholesale_prices}). */
    record ItemPrices(String field, UUID productId, List<Price> prices) {}

    /** The list the prices go in, held for the transaction. */
    record Target(UUID listId, String name) {}

    @Schema(
            name = "RetailWholesaleSaved",
            description = "Issue #1613: the price list the prices went in, and each as it is now")
    record Saved(UUID priceListId, String priceList, List<SavedPrice> prices) {}

    @Schema(name = "RetailWholesaleSavedPrice")
    record SavedPrice(
            UUID productId,
            String description,
            UUID unitId,
            String unit,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "Absent when the price was taken off")
            Long priceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "As on the price list; present only with retail.profit.read")
            Boolean belowCost,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "As on the price list: the lowest price allowed, when below_cost and a minimum profit applies")
            Long lowestPriceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "True when the price sent was not saved: it was kept on a phone with no network and the"
                                    + " price was set or taken off after that. What is given is the price as it stays")
            Boolean newerKept) {}

    /** What is wrong with {@code prices} as sent: each names a price or clear, never both, and each unit once. */
    static void check(String field, List<Price> prices, List<FieldProblem> problems) {
        if (prices == null) {
            return;
        }
        java.util.Set<UUID> seen = new java.util.HashSet<>();
        for (int i = 0; i < prices.size(); i++) {
            Price p = prices.get(i);
            String at = field + "[" + i + "]";
            if ((p.priceMinor() == null) != Boolean.TRUE.equals(p.clear())) {
                problems.add(
                        new FieldProblem(at + ".price_minor", "required", "Send the price, or clear to take it off."));
            }
            if (!seen.add(p.unitId())) {
                problems.add(new FieldProblem(at + ".unit_id", "duplicate", "Name each unit once."));
            }
        }
    }

    /**
     * Finds the list (or makes Wholesale) and holds it. Called before the caller locks an item or a balance, since a price list
     * write holds its list before it touches the item: in the other order two saves could wait for each other. Refused with 422
     * when the feature is off or the list is not there or switched off, and 403 without {@code retail.pricelist.manage}.
     */
    Target open(UUID listId, UUID listRef);

    /**
     * Sets or takes off each price, from now on. Called after the item's cost is as this save leaves it. {@code madeAt} is when
     * a save kept on a phone with no network was made, null for any other: a price decided after that stays as it is.
     * {@code today} is the day the caller's whole save counts as (issue #1637).
     */
    Saved save(Target target, List<ItemPrices> items, LocalDate today, Instant madeAt);
}
