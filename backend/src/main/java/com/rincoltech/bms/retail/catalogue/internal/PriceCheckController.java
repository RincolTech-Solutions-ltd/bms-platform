package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.catalogue.internal.PriceCheckApi.ToCheck;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import java.util.UUID;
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

    /** The most items one ask names (a URL stays short); a screen with more asks for every item and keeps its own. */
    static final int MAX_IDS = 100;

    private final PriceCheckService service;

    PriceCheckController(PriceCheckService service) {
        this.service = service;
    }

    @GetMapping("/to-check")
    @RequiresPermission("retail.price.edit")
    @Operation(
            summary = "Items whose own selling price is below cost or the minimum profit, with a suggested price",
            operationId = "listRetailPricesToCheck")
    ToCheck toCheck(
            @Parameter(description = "Only these items (the items of one delivery); every item when absent")
                    @RequestParam(name = "product_id", required = false)
                    List<UUID> productIds) {
        List<UUID> ids = productIds == null ? List.of() : productIds;
        if (ids.size() > MAX_IDS) {
            throw ApiException.validation(List.of(
                    new FieldProblem("product_id", "too_many", "Ask about at most " + MAX_IDS + " items at once.")));
        }
        return service.read(ids);
    }
}
