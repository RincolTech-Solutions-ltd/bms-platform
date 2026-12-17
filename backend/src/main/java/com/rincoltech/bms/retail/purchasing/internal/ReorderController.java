package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.BuildRequest;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.Built;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.LeadDays;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.LeadDaysList;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.LeadDaysRequest;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.Reorder;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/retail/reorder} (purchasing capability; issue #1150, ADR-177; chapter 7 section 7.11.20). Each answers 404
 * {@code capability_not_enabled} while purchasing is off.
 */
@RestController
@RequestMapping(path = "/api/v1/retail/reorder", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-purchasing")
class ReorderController {

    private final ReorderService service;

    ReorderController(ReorderService service) {
        this.service = service;
    }

    @GetMapping
    @RequiresPermission("retail.purchase.create")
    @Operation(
            summary =
                    "The items that run out before the next delivery at the caller's shops, with a suggested order per"
                            + " supplier (issue #1150)",
            operationId = "getRetailReorder")
    Reorder plan(@RequestParam(name = "branch_id", required = false) UUID branchId) {
        return service.plan(branchId);
    }

    @PostMapping(path = "/orders", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.purchase.create")
    @Operation(
            summary = "Make one draft purchase order per supplier and shop from the lines sent (issue #1150); M",
            operationId = "buildRetailReorderOrders")
    ResponseEntity<Built> build(
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody BuildRequest request) {
        Outcome<Built> outcome = service.build(idempotencyKey, request);
        ResponseEntity.BodyBuilder response = ResponseEntity.status(HttpStatus.CREATED);
        if (outcome.replayed()) {
            response.header("Idempotent-Replayed", "true");
        }
        return response.body(outcome.body());
    }

    @GetMapping(path = "/suppliers")
    @RequiresPermission("retail.purchase.create")
    @Operation(
            summary = "The suppliers in use with how many days each takes to deliver, for the Delivery days list (issue"
                    + " #1150)",
            operationId = "listRetailSupplierLeadDays")
    LeadDaysList leadDaysList() {
        return service.leadDaysList();
    }

    @GetMapping(path = "/suppliers/{supplier_id}")
    @RequiresPermission("retail.purchase.create")
    @Operation(
            summary = "How many days a supplier takes to deliver, as the Delivery days page shows it (issue #1150)",
            operationId = "getRetailSupplierLeadDays")
    LeadDays leadDays(@PathVariable("supplier_id") UUID supplierId) {
        return service.leadDays(supplierId);
    }

    @PutMapping(path = "/suppliers/{supplier_id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("retail.purchase.create")
    @Operation(
            summary = "Set or clear how many days a supplier takes to deliver (issue #1150)",
            operationId = "setRetailSupplierLeadDays")
    LeadDays leadDays(@PathVariable("supplier_id") UUID supplierId, @Valid @RequestBody LeadDaysRequest request) {
        return service.setLeadDays(supplierId, request);
    }
}
