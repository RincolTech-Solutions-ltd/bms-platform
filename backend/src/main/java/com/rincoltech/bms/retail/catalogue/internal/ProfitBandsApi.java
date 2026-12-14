package com.rincoltech.bms.retail.catalogue.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/**
 * The per business minimum profit bands (issue #1022, ADR-020 decision 5 as amended): the owner's rule that a sale
 * line must clear not just the cost but the cost plus a minimum profit, which gets larger in steps as the item's
 * cost does. Never carries a cost or a profit figure to anyone but a caller editing this screen. Issue #1064: beside
 * the general bands, named band sets attached to item categories and to price lists; a sale line uses its price
 * list's set, else its category's set, else the general bands.
 */
final class ProfitBandsApi {

    private ProfitBandsApi() {}

    @Schema(name = "RetailProfitBand")
    record Band(
            @NotNull
            @PositiveOrZero
            @Schema(
                    description =
                            "The band starts at this cost per piece, in minor units; the first band must start at 0")
            Long fromCostMinor,

            @NotNull
            @PositiveOrZero
            @Schema(description = "The minimum profit per piece this band asks for, in minor units")
            Long minProfitMinor) {}

    @Schema(name = "RetailProfitBandSet", description = "A named set of bands and what it is attached to (issue #1064)")
    record BandSet(
            UUID id,

            String name,

            @Schema(description = "Ordered by from_cost_minor; never empty, the first band starts at 0")
            List<Band> bands,

            @Schema(
                    description =
                            "The item categories that use this set, unless the line is priced from a price list that has a set")
            List<UUID> categoryIds,

            @Schema(description = "The price lists whose set this is: it applies to the lines priced from this list")
            List<UUID> priceListIds) {}

    @Schema(name = "RetailProfitBands")
    record Bands(
            @Schema(
                    description =
                            "The general bands, ordered by from_cost_minor; empty means a sale line with no set only"
                                    + " needs to clear the cost, as before this setting existed")
            List<Band> bands,

            @Schema(description = "The named sets, by name (issue #1064)")
            List<BandSet> sets,

            int version) {}

    @Schema(name = "RetailProfitBandSetUpdate", description = "One named set as saved; no id means a new set")
    record BandSetUpdate(
            @Schema(description = "The set being kept; absent for a new set")
            UUID id,

            @NotBlank @Size(max = 60) String name,

            @NotNull @Valid @Size(max = 50) List<@Valid @NotNull Band> bands,

            @Size(max = 500) List<@NotNull UUID> categoryIds,

            @Size(max = 500) List<@NotNull UUID> priceListIds) {}

    @Schema(name = "RetailProfitBandsUpdate", description = "The whole table, replacing what was saved")
    record BandsUpdate(
            @Valid @Size(max = 50) List<@Valid @NotNull Band> bands,

            @Schema(
                    description =
                            "Every named set, replacing what was saved: a set left out is removed. Absent leaves the"
                                    + " sets as they are, so an older screen that only knows the general bands keeps"
                                    + " working")
            @Valid
            @Size(max = 20)
            List<@Valid @NotNull BandSetUpdate> sets) {}
}
