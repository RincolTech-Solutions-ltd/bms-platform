package com.rincoltech.bms.retail.catalogue.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import java.util.UUID;

/** Prices to check (issue #1145, ADR-171, FR-RET-122): {@code GET /api/v1/retail/prices/to-check}. */
final class PriceCheckApi {

    private PriceCheckApi() {}

    @Schema(name = "RetailPriceToCheck")
    record ToCheckItem(
            UUID productId,
            String code,
            String description,
            String unit,

            @Schema(description = "The item's selling price now, per base unit")
            long sellMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "The cost checked against: the higher of the last price paid and the highest average"
                            + " cost of a branch holding the item. Present only for retail.profit.read")
            Long costMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "The lowest price allowed: the cost plus the minimum profit of its band, or the cost"
                            + " plus one with no band. Present only for retail.profit.read")
            Long lowestPriceMinor,

            @Schema(
                    description = "below_cost: the price does not clear the cost; below_minimum_profit: it clears the"
                            + " cost but not the minimum profit",
                    allowableValues = {"below_cost", "below_minimum_profit"})
            String reason,

            @Schema(
                    description =
                            "The margin from before the cost went up, never below the lowest price allowed, rounded"
                                    + " up to the business's usual price ending (ADR-171). Applied through POST"
                                    + " /retail/products/{id}/prices")
            long suggestedSellMinor,

            String currency,

            @Schema(description = "The product's version, for the If-Match of the price change")
            int version) {}

    @Schema(name = "RetailPricesToCheck")
    record ToCheck(@Schema(description = "A to Z by name") List<ToCheckItem> items, int count) {}
}
