package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.catalogue.internal.PriceCheckApi.ToCheck;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** {@code /api/v1/retail/prices/to-check} (issue #1145, ADR-171, FR-RET-122). */
@RestController
@RequestMapping(path = "/api/v1/retail/prices", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-catalogue")
class PriceCheckController {

    private final PriceCheckService service;

    PriceCheckController(PriceCheckService service) {
        this.service = service;
    }

    @GetMapping("/to-check")
    @RequiresPermission("retail.price.edit")
    @Operation(
            summary = "Items whose own selling price is below cost or the minimum profit, with a suggested price",
            description = "Needs retail.profit.read as well as retail.price.edit: every row shows the cost (ADR-171).",
            operationId = "listRetailPricesToCheck")
    ToCheck toCheck(
            @Parameter(
                            description = "A purchase or goods receipt: only the items whose cost it raised; every item"
                                    + " when absent")
                    @RequestParam(name = "delivery_id", required = false)
                    UUID deliveryId) {
        // ADR-171 decision 3: the list is cost figures, so the cost permission as well as the price one.
        if (!CurrentPrincipal.require().hasPermission(CatalogueService.PROFIT_READ)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "You do not have permission to perform this action.");
        }
        return service.read(deliveryId);
    }
}
