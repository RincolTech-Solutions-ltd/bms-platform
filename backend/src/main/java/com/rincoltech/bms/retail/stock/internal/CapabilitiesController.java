package com.rincoltech.bms.retail.stock.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.approvals.Approvals;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.Problems;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.core.JsonParser;
import tools.jackson.core.JsonToken;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.ValueDeserializer;
import tools.jackson.databind.annotation.JsonDeserialize;

/**
 * {@code /api/v1/retail/settings/capabilities} (ADR-033, docs/specs/trade-capabilities.md section
 * 1). The group is stored by the core and validated by {@code retail.manifest}; these routes are
 * retail's and call the core settings write through its public interface.
 */
@RestController
@RequestMapping(path = "/api/v1/retail/settings/capabilities", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-stock")
class CapabilitiesController {

    private final RetailCapabilities capabilities;
    private final Approvals approvals;

    CapabilitiesController(RetailCapabilities capabilities, Approvals approvals) {
        this.capabilities = capabilities;
        this.approvals = approvals;
    }

    @Schema(name = "RetailCapabilities")
    record CapabilitiesResponse(
            @Schema(
                    allowableValues = {"shops", "stores_and_shops", "wholesale", "wholesale_and_shops"},
                    description =
                            "What kind of business this is (issue #424, ADR-092): a preset of the switches, never a mode;"
                                    + " shops (the default), stores_and_shops, wholesale or wholesale_and_shops")
            String profile,

            boolean branchRoles,
            boolean units,
            boolean priceLists,
            boolean customerAccounts,
            boolean documents,
            boolean purchasing,
            boolean transferReceipt,
            boolean returns,

            @Schema(
                    allowableValues = {"on_sale", "on_payment"},
                    description =
                            "How credit sales count in the reports, the dashboard and the daily savings (ADR-043):"
                                    + " on_sale (the default) counts them when they are made, on_payment only when the buyer pays."
                                    + " One way: on_payment starts the business day after it is asked for and cannot be switched off"
                                    + " once it has started (422 credit_rule_cannot_be_switched_off); until then asking for on_sale"
                                    + " cancels it")
            String creditSaleRecognition,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Read only: the first business day of the rule on_payment (the day after it was asked for), when it was"
                                    + " chosen; it can lie in the future. Credit sales dated before it keep counting the way they did"
                                    + " (ADR-043); absent while the rule was never chosen")
            LocalDate creditRecognitionEffectiveFrom,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Read only: the amount from which a customer return needs a second administrator (action"
                                    + " retail_sale_return, ADR-091), present only while returns ask for approval (0: every return);"
                                    + " while it is absent a return needs no second administrator")
            Long returnsApprovalThresholdMinor,

            @Schema(
                    description =
                            "Stock health (issue #414): an item that sold in the last 90 days is a slow mover when its stock"
                                    + " lasts more than this many months at that pace; 1 to 24, default 4")
            int slowMoverMonths,

            @Schema(
                    description =
                            "Stock health (issue #414): an item is also a slow mover when fewer than this many units sold"
                                    + " in the branch in the last 90 days; 0 (the default) switches this rule off")
            int slowMoverMinSold,

            @Schema(
                    description =
                            "Issue #807 (ADR-119): My stock shows everyone who may read stock at a shop how many of each item"
                                    + " every active shop holds (quantities only); true, the default, unless the owner switched it off")
            boolean otherShopsStock,

            @Schema(
                    description =
                            "FR-RET-120 (issue #1125, ADR-165): an item with no level of its own counts as low at this many or"
                                    + " fewer, on the stock lists, Home, the dashboard and the sale screen; 0 to 100,000, default 10;"
                                    + " at 0 an item with no level of its own counts as low only when out of stock")
            int lowStockLevel,

            @Schema(
                    description =
                            "FR-RET-139 (issue #1289, ADR-203): an item counts as low on the My stock badge, Home, the"
                                    + " dashboard and the Low filter only when it also sold at that branch in this many days;"
                                    + " 0 to 365, default 30; 0 switches the selling rule off")
            int lowStockSellingDays,

            @Schema(
                    allowableValues = {"days", "levels"},
                    description =
                            "Issue #1861 (ADR-259): how All sales, Credit sales, Past purchases, Past usage and the Cash book"
                                    + " open, for everyone in the business (the money lists follow): days (the default), day by"
                                    + " day; levels, by shop, year, month and day. While it is levels, /me lists reports_by_levels")
            String reportsOpen) {}

    /** Omitted fields are unchanged; choosing a profile first writes its preset of the flags. */
    @Schema(name = "UpdateRetailCapabilitiesRequest")
    record UpdateRequest(
            @Schema(
                    allowableValues = {"shops", "stores_and_shops", "wholesale", "wholesale_and_shops"},
                    description =
                            "The kind of business: sets units, price_lists, customer_accounts, documents, purchasing and"
                                    + " transfer_receipt to its preset (branch_roles and returns are left as they are);"
                                    + " a flag sent in the same change wins")
            String profile,

            Boolean branchRoles,
            Boolean units,
            Boolean priceLists,
            Boolean customerAccounts,
            Boolean documents,
            Boolean purchasing,
            Boolean transferReceipt,
            Boolean returns,

            @Schema(allowableValues = {"on_sale", "on_payment"})
            String creditSaleRecognition,

            @Schema(description = "1 to 24") Integer slowMoverMonths,

            @Schema(description = "0 to 1,000,000; 0 is off")
            Integer slowMoverMinSold,

            @Schema(description = "Show every shop's quantity on My stock to everyone who may read stock (issue #807)")
            Boolean otherShopsStock,

            @Schema(
                    description =
                            "A whole number from 0 to 100,000; at 0 an item with no level of its own is low only when"
                                    + " out (FR-RET-120). A fraction or a quoted number is refused (422)")
            @JsonDeserialize(using = WholeNumber.class)
            Integer lowStockLevel,

            @Schema(
                    description =
                            "A whole number from 0 to 365, the days of the selling window of the low stock count; 0 is off"
                                    + " (FR-RET-139). A fraction or a quoted number is refused (422)")
            @JsonDeserialize(using = WholeNumber.class)
            Integer lowStockSellingDays,

            @Schema(
                    allowableValues = {"days", "levels"},
                    description =
                            "How All sales, Credit sales, Past purchases, Past usage and the Cash book open; the money lists"
                                    + " follow (issue #1861)")
            String reportsOpen) {}

    /**
     * Review of #1128: reads only a JSON whole number, so 2.5 or "4" is never coerced into an int before the settings group
     * judges it; anything else fails the read, which {@link #unreadable} answers as the group's own 422.
     */
    static final class WholeNumber extends ValueDeserializer<Integer> {
        @Override
        public Integer deserialize(JsonParser p, DeserializationContext ctxt) {
            if (p.currentToken() == JsonToken.VALUE_NUMBER_INT && p.getNumberType() == JsonParser.NumberType.INT) {
                return p.getIntValue();
            }
            return (Integer) ctxt.handleUnexpectedToken(Integer.class, p);
        }
    }

    /**
     * Review of #1128: a low_stock_level that is not a JSON whole number is the same 422 validation_failed on
     * {@code low_stock_level} that the settings group gives a number out of range; any other unreadable body is the kernel's
     * 400 malformed_request, unchanged.
     */
    // JUSTIFICATION-A3: the review of #1128 asks that a fraction or a quoted level be refused as the range is.
    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<ProblemDetail> unreadable(HttpMessageNotReadableException e) {
        if (e.getCause() instanceof JacksonException j
                && !j.getPath().isEmpty()
                && RetailCatalogue.LOW_STOCK_LEVEL.equals(j.getPath().get(0).getPropertyName())) {
            ApiException api = ApiException.validation(List.of(new FieldProblem(
                    RetailCatalogue.LOW_STOCK_LEVEL, "invalid", "Use a whole number from 0 to 100000.")));
            return ResponseEntity.status(api.status()).body(Problems.of(api));
        }
        if (e.getCause() instanceof JacksonException j
                && !j.getPath().isEmpty()
                && RetailCatalogue.LOW_STOCK_SELLING_DAYS.equals(
                        j.getPath().get(0).getPropertyName())) {
            ApiException api = ApiException.validation(List.of(new FieldProblem(
                    RetailCatalogue.LOW_STOCK_SELLING_DAYS, "invalid", "Use a whole number from 0 to 365.")));
            return ResponseEntity.status(api.status()).body(Problems.of(api));
        }
        return ResponseEntity.badRequest()
                .body(Problems.of(HttpStatus.BAD_REQUEST, "malformed_request", "Bad Request", "Bad Request."));
    }

    @GetMapping
    @RequiresPermission("core.settings.manage")
    @Operation(summary = "The tenant's retail capabilities, absent keys off", operationId = "getRetailCapabilities")
    ResponseEntity<CapabilitiesResponse> get() {
        return ResponseEntity.ok().eTag(String.valueOf(capabilities.version())).body(response(capabilities.group()));
    }

    @PutMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("core.settings.manage")
    @Operation(
            summary = "Switch retail capabilities or choose the kind of business; audited with old and new values",
            operationId = "updateRetailCapabilities")
    ResponseEntity<CapabilitiesResponse> update(
            @RequestHeader(name = "If-Match", required = false) String ifMatch, @Valid @RequestBody UpdateRequest r) {
        int expected = Versions.fromIfMatch(ifMatch);
        Map<String, Object> proposed = new LinkedHashMap<>();
        put(proposed, "profile", r.profile());
        put(proposed, "branch_roles", r.branchRoles());
        put(proposed, "units", r.units());
        put(proposed, "price_lists", r.priceLists());
        put(proposed, "customer_accounts", r.customerAccounts());
        put(proposed, "documents", r.documents());
        put(proposed, "purchasing", r.purchasing());
        put(proposed, "transfer_receipt", r.transferReceipt());
        put(proposed, "returns", r.returns());
        put(proposed, RetailCapabilities.CREDIT_RECOGNITION, r.creditSaleRecognition());
        put(proposed, "slow_mover_months", r.slowMoverMonths());
        put(proposed, "slow_mover_min_sold", r.slowMoverMinSold());
        put(proposed, RetailCapabilities.OTHER_SHOPS_STOCK, r.otherShopsStock());
        put(proposed, RetailCatalogue.LOW_STOCK_LEVEL, r.lowStockLevel());
        put(proposed, RetailCatalogue.LOW_STOCK_SELLING_DAYS, r.lowStockSellingDays());
        put(proposed, RetailCapabilities.REPORTS_OPEN, r.reportsOpen());
        // Switching transfer_receipt off while stock is on its way is refused inside the change
        // (TransferService.check).
        CapabilitiesResponse saved = response(capabilities.change(proposed, expected));
        return ResponseEntity.ok().eTag(String.valueOf(capabilities.version())).body(saved);
    }

    private static void put(Map<String, Object> m, String key, Object value) {
        if (value != null) {
            m.put(key, value);
        }
    }

    private CapabilitiesResponse response(Map<String, Object> g) {
        Approvals.Rule returns = approvals.rule("retail_sale_return");
        return new CapabilitiesResponse(
                (String) g.get("profile"),
                flag(g, "branch_roles"),
                flag(g, "units"),
                flag(g, "price_lists"),
                flag(g, "customer_accounts"),
                flag(g, "documents"),
                flag(g, "purchasing"),
                flag(g, "transfer_receipt"),
                flag(g, "returns"),
                g.get(RetailCapabilities.CREDIT_RECOGNITION) instanceof String c ? c : RetailCapabilities.ON_SALE,
                g.get("credit_recognition_effective_from") instanceof String d ? LocalDate.parse(d) : null,
                returns.on() ? returns.thresholdMinor() : null,
                g.get("slow_mover_months") instanceof Number m ? m.intValue() : 4,
                g.get("slow_mover_min_sold") instanceof Number n ? n.intValue() : 0,
                !Boolean.FALSE.equals(g.get(RetailCapabilities.OTHER_SHOPS_STOCK)),
                RetailCatalogue.lowStockLevel(g),
                RetailCatalogue.lowStockSellingDays(g),
                "levels".equals(g.get(RetailCapabilities.REPORTS_OPEN)) ? "levels" : "days");
    }

    private static boolean flag(Map<String, Object> g, String key) {
        return Boolean.TRUE.equals(g.get(key));
    }
}
