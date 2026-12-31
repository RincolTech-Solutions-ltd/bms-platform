package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.approvals.ApprovalWaiting;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.AuthenticatedEndpoint;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Customer;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerBalance;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerList;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerPricingRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.CustomerRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.EditRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PaymentList;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PaymentRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PaymentResult;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PriceFloorCheckRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.PriceFloorCheckResult;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Resolution;
import com.rincoltech.bms.retail.sales.internal.SalesApi.ResolveRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Sale;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SalePage;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.UpdateCustomerRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.VoidRequest;
import com.rincoltech.bms.retail.sales.internal.SalesSummaryApi.Summary;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.net.URI;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** {@code /api/v1/retail} sales and customer routes (chapter 7 section 7.11.20; FR-RET-04, FR-RET-05). */
@RestController
@RequestMapping(path = "/api/v1/retail", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-sales")
class SalesController {

    private final SalesService service;

    private final SalesSummaryService summaryService;

    private final CreditBuyersService creditBuyers;

    SalesController(SalesService service, SalesSummaryService summaryService, CreditBuyersService creditBuyers) {
        this.service = service;
        this.summaryService = summaryService;
        this.creditBuyers = creditBuyers;
    }

    @PostMapping("/sales")
    @RequiresPermission("retail.sale.create")
    @Operation(
            summary = "Record a sale: snapshots, stock and journals in one transaction (FR-RET-04); M",
            operationId = "createRetailSale")
    ResponseEntity<Sale> create(
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody SaleRequest request) {
        Outcome<Sale> outcome;
        try {
            outcome = service.create(idempotencyKey, request);
        } catch (ApiException e) {
            // Issue #1803: another copy of this very sale may have been recorded under the key at the same moment.
            if (!Idempotency.KEY_REUSED.equals(e.code())) {
                throw e;
            }
            outcome = new Outcome<>(service.recordedMeanwhile(request).orElseThrow(() -> e), true);
        }
        ResponseEntity.BodyBuilder response = ResponseEntity.created(
                URI.create("/api/v1/retail/sales/" + outcome.body().id()));
        if (outcome.replayed()) {
            response.header("Idempotent-Replayed", "true");
        }
        return response.body(outcome.body());
    }

    @GetMapping("/sales")
    @RequiresPermission("retail.sale.read")
    @Operation(
            summary = "Sales in the caller's branch scope",
            operationId = "listRetailSales",
            description =
                    "ADR-055: without retail.sale.all_sellers in every branch covered, only the caller's own sales; a seller_id other than one's own is 403")
    SalePage list(
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds,
            @RequestParam(name = "from", required = false) LocalDate from,
            @RequestParam(name = "to", required = false) LocalDate to,
            @RequestParam(name = "customer_id", required = false) UUID customerId,
            @RequestParam(name = "payment_method", required = false) String paymentMethod,
            @RequestParam(name = "product_id", required = false) UUID productId,
            @RequestParam(name = "buyer", required = false) String buyer,
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "owing", required = false) String owing,
            @RequestParam(name = "seller_id", required = false) UUID sellerId,
            @RequestParam(name = "category_id", required = false) UUID categoryId,
            @RequestParam(name = "newest_first", required = false, defaultValue = "false") boolean newestFirst,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return service.list(
                branchIds,
                from,
                to,
                customerId,
                paymentMethod,
                productId,
                buyer,
                status,
                owing,
                sellerId,
                categoryId,
                newestFirst,
                limit,
                cursor);
    }

    // JUSTIFICATION-A3: a new read route is one handler; the grouped query lives in its own service (issues #328,
    // #341).
    @GetMapping("/sales/summary")
    @RequiresPermission("retail.sale.read")
    @Operation(
            summary = "Sales grouped by a chain of levels with a summary per group (issues #328, #341)",
            operationId = "summariseRetailSales",
            description =
                    "ADR-055: without retail.sale.all_sellers in every branch covered, only the caller's own sales; a seller_id other than one's own is 403")
    Summary summary(
            @RequestParam(name = "group_by") String groupBy,
            @RequestParam(name = "level", required = false) String level,
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds,
            @RequestParam(name = "from", required = false) LocalDate from,
            @RequestParam(name = "to", required = false) LocalDate to,
            @RequestParam(name = "customer_id", required = false) UUID customerId,
            @RequestParam(name = "payment_method", required = false) String paymentMethod,
            @RequestParam(name = "product_id", required = false) UUID productId,
            @RequestParam(name = "buyer", required = false) String buyer,
            @RequestParam(name = "owing", required = false) String owing,
            @RequestParam(name = "seller_id", required = false) UUID sellerId,
            @RequestParam(name = "category_id", required = false) UUID categoryId,
            @RequestParam(name = "item_id", required = false) UUID itemId,
            @Parameter(description = "Only the lines sold this way (issue #1817): retail, or a price list's id")
                    @RequestParam(name = "sold_as", required = false)
                    String soldAs,
            @RequestParam(name = "offset", required = false) Integer offset) {
        return summaryService.summary(new SalesSummaryService.Query(
                groupBy,
                level,
                branchIds,
                from,
                to,
                customerId,
                paymentMethod,
                productId,
                buyer,
                owing,
                sellerId,
                categoryId,
                itemId,
                soldAs,
                offset));
    }

    @GetMapping("/sales/credit-buyers")
    @RequiresPermission("retail.sale.read")
    @Operation(
            summary = "Who owes on credit sales, one row a buyer, the late first (issue #1509)",
            operationId = "listRetailCreditBuyers",
            description =
                    "ADR-055: without retail.sale.all_sellers in every branch covered, only what is owed on the caller's own sales")
    CreditBuyersApi.Buyers creditBuyers(
            @RequestParam(name = "branch_id", required = false) List<UUID> branchIds,
            @RequestParam(name = "buyer", required = false) String buyer,
            @RequestParam(name = "due", required = false) String due,
            @RequestParam(name = "offset", required = false) Integer offset,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return creditBuyers.buyers(branchIds, buyer, due, offset, limit);
    }

    @GetMapping("/sales/{sale_id}")
    @RequiresPermission("retail.sale.read")
    @Operation(summary = "A sale with its lines", operationId = "getRetailSale")
    Sale get(@PathVariable("sale_id") UUID id) {
        return service.get(id);
    }

    @PostMapping("/sales/{sale_id}/void")
    @RequiresPermission("retail.sale.void")
    @Operation(
            summary = "Void a sale by reversal (FR-RET-04), or ask an administrator first (ADR-091)",
            operationId = "voidRetailSale")
    @ApiResponse(
            responseCode = "200",
            description = "The sale, voided",
            content =
                    @Content(
                            mediaType = MediaType.APPLICATION_JSON_VALUE,
                            schema = @Schema(implementation = Sale.class)))
    @ApiResponse(
            responseCode = "202",
            description =
                    "Sale voids ask for approval and this sale's total reaches the amount: the void waits for an administrator and"
                            + " nothing changed yet",
            content =
                    @Content(
                            mediaType = MediaType.APPLICATION_JSON_VALUE,
                            schema = @Schema(implementation = ApprovalWaiting.class)))
    ResponseEntity<?> voidSale(@PathVariable("sale_id") UUID id, @Valid @RequestBody VoidRequest request) {
        SalesService.VoidOutcome outcome = service.voidSale(id, request);
        return outcome.waiting() != null
                ? ResponseEntity.status(HttpStatus.ACCEPTED).body(outcome.waiting())
                : ResponseEntity.ok(outcome.sale());
    }

    // JUSTIFICATION-A3: the Edit route of issue #1010, the sale's counterpart of the restock's replace route.
    @PostMapping("/sales/{sale_id}/edit")
    @RequiresPermission("retail.sale.void")
    @Operation(
            summary = "Edit a sale: replace it with a corrected one that keeps its date (issue #1010, ADR-044)",
            operationId = "editRetailSale")
    @ApiResponse(
            responseCode = "201",
            description =
                    "The corrected sale, dated like the original, which stays voided and names it. Its stock, journal entries"
                            + " and cash book money are dated today")
    @ApiResponse(
            responseCode = "422",
            description = "sale_has_payments, sale_has_returns, sale_from_order, sale_imported, edit_needs_approval,"
                    + " credit_method_fixed or nothing_changed; or the corrected sale breaks a rule of a sale."
                    + " A sale already voided, replaced or written off is 409 (sale_voided, sale_written_off)")
    ResponseEntity<Sale> edit(
            @PathVariable("sale_id") UUID id,
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody EditRequest request) {
        Outcome<Sale> outcome = service.edit(idempotencyKey, id, request);
        ResponseEntity.BodyBuilder response = ResponseEntity.status(HttpStatus.CREATED);
        if (outcome.replayed()) {
            response.header("Idempotent-Replayed", "true");
        }
        return response.body(outcome.body());
    }

    @PostMapping("/sales/{sale_id}/payments")
    @RequiresPermission("retail.sale.create")
    @Operation(
            summary = "Record a payment against a credit sale, partial allowed (FR-RET-05); M",
            operationId = "payRetailSale")
    ResponseEntity<PaymentResult> pay(
            @PathVariable("sale_id") UUID id,
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody PaymentRequest request) {
        Outcome<PaymentResult> outcome = service.pay(idempotencyKey, id, request);
        ResponseEntity.BodyBuilder response = ResponseEntity.status(HttpStatus.CREATED);
        if (outcome.replayed()) {
            response.header("Idempotent-Replayed", "true");
        }
        return response.body(outcome.body());
    }

    @GetMapping("/sales/{sale_id}/payments")
    @RequiresPermission("retail.sale.read")
    @Operation(summary = "Payments against a sale", operationId = "listRetailSalePayments")
    PaymentList payments(@PathVariable("sale_id") UUID id) {
        return service.payments(id);
    }

    @GetMapping("/customers")
    @RequiresPermission("retail.sale.read")
    @Operation(summary = "Credit buyers", operationId = "listRetailCustomers")
    CustomerList customers(
            @RequestParam(name = "query", required = false) String query,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return service.customers(query, limit, cursor);
    }

    @PostMapping("/customers")
    @RequiresPermission("retail.customer.manage")
    @Operation(summary = "Add a credit buyer (FR-RET-05)", operationId = "createRetailCustomer")
    ResponseEntity<Customer> createCustomer(@Valid @RequestBody CustomerRequest request) {
        Outcome<Customer> made = service.createCustomer(request);
        Customer created = made.body();
        // Issue #1055 (ADR-153): the same temporary id sent again answers the customer already made.
        return ResponseEntity.status(made.replayed() ? HttpStatus.OK : HttpStatus.CREATED)
                .headers(h -> {
                    if (made.replayed()) {
                        h.set("Idempotent-Replayed", "true");
                    }
                })
                .eTag(String.valueOf(created.version()))
                .body(created);
    }

    @PatchMapping("/customers/{customer_id}")
    @RequiresPermission("retail.customer.manage")
    @Operation(summary = "Edit a credit buyer's name or contact (#146)", operationId = "updateRetailCustomer")
    ResponseEntity<Customer> updateCustomer(
            @PathVariable("customer_id") UUID id,
            @RequestHeader(name = "If-Match", required = false) String ifMatch,
            @Valid @RequestBody UpdateCustomerRequest request) {
        Customer c = service.updateCustomer(id, ifMatch, request);
        return ResponseEntity.ok().eTag(String.valueOf(c.version())).body(c);
    }

    @PutMapping("/customers/{customer_id}/pricing")
    @RequiresPermission("retail.pricelist.manage")
    @Operation(
            summary = "Set a credit buyer's customer group and own price list under If-Match (issue #195)",
            operationId = "setRetailCustomerPricing")
    ResponseEntity<Customer> setPricing(
            @PathVariable("customer_id") UUID id,
            @RequestHeader(name = "If-Match", required = false) String ifMatch,
            @Valid @RequestBody CustomerPricingRequest request) {
        Customer c = service.setCustomerPricing(id, ifMatch, request);
        return ResponseEntity.ok().eTag(String.valueOf(c.version())).body(c);
    }

    @PostMapping("/prices/resolve")
    // Issue #1216: retail.sale.create or retail.document.issue at the branch, checked by the service (a sale and a new
    // quotation ask the same question; the answer is price and source only, never the cost).
    @AuthenticatedEndpoint(kind = "staff")
    @Operation(
            summary = "The price and its source for each line of a sale, as the sale would take them; never the cost"
                    + " (issue #195)",
            operationId = "resolveRetailPrices")
    Resolution resolve(@RequestBody ResolveRequest request) {
        return service.resolve(request);
    }

    @PostMapping("/sales/price-floor-check")
    @RequiresPermission("retail.sale.create")
    @Operation(
            summary = "Does this line clear the minimum profit floor? Never the cost (issues #1022 and #1064)",
            operationId = "checkRetailPriceFloor")
    PriceFloorCheckResult checkPriceFloor(@Valid @RequestBody PriceFloorCheckRequest request) {
        return service.checkPriceFloor(request);
    }

    @GetMapping("/customers/{customer_id}/balance")
    @RequiresPermission("retail.sale.read")
    @Operation(summary = "What a credit buyer owes (FR-RET-05)", operationId = "getRetailCustomerBalance")
    CustomerBalance balance(@PathVariable("customer_id") UUID id) {
        return service.balance(id);
    }
}
