package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.Bands;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.BandsUpdate;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** {@code /api/v1/retail/settings/profit-bands} (issue #1022, ADR-020 decision 5 as amended). */
@RestController
@RequestMapping(path = "/api/v1/retail/settings/profit-bands", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-catalogue")
class ProfitBandsController {

    private final ProfitBandsService service;

    ProfitBandsController(ProfitBandsService service) {
        this.service = service;
    }

    @GetMapping
    @RequiresPermission("retail.price.edit")
    @Operation(
            summary = "The business's minimum profit bands, empty meaning today's rule (above cost)",
            operationId = "getRetailProfitBands")
    ResponseEntity<Bands> get() {
        Bands b = service.get();
        return ResponseEntity.ok().eTag(String.valueOf(b.version())).body(b);
    }

    @PutMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.price.edit")
    @Operation(
            summary = "Replace the whole table of bands under If-Match; audited with the old and new bands",
            operationId = "updateRetailProfitBands")
    ResponseEntity<Bands> update(
            @RequestHeader(name = "If-Match", required = false) String ifMatch,
            @Valid @RequestBody BandsUpdate request) {
        Bands b = service.update(ifMatch, request);
        return ResponseEntity.ok().eTag(String.valueOf(b.version())).body(b);
    }
}
