package com.rincoltech.bms.retail.catalogue.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * The per business minimum profit bands (issue #1022, ADR-020 decision 5 as amended): the owner's rule that a sale
 * line must clear not just the cost but the cost plus a minimum profit, which gets larger in steps as the item's
 * cost does. Never carries a cost or a profit figure to anyone but a caller editing this screen.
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

    @Schema(name = "RetailProfitBands")
    record Bands(
            @Schema(
                    description =
                            "Ordered by from_cost_minor; empty means every sale line only needs to clear the cost,"
                                    + " as before this setting existed")
            List<Band> bands,

            int version) {}

    @Schema(name = "RetailProfitBandsUpdate", description = "The whole table, replacing what was saved")
    record BandsUpdate(@Valid @Size(max = 50) List<@Valid @NotNull Band> bands) {}
}
