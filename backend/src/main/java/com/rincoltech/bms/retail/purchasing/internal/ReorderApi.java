package com.rincoltech.bms.retail.purchasing.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.retail.purchasing.internal.OrdersApi.Order;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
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
 * Bodies of the reorder routes (issue #1150, ADR-177). Quantities are decimal strings with three places; amounts are integer
 * minor units.
 */
final class ReorderApi {

    private ReorderApi() {}

    @Schema(
            name = "RetailReorder",
            description =
                    "The items that run out before the next delivery, grouped by the supplier each was last bought from")
    record Reorder(
            LocalDate asOf,
            String currency,

            @Schema(description = "Days of the recent window, which counts twice")
            int recentDays,

            @Schema(description = "Days of the longer window")
            int longDays,

            @Schema(description = "Days until the owner looks again, added to the lead days")
            int reviewDays,

            @Schema(description = "Days the suggested order keeps on the shelf once it arrives")
            int coverDays,

            @Schema(description = "Lead days used for a supplier with none set")
            int defaultLeadDays,

            @Schema(description = "True when the pace list hit its limit and some items may be missing")
            boolean truncated,

            List<SupplierGroup> suppliers) {}

    @Schema(
            name = "RetailReorderSupplier",
            description = "One supplier's items; no supplier_id for items never bought from one")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record SupplierGroup(
            UUID supplierId,
            String supplierName,

            @Schema(description = "The supplier's phone, for WhatsApp")
            String contact,

            @Schema(description = "False for a supplier no longer in use; its items cannot be ordered here")
            Boolean active,

            @Schema(description = "The supplier's own lead days; absent when never set")
            Integer leadDays,

            @Schema(description = "The lead days the list used")
            int leadDaysUsed,

            @Schema(
                    description =
                            "What the suggestions cost; absent for a supplier no longer in use, which has nothing to order")
            Long totalMinor,

            List<Line> lines) {}

    @Schema(name = "RetailReorderLine")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Line(
            UUID branchId,
            String branchName,
            UUID productId,
            String code,
            String description,

            @Schema(description = "The unit the item is counted in")
            String unit,

            @Schema(description = "Stock at the shop now, in that unit; none when below zero")
            String left,

            @Schema(description = "Still to come on draft, sent and partly received orders")
            String onOrder,

            @Schema(description = "Units sold a week at the blended pace")
            String soldPerWeek,

            @Schema(description = "Whole days the stock on the shelf lasts, 0 when it is out")
            int daysLeft,

            LocalDate runsOutOn,

            @Schema(description = "The buying pack, absent when the item is bought in its own unit")
            UUID unitId,

            @Schema(description = "The unit the suggestion is in: the buying pack or the item's unit")
            String buyUnit,

            @Schema(description = "Base units in one buying unit")
            String packFactor,

            @Schema(
                    description =
                            "Suggested quantity in the buying unit, whole packs; absent under a supplier no longer in use")
            String qty,

            @Schema(description = "The suggestion in base units; absent under a supplier no longer in use")
            String baseQty,

            @Schema(
                    description =
                            "Cost of one buying unit, from the item's cost now; absent under a supplier no longer in use")
            Long costMinor,

            @Schema(description = "The suggestion's cost; absent under a supplier no longer in use")
            Long lineTotalMinor) {}

    /** Orders one request may make, once a supplier and shop past {@link OrdersApi#MAX_LINES} lines is split. */
    static final int MAX_ORDERS = 20;
    /** Lines one request may carry: as many as {@link #MAX_ORDERS} full orders. */
    static final int MAX_BUILD_LINES = MAX_ORDERS * OrdersApi.MAX_LINES;

    @Schema(name = "RetailReorderBuildRequest")
    record BuildRequest(
            @NotEmpty @Size(max = MAX_BUILD_LINES) @Valid List<BuildLine> lines) {}

    @Schema(name = "RetailReorderBuildLine")
    record BuildLine(
            @NotNull UUID supplierId,
            @NotNull UUID branchId,
            @NotNull UUID productId,

            @Schema(description = "A buying pack of the item; absent means its own unit")
            UUID unitId,

            @NotNull @Positive @Digits(integer = 11, fraction = 3) @Schema(type = "string", example = "2")
            BigDecimal qty,

            @NotNull @PositiveOrZero @Max(OrdersApi.MAX_MINOR) @Schema(description = "Cost of one unit as entered")
            Long costMinor) {}

    @Schema(
            name = "RetailReorderBuilt",
            description = "One draft purchase order per supplier and shop, in the order asked")
    record Built(List<Order> orders) {}

    @Schema(name = "RetailSupplierLeadDaysRequest")
    record LeadDaysRequest(
            @Min(0) @Max(90) @Schema(description = "Whole days from order to delivery; absent or null clears it")
            Integer leadDays) {}

    @Schema(
            name = "RetailSupplierLeadDaysList",
            description = "The suppliers in use with their delivery days, by name, for the Delivery days list")
    record LeadDaysList(
            List<LeadDays> suppliers,

            @Schema(description = "True when there were more suppliers than the list shows")
            boolean truncated) {}

    @Schema(name = "RetailSupplierLeadDays")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record LeadDays(
            UUID supplierId,
            String supplierName,

            @Schema(description = "False for a supplier no longer in use")
            boolean active,

            @Schema(description = "The supplier's own lead days; absent when never set")
            Integer leadDays,

            @Schema(description = "The lead days Running out uses for this supplier")
            int leadDaysUsed) {}
}
