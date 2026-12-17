package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.ApplyRequest;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.ApplyResult;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.SuggestRequest;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.Suggestions;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyBatch;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyBatchRequest;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyList;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/retail/naming} (chapter 7 section 7.11.20; issue #1207 slice 1, ADR-186): the naming suggestions while
 * a new category or item is named, and Tidy my names. No handler is transactional: the model is asked with no
 * connection held.
 */
@RestController
@RequestMapping(path = "/api/v1/retail/naming", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-catalogue")
class NamingController {

    private final NamingService service;

    NamingController(NamingService service) {
        this.service = service;
    }

    @PostMapping("/suggestions")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary =
                    "Suggestions for a new category or item name: the free checks, then the AI assistant (issue #1207)",
            operationId = "suggestRetailNames")
    Suggestions suggest(@Valid @RequestBody SuggestRequest request) {
        return service.suggest(request);
    }

    @GetMapping("/tidy")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Tidy my names: the merges and renames the free checks suggest; the owner's (issue #1207)",
            operationId = "listRetailTidyNames")
    TidyList tidy() {
        return service.tidy();
    }

    @PostMapping("/tidy/batches")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Tidy my names: one batch of the names left, checked by the AI assistant (issue #1207)",
            operationId = "checkRetailTidyBatch")
    TidyBatch batch(@Valid @RequestBody TidyBatchRequest request) {
        return service.tidyBatch(request.batch());
    }

    @PostMapping("/tidy/apply")
    @RequiresPermission("retail.catalogue.manage")
    @Operation(
            summary = "Tidy my names: apply the ticked rows, each on its own; nothing is deleted (issue #1207)",
            operationId = "applyRetailTidyNames")
    ApplyResult apply(@Valid @RequestBody ApplyRequest request) {
        return service.apply(request);
    }
}
