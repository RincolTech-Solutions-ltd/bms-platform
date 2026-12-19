package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.AcceptRequest;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.AcceptResult;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.HideRequest;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.QuietList;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.Suggestions;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/retail/stock/not-selling} and {@code /api/v1/retail/stock/minimum-suggestions}: the items that did not sell
 * lately and the suggested minimums of one branch (issue #1289, ADR-203).
 */
@RestController
@RequestMapping(path = "/api/v1/retail/stock", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-stock")
class SellingStockController {

    private final SellingStockService service;

    SellingStockController(SellingStockService service) {
        this.service = service;
    }

    @GetMapping("/not-selling")
    @RequiresPermission("retail.stock.read")
    @Operation(
            summary =
                    "Not selling lately: items held at the branch with no sale there in the selling window (issue #1289)",
            operationId = "listRetailQuietItems")
    QuietList quiet(
            @RequestParam("branch_id") UUID branchId,
            @RequestParam(name = "hidden", defaultValue = "false") boolean hidden) {
        return service.quiet(branchId, hidden);
    }

    @PostMapping(path = "/not-selling/hide", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.stock.read")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(
            summary =
                    "Hide an item from Not selling lately at a branch until it sells there again; retail.catalogue.manage or retail.stocktake.commit at that branch (issue #1289)",
            operationId = "hideRetailQuietItem")
    void hide(@Valid @RequestBody HideRequest request) {
        service.hide(request);
    }

    @PostMapping(path = "/not-selling/unhide", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.stock.read")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(
            summary =
                    "Show a hidden item on Not selling lately again; retail.catalogue.manage or retail.stocktake.commit at that branch; 404 when it is not hidden (issue #1289)",
            operationId = "unhideRetailQuietItem")
    void unhide(@Valid @RequestBody HideRequest request) {
        service.unhide(request);
    }

    @GetMapping("/minimum-suggestions")
    @RequiresPermission("retail.stock.read")
    @Operation(
            summary =
                    "Suggested minimums at a branch: about a week of each selling item's sales, at least 1, never over the owner's own (issue #1289)",
            operationId = "listRetailMinimumSuggestions")
    Suggestions suggestions(@RequestParam("branch_id") UUID branchId) {
        return service.suggestions(branchId);
    }

    @PostMapping(path = "/minimum-suggestions/accept", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.stock.read")
    @Operation(
            summary =
                    "Accept suggested minimums as the branch's own levels, skipping any the owner set; retail.catalogue.manage or retail.stocktake.commit at that branch (issue #1289)",
            operationId = "acceptRetailMinimumSuggestions")
    AcceptResult accept(@Valid @RequestBody AcceptRequest request) {
        return service.accept(request);
    }
}
