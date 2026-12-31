package com.rincoltech.bms.retail.catalogue.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Request and response bodies of the price list routes (ADR-033, issue #195; chapter 7 section 7.11.20). A list item
 * states a price in minor units per unit; the cost of an item is never sent, only {@code below_cost} and only with
 * {@code retail.profit.read}.
 */
final class PriceListApi {

    static final String COST_ONLY = "Present only with retail.profit.read";

    private PriceListApi() {}

    @Schema(name = "RetailPriceListRequest")
    record PriceListRequest(
            @NotBlank @Size(max = 100) String name,

            @Schema(description = "Refuse a product that is not in the list instead of using the retail price")
            Boolean strict,

            @Schema(
                    description =
                            "Everyone who sells can use these prices (issue #1808); absent means yes for a list named Wholesale"
                                    + " and no for any other")
            Boolean staffMayUse) {}

    @Schema(name = "RetailPriceListUpdate", description = "Omitted fields are unchanged; a list is never deleted")
    record UpdatePriceListRequest(
            @Size(min = 1, max = 100) String name,
            Boolean strict,
            Boolean active,

            @Schema(description = "Everyone who sells can use these prices (issue #1808)")
            Boolean staffMayUse) {}

    @Schema(name = "RetailPriceList")
    record PriceList(
            UUID id,
            String name,
            String currency,
            boolean strict,
            boolean active,

            @Schema(
                    description =
                            "Everyone who sells can use these prices (issue #1808): they read the list and may sell from it")
            boolean staffMayUse,

            @Schema(description = "Items that apply today or later")
            int currentItems,

            @Schema(description = "Different items with a price that applies today or later (issue #1345)")
            int currentProducts,

            @Schema(description = "Prices that apply today, those still to start left out (issue #1613)")
            int pricesToday,

            @Schema(description = "Send as If-Match when updating")
            int version) {}

    @Schema(name = "RetailPriceListList")
    record PriceListList(List<PriceList> items) {}

    @Schema(name = "RetailPriceListItemRequest")
    record ItemRequest(
            @NotNull UUID productId,

            @Schema(description = "The product's base unit or one of its active packs") @NotNull
            UUID unitId,

            @PositiveOrZero
            @Digits(integer = 11, fraction = 3)
            @Schema(
                    type = "string",
                    description = "The quantity break, in unit_id; absent or 0 means from any quantity")
            BigDecimal minQty,

            @NotNull
            @PositiveOrZero
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(description = "Per unit_id, in minor units")
            Long priceMinor,

            @Schema(description = "The first day it applies; defaults to today and is never in the past")
            LocalDate validFrom,

            @Schema(description = "The last day it applies; absent means open ended")
            LocalDate validTo) {}

    @Schema(
            name = "RetailPriceListItemEnd",
            description =
                    "Ends an open item: it applies up to and including valid_to. For one that starts today or later,"
                            + " the day before valid_from stops it at once (ADR-243). A price that has not started gives the one"
                            + " before it back its open end, when that one's ended_by_item_id names it (issue #1624)")
    record EndItemRequest(@NotNull LocalDate validTo) {}

    @Schema(name = "RetailPriceListItem")
    record Item(
            UUID id,
            UUID priceListId,
            UUID productId,
            String code,
            String description,
            UUID unitId,
            String unit,

            @Schema(description = "Three places, for example 10.000")
            String minQty,

            long priceMinor,
            LocalDate validFrom,
            LocalDate validTo,

            @Schema(
                    description =
                            "Issue #1624: the later price that gave this one its last day; absent when a person chose the day."
                                    + " Stopping that price before it starts takes the last day off again (ADR-243)")
            UUID endedByItemId,

            @Schema(
                    description =
                            "scheduled (starts later), current, or ended. An ended item whose valid_to is before its"
                                    + " valid_from was changed or taken off by its first day (ADR-243)")
            String status,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Boolean belowCost,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "Issue #1077: the lowest price allowed per unit in this list: by the list's own band"
                            + " set, or the cost when it has none (issue #1787); sent only when below_cost is true and"
                            + " the caller holds retail.profit.read")
            Long lowestPriceMinor) {}

    @Schema(name = "RetailPriceListItemPage")
    record ItemPage(List<Item> items, String nextCursor) {}

    @Schema(name = "RetailCustomerGroupRequest")
    record GroupRequest(
            @NotBlank @Size(max = 100) String name,

            @Schema(
                    description =
                            "The list every customer of the group is priced from, unless the customer has their own")
            UUID priceListId) {}

    @Schema(
            name = "RetailCustomerGroupUpdate",
            description = "Replaces the group's fields; an absent price_list_id clears the list. Never deleted")
    record UpdateGroupRequest(
            @NotBlank @Size(max = 100) String name,
            UUID priceListId,
            @NotNull Boolean active) {}

    @Schema(name = "RetailCustomerGroup")
    record Group(
            UUID id,
            String name,
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID priceListId,
            @JsonInclude(JsonInclude.Include.NON_NULL) String priceList,
            boolean active,
            @Schema(description = "Customers in the group") int customerCount,

            @Schema(description = "Send as If-Match when updating")
            int version) {}

    @Schema(name = "RetailCustomerGroupList")
    record GroupList(List<Group> items) {}

    @Schema(
            name = "RetailWholesalePricesRequest",
            description = "Issue #1628 (ADR-243): the wholesale prices changed on an item's own page")
    record WholesalePricesRequest(
            @Schema(description = WholesalePrices.LIST_DOC) UUID wholesaleListId,

            @Schema(description = WholesalePrices.REF_DOC) UUID wholesaleListRef,

            @NotEmpty @Size(max = 11) @Schema(description = WholesalePrices.PRICES_DOC)
            List<WholesalePrices.@NotNull @Valid Price> wholesalePrices) {}

    @Schema(
            name = "RetailWholesaleCheckRequest",
            description =
                    "Issue #1628: the wholesale prices of one item as they are typed, judged as they will be once saved")
    record WholesaleCheckRequest(
            @Schema(description = "The item; left out for one that is not saved yet, and then cost_minor is needed")
            UUID productId,

            @Schema(description = "The category of an item that is not saved yet, whose minimum profit applies")
            UUID categoryId,

            @Schema(description = "The price list the prices go in; left out while it is still to be made")
            UUID priceListId,

            @PositiveOrZero
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(
                    description =
                            "What one of the item's own unit costs once this is saved; its cost now when left out."
                                    + " Read only from a caller with retail.profit.read")
            Long costMinor,

            @NotEmpty @Size(max = 11) List<@NotNull @Valid TypedPrice> prices) {}

    @Schema(name = "RetailWholesaleTypedPrice")
    record TypedPrice(
            @Positive
            @Digits(integer = 11, fraction = 3)
            @Schema(
                    type = "string",
                    description = "How many of the item's own unit one of this unit holds; 1 when left out")
            BigDecimal factor,

            @NotNull @PositiveOrZero @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            Long priceMinor) {}

    @Schema(name = "RetailWholesaleCheckResult")
    record WholesaleCheckResult(
            @Schema(
                    description = "One for each price sent, in its order; none when a cost came from a caller without"
                            + " retail.profit.read")
            List<WholesaleCheck> prices) {}

    @Schema(
            name = "RetailWholesaleCheck",
            description =
                    "Yes or no, and which rule applied; never the cost (ADR-020 decision 5 as amended, issue #1628)")
    record WholesaleCheck(
            boolean ok,

            @Schema(
                    description =
                            "minimum_profit when the list has a band set of its own; at_cost when it has none, and then the"
                                    + " price may be the cost (issue #1787)",
                    allowableValues = {"minimum_profit", "above_cost", "at_cost"})
            String rule,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "The lowest price allowed for one of the unit, sent only when ok is false"
                            + " and the caller holds retail.profit.read")
            Long lowestPriceMinor) {}
}
