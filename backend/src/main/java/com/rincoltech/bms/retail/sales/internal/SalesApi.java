package com.rincoltech.bms.retail.sales.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.stock.EntryLocations;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Request and response bodies of the retail sales and customer routes (chapter 7 section
 * 7.11.20). Cost snapshot and profit fields are absent without {@code retail.profit.read}.
 */
final class SalesApi {

    static final String COST_ONLY = "Present only with retail.profit.read";
    static final String SALE_METHODS = "cash|mobile_money|bank|credit";

    private SalesApi() {}

    @Schema(name = "RetailSaleLineRequest")
    record SaleLineRequest(
            @NotNull UUID productId,

            @NotNull @Positive @Digits(integer = 11, fraction = 3) @Schema(type = "string", example = "2.500")
            BigDecimal qty,

            @PositiveOrZero
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(
                    description = "Per unit_id when one is given, otherwise per base unit. Defaults to the product's"
                            + " sell price (times the pack factor, rounded half up once, for a pack)")
            Long unitPriceMinor,

            @Schema(
                    description = "A pack unit of the product (units capability): qty and unit_price_minor are then"
                            + " in that unit and stock moves in base units. Absent or the base unit: as before")
            UUID unitId,

            @Size(max = 300)
            @Schema(
                    description =
                            "Why the unit price differs from the price the price list resolved; required for such a"
                                    + " price (retail.price.override) while the price_lists capability is on, ignored otherwise")
            String priceOverrideReason) {}

    @Schema(name = "RetailSaleRequest")
    record SaleRequest(
            @Schema(description = "Defaults to the caller's one branch")
            UUID branchId,

            @Schema(
                    description = "Defaults to today; not in the future. On an earlier day a caller without"
                            + " retail.price.edit is held to the lowest prices of today as well as those of that day (issue"
                            + " #1789)")
            LocalDate saleDate,

            @NotNull @Pattern(regexp = SALE_METHODS) String paymentMethod,
            UUID customerId,
            @Size(max = 200) String buyerName,
            @Size(max = 100) String buyerContact,

            @Schema(description = "Proposed payment date of a credit sale")
            LocalDate dueDate,

            @Schema(
                    description = "Price the sale from this list instead of the customer's own or the customer group's;"
                            + " needs retail.pricelist.use unless it is one of those (price_lists capability)")
            UUID priceListId,

            @Size(max = 300)
            @Schema(
                    description = "Why a credit sale above the buyer's credit limit goes ahead; needed (at least five"
                            + " characters) from a user who holds retail.credit.override, ignored when the sale is"
                            + " within the limit or the customer_accounts capability is off")
            String creditOverrideReason,

            @NotEmpty @Size(max = 200) List<@Valid @NotNull SaleLineRequest> lines,

            @Schema(
                    description = "ADR-067: the id the device made for this sale, unique per business. A second request"
                            + " with it, by the same person, answers the sale already recorded (Idempotent-Replayed),"
                            + " after the Idempotency-Key has expired too; by another person it is 422"
                            + " client_sale_id_reused; with a different request (apart from occurred_at, recorded_offline"
                            + " and prices_as_of) 422 client_sale_conflict; the id of a refused offline sale a manager"
                            + " discarded 422 offline_sale_discarded")
            UUID clientSaleId,

            @Schema(
                    description = "ADR-067: when the sale happened on the device; the sale is dated that day in the"
                            + " business's time zone. Up to five minutes ahead is recorded as now; further ahead is 422"
                            + " occurred_at_in_future, or for a sale recorded offline now with a clock_ahead clash")
            Instant occurredAt,

            @Schema(
                    description = "ADR-067: the sale was taken with no network and its money is already in hand. Needs"
                            + " client_sale_id and occurred_at; never a credit sale. A short stock, an item or a pack"
                            + " switched off, a saved price that changed, a typed price the online rules would not take"
                            + " (price_typed), a price not above cost or a phone clock ahead or behind then records the"
                            + " sale with a clash instead of refusing it")
            Boolean recordedOffline,

            @Schema(
                    description = "ADR-067: the server's time when the device last refreshed its prices. A device price"
                            + " equal to the catalogue or pack price in force then stands; an occurred_at before it means"
                            + " the phone clock was behind (clock_behind)")
            Instant pricesAsOf,

            @Valid
            @Schema(
                    description =
                            "ADR-122: where the phone was when the sale was made, also offline; optional, a sale is"
                                    + " never refused without it. Not part of the client sale id's fingerprint")
            EntryLocations.Fix location,

            @Schema(
                    description =
                            "ADR-148: true confirms a credit sale above the buyer's limit with no reason typed, after 422"
                                    + " credit_limit_confirm, while the Owner does not ask for reasons; it still needs"
                                    + " retail.credit.override, and is ignored while reasons are asked for")
            Boolean creditOverConfirmed) {

        /**
         * A sale request of the server's own (a quotation or an order becoming a sale, a sale edited): no device fields.
         * It counts as confirmed over a credit limit (ADR-148): the person took that step on its own screen, which has
         * no "Sell anyway" of its own; a reason is still needed while the Owner asks for reasons.
         */
        SaleRequest(
                UUID branchId,
                LocalDate saleDate,
                String paymentMethod,
                UUID customerId,
                String buyerName,
                String buyerContact,
                LocalDate dueDate,
                UUID priceListId,
                String creditOverrideReason,
                List<SaleLineRequest> lines) {
            this(
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    priceListId,
                    creditOverrideReason,
                    lines,
                    null,
                    null,
                    null,
                    null,
                    null,
                    Boolean.TRUE);
        }

        boolean offline() {
            return Boolean.TRUE.equals(recordedOffline);
        }
    }

    @Schema(
            name = "RetailSaleLinePrice",
            description =
                    "How the price of a line was chosen; absent on a line made without the price_lists capability")
    record LinePrice(
            @Schema(
                    description =
                            "retail (the product's sell price), list (a price list item), override (the seller's"
                                    + " price instead of the resolved one) or order_agreed (the price agreed on a customer"
                                    + " order that the list of the delivery day prices otherwise or has no price for, issues #385 and #1656;"
                                    + " price_list_id is then the list it was agreed at, or absent for the normal price, issue #1820)")
            String source,

            @JsonInclude(JsonInclude.Include.NON_NULL) UUID priceListId,
            @JsonInclude(JsonInclude.Include.NON_NULL) String priceList,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "The quantity break of the list item that applied, in the sale unit; 0.000 for a pack"
                            + " whose price was worked out from the item's own unit (issue #1621)")
            String breakMinQty,

            @Schema(
                    description =
                            "What the system resolved, per sale unit (per base unit when no pack), before any override. For a"
                                    + " price changed on a customer order: what was resolved when it was changed (issue"
                                    + " #1660)")
            long resolvedUnitPriceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) String overrideReason) {}

    @Schema(name = "RetailSaleLine")
    record SaleLine(
            UUID id,
            int lineNo,
            UUID productId,
            String code,
            String description,
            @Schema(description = "In base units, always") String qty,

            @Schema(description = "Per base unit; for a pack line the derived, rounded display value")
            long unitPriceMinor,

            long lineTotalMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Long unitCostMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Long lineCostMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The unit the line was entered in; absent means the base unit")
            UUID saleUnitId,

            @JsonInclude(JsonInclude.Include.NON_NULL) String saleUnit,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = "Quantity in sale_unit")
            String saleQty,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Price per sale_unit; line_total_minor = sale_qty x this, rounded half up once")
            Long saleUnitPriceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Base units in one sale_unit when the line was made")
            String unitFactor,

            @JsonInclude(JsonInclude.Include.NON_NULL) LinePrice price,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #1277: the branch's stock of the item just after this line's movement, in base units (the"
                                    + " movement's balance after, as on the item page). Only on the read of one sale, and only"
                                    + " with retail.stock.read in the sale's branch")
            String leftAfterQty) {

        // JUSTIFICATION-A3: the positional copy every with-method of these records makes; the stock is read after the
        // line.
        /** Issue #1277: the same line with the stock left after it. */
        SaleLine withLeftAfter(String left) {
            return new SaleLine(
                    id,
                    lineNo,
                    productId,
                    code,
                    description,
                    qty,
                    unitPriceMinor,
                    lineTotalMinor,
                    unitCostMinor,
                    lineCostMinor,
                    saleUnitId,
                    saleUnit,
                    saleQty,
                    saleUnitPriceMinor,
                    unitFactor,
                    price,
                    left);
        }
    }

    /** @param mayCancel whether the caller asked for it, so may cancel it */
    @Schema(name = "RetailSaleWaiting")
    record SaleWaiting(
            UUID approvalId,

            @Schema(description = "retail_sale_void, retail_sale_return or retail_sale_write_off")
            String actionType,

            boolean mayCancel) {}

    @Schema(name = "RetailSale")
    record Sale(
            UUID id,
            String saleNo,
            UUID branchId,
            LocalDate saleDate,
            String paymentMethod,
            UUID customerId,
            String buyerName,
            String buyerContact,
            LocalDate dueDate,
            String status,
            String currency,
            long totalMinor,
            long paidMinor,
            long balanceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Long costTotalMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Long profitMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The price list the sale was priced from, when one applied")
            UUID priceListId,

            @JsonInclude(JsonInclude.Include.NON_NULL) String priceList,
            List<SaleLine> lines,
            boolean historical,
            Instant createdAt,
            UUID createdBy,
            Instant voidedAt,
            UUID voidedBy,
            String voidReason,
            int version,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Present when the unpaid part of this credit sale was written off (ADR-043)")
            WriteOffInfo writeOff,

            @Schema(
                    description =
                            "True for a credit sale counted when the buyer pays (ADR-043): the later of its date and the day it was"
                                    + " entered is on or after the first day of the rule on_payment, so a backdated sale entered after the"
                                    + " start counts too; its payments are dated the day they are entered")
            boolean countedWhenPaid,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #385: the delivery fee of the customer order this credit sale came from, left on the"
                                    + " buyer's account and not yet paid: owed besides balance_minor, and written off with the sale")
            Long deliveryFeeOwedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "ADR-067: present when the sale carried a client sale id")
            Device device,

            @Schema(description = "Issue #819, ADR-124: a photo of the paper receipt is on the sale")
            boolean hasReceiptPhoto,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Issue #1010: present when the sale is an edit of another or was replaced by an edit")
            Edit edit,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #1509: the name of who made the sale, or of an imported sale's old seller; present only where"
                                    + " created_by is")
            String sellerName,

            @JsonInclude(JsonInclude.Include.NON_EMPTY)
            @Schema(
                    description =
                            "Issue #1850: what was asked for on this sale and waits for approval now (its deletion, a return, writing it"
                                    + " off); on the read of one sale only, absent when nothing waits")
            List<SaleWaiting> waiting) {

        /** Issue #1509: the same sale, with the name of who made it. */
        Sale withSellerName(String name) {
            return new Sale(
                    id,
                    saleNo,
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    status,
                    currency,
                    totalMinor,
                    paidMinor,
                    balanceMinor,
                    costTotalMinor,
                    profitMinor,
                    priceListId,
                    priceList,
                    lines,
                    historical,
                    createdAt,
                    createdBy,
                    voidedAt,
                    voidedBy,
                    voidReason,
                    version,
                    writeOff,
                    countedWhenPaid,
                    deliveryFeeOwedMinor,
                    device,
                    hasReceiptPhoto,
                    edit,
                    name,
                    waiting);
        }

        // JUSTIFICATION-A3: the lead's decision on #846 reads the photo through a port; the sale is marked after.
        /** Issue #819: the same sale, marked as having a receipt photo or not. */
        Sale withReceiptPhoto(boolean has) {
            return new Sale(
                    id,
                    saleNo,
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    status,
                    currency,
                    totalMinor,
                    paidMinor,
                    balanceMinor,
                    costTotalMinor,
                    profitMinor,
                    priceListId,
                    priceList,
                    lines,
                    historical,
                    createdAt,
                    createdBy,
                    voidedAt,
                    voidedBy,
                    voidReason,
                    version,
                    writeOff,
                    countedWhenPaid,
                    deliveryFeeOwedMinor,
                    device,
                    has,
                    edit,
                    sellerName,
                    waiting);
        }

        Sale withDevice(Device d) {
            return new Sale(
                    id,
                    saleNo,
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    status,
                    currency,
                    totalMinor,
                    paidMinor,
                    balanceMinor,
                    costTotalMinor,
                    profitMinor,
                    priceListId,
                    priceList,
                    lines,
                    historical,
                    createdAt,
                    createdBy,
                    voidedAt,
                    voidedBy,
                    voidReason,
                    version,
                    writeOff,
                    countedWhenPaid,
                    deliveryFeeOwedMinor,
                    d,
                    hasReceiptPhoto,
                    edit,
                    sellerName,
                    waiting);
        }

        // JUSTIFICATION-A3: the same positional copy the two methods above make; the edit link is set after the read.
        /** Issue #1010: the same sale, linked to the sale it replaced or was replaced by. */
        Sale withEdit(Edit e) {
            return new Sale(
                    id,
                    saleNo,
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    status,
                    currency,
                    totalMinor,
                    paidMinor,
                    balanceMinor,
                    costTotalMinor,
                    profitMinor,
                    priceListId,
                    priceList,
                    lines,
                    historical,
                    createdAt,
                    createdBy,
                    voidedAt,
                    voidedBy,
                    voidReason,
                    version,
                    writeOff,
                    countedWhenPaid,
                    deliveryFeeOwedMinor,
                    device,
                    hasReceiptPhoto,
                    e,
                    sellerName,
                    waiting);
        }

        // JUSTIFICATION-A3: the same positional copy the methods above make; issue #1277 marks the lines after the
        // read.
        /** Issue #1277: the same sale with other lines. */
        Sale withLines(List<SaleLine> l) {
            return new Sale(
                    id,
                    saleNo,
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    status,
                    currency,
                    totalMinor,
                    paidMinor,
                    balanceMinor,
                    costTotalMinor,
                    profitMinor,
                    priceListId,
                    priceList,
                    l,
                    historical,
                    createdAt,
                    createdBy,
                    voidedAt,
                    voidedBy,
                    voidReason,
                    version,
                    writeOff,
                    countedWhenPaid,
                    deliveryFeeOwedMinor,
                    device,
                    hasReceiptPhoto,
                    edit,
                    sellerName,
                    waiting);
        }

        // JUSTIFICATION-A3: the same positional copy the methods above make; what waits is read after the sale.
        /** Issue #1850: the same sale, with what waits for approval on it. */
        Sale withWaiting(List<SaleWaiting> asked) {
            return new Sale(
                    id,
                    saleNo,
                    branchId,
                    saleDate,
                    paymentMethod,
                    customerId,
                    buyerName,
                    buyerContact,
                    dueDate,
                    status,
                    currency,
                    totalMinor,
                    paidMinor,
                    balanceMinor,
                    costTotalMinor,
                    profitMinor,
                    priceListId,
                    priceList,
                    lines,
                    historical,
                    createdAt,
                    createdBy,
                    voidedAt,
                    voidedBy,
                    voidReason,
                    version,
                    writeOff,
                    countedWhenPaid,
                    deliveryFeeOwedMinor,
                    device,
                    hasReceiptPhoto,
                    edit,
                    sellerName,
                    asked);
        }
    }

    @Schema(
            name = "RetailSaleEdit",
            description =
                    "Issue #1010: how an edited sale links to its original. A replacement names the sale it replaces;"
                            + " the original, kept and voided, names its replacement")
    record Edit(
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID replacesSaleId,
            @JsonInclude(JsonInclude.Include.NON_NULL) String replacesSaleNo,
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID replacedBySaleId,
            @JsonInclude(JsonInclude.Include.NON_NULL) String replacedBySaleNo,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "On a replacement: the day its money counts on in the cash book, the day it was made")
            LocalDate moneyDay) {}

    // JUSTIFICATION-A3: the request of the new Edit route (issue #1010); no existing body names a line by number.
    @Schema(name = "RetailSaleEditLine", description = "One line of the sale as it should have been; the others stay")
    record EditLine(
            @NotNull @Positive Integer lineNo,

            @Positive
            @Digits(integer = 11, fraction = 3)
            @Schema(
                    type = "string",
                    example = "2.500",
                    description = "The right quantity in the unit the line was sold in; absent leaves it")
            BigDecimal qty,

            @PositiveOrZero
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(description = "The right price per unit the line was sold in; absent leaves it")
            Long unitPriceMinor) {}

    @Schema(
            name = "RetailSaleEditRequest",
            description =
                    "Issue #1010: the changes to make to a sale, which is replaced by a corrected one dated like it")
    record EditRequest(
            @Size(max = 300)
            @Schema(
                    description =
                            "At least 5 characters while the Owner asks for reasons; optional when require_change_reasons is off, and then 'Edited' is kept (ADR-148)")
            String reason,

            @NotEmpty @Size(max = 200) List<@Valid @NotNull EditLine> lines,

            @Pattern(regexp = "cash|mobile_money|bank")
            @Schema(description = "The right way of paying, for a sale paid now; absent leaves it")
            String paymentMethod) {}

    @Schema(name = "RetailSaleDevice", description = "How a sale came from a device (ADR-067)")
    record Device(
            UUID clientSaleId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "When the sale happened on the device, as recorded")
            Instant occurredAt,

            boolean recordedOffline,
            List<Clash> clashes) {}

    @Schema(name = "RetailSaleClash", description = "Something that changed while a sale was offline (ADR-067)")
    record Clash(
            UUID id,
            UUID saleId,

            @JsonInclude(JsonInclude.Include.NON_NULL) String saleNo,
            UUID branchId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The sale line; absent for clock_ahead and clock_behind")
            Integer lineNo,

            @JsonInclude(JsonInclude.Include.NON_NULL) UUID productId,

            @Schema(
                    description = "stock_short, item_inactive, pack_inactive, price_changed, price_typed, below_cost,"
                            + " clock_ahead or clock_behind")
            String kind,

            @Schema(description = "What happened, in plain words; never a cost")
            String words,

            Instant createdAt,
            @JsonInclude(JsonInclude.Include.NON_NULL) Instant resolvedAt,
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID resolvedBy,
            @JsonInclude(JsonInclude.Include.NON_NULL) String resolutionNote) {}

    @Schema(name = "RetailSaleClashPage")
    record ClashPage(List<Clash> items) {}

    @Schema(name = "RetailSaleClashResolve")
    record ClashResolveRequest(
            @NotBlank @Size(min = 5, max = 300) String note) {}

    @Schema(name = "RetailOfflineFailureRequest", description = "A sale made offline that the server refused (ADR-067)")
    record FailureRequest(
            @NotNull UUID clientSaleId,
            @NotNull UUID branchId,
            @NotNull Instant occurredAt,
            @NotNull @Pattern(regexp = SALE_METHODS) String paymentMethod,

            @NotNull @PositiveOrZero @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            Long totalMinor,

            @NotNull
            @Schema(description = "The sale request exactly as the device holds it; at most 64 KB as JSON (413)")
            Map<String, Object> request,

            @NotBlank @Size(max = 60) String code,
            @NotBlank @Size(max = 500) String message) {}

    @Schema(name = "RetailOfflineFailure")
    record Failure(
            UUID id,
            UUID clientSaleId,
            UUID branchId,
            UUID madeBy,
            @JsonInclude(JsonInclude.Include.NON_NULL) String madeByName,
            Instant occurredAt,
            String paymentMethod,
            long totalMinor,
            Map<String, Object> request,
            String code,
            String message,

            @Schema(description = "open, retry, discarded or recorded")
            String status,

            @JsonInclude(JsonInclude.Include.NON_NULL) UUID decidedBy,
            @JsonInclude(JsonInclude.Include.NON_NULL) Instant decidedAt,
            @JsonInclude(JsonInclude.Include.NON_NULL) String discardReason,
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID saleId,
            Instant createdAt) {}

    @Schema(name = "RetailOfflineFailurePage")
    record FailurePage(List<Failure> items) {}

    @Schema(
            name = "RetailOfflineWaitingSale",
            description = "ADR-067: a sale queued on a phone by a person who is not signed in there now, in short")
    record WaitingSale(
            @NotNull UUID clientSaleId,
            @NotNull UUID branchId,

            @NotNull @Schema(description = "The person who made the sale (the seller)")
            UUID madeBy,

            @NotNull Instant occurredAt,

            @NotNull @PositiveOrZero @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            Long totalMinor) {}

    @Schema(name = "RetailOfflineWaitingRequest")
    record WaitingRequest(@NotNull @Size(max = 200) List<@Valid @NotNull WaitingSale> items) {}

    @Schema(name = "RetailOfflineWaitingAccepted")
    record WaitingAccepted(
            @Schema(description = "How many were kept; a sale already recorded or reported as refused is skipped")
            int accepted) {}

    @Schema(name = "RetailOfflineWaiting", description = "A sale waiting on a phone (ADR-067)")
    record Waiting(
            UUID clientSaleId,
            UUID branchId,
            UUID madeBy,
            @JsonInclude(JsonInclude.Include.NON_NULL) String madeByName,
            Instant occurredAt,
            long totalMinor,
            UUID reportedBy,
            @JsonInclude(JsonInclude.Include.NON_NULL) String reportedByName,
            Instant reportedAt) {}

    @Schema(name = "RetailOfflineWaitingPage")
    record WaitingPage(List<Waiting> items) {}

    @Schema(name = "RetailOfflineFailureDiscard")
    record DiscardRequest(
            @NotBlank @Size(min = 5, max = 300) String reason,

            @Size(min = 5, max = 300)
            @Schema(
                    description =
                            "A second written reason, needed when an administrator (or the Owner) discards a sale they"
                                    + " made themselves (ADR-067 decision 11 d); audited as self_discard")
            String selfDiscardReason) {}

    @Schema(name = "RetailSaleWriteOffInfo", description = "A credit sale whose unpaid part was written off as a loss")
    record WriteOffInfo(
            LocalDate writtenOffOn,

            @Schema(description = "Everything the write-off cleared, a delivery fee on the account included")
            long unpaidMinor,

            String reason,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Issue #385: the part of unpaid_minor that was a delivery fee left on the account")
            Long deliveryFeeMinor) {}

    @Schema(name = "RetailSalePage")
    record SalePage(List<Sale> items, String nextCursor) {}

    @Schema(name = "RetailVoidRequest")
    record VoidRequest(
            @Size(max = 300)
            @Schema(
                    description =
                            "Needed while the Owner asks for reasons; optional when require_change_reasons is off, and then 'Voided' is kept (ADR-148)")
            String reason) {}

    @Schema(name = "RetailCustomerRequest")
    record CustomerRequest(
            @NotBlank @Size(max = 200) String name,
            @Size(max = 100) String contact,

            @Schema(description = NewRecordRefs.CLIENT_REF_DOC)
            UUID clientRef) {}

    @Schema(name = "RetailCustomerUpdate", description = "Omitted fields are unchanged; an empty contact clears it")
    record UpdateCustomerRequest(
            @Size(min = 1, max = 200) String name,
            @Size(max = 100) String contact) {}

    @Schema(name = "RetailCustomer")
    record Customer(
            UUID id,
            String name,
            String contact,
            Instant createdAt,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "In the list only: owed on credit sales in the caller's branch scope")
            Long balanceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The customer group; present only while the price_lists capability is on")
            UUID customerGroupId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "The customer's own price list; present only while the price_lists capability is on")
            UUID priceListId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "The credit limit, when the buyer has one; present only while the customer_accounts capability is on")
            Long creditLimitMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "The payment terms in days, when the buyer has them; present only while the customer_accounts capability is on")
            Integer termsDays,

            @Schema(description = "Send as If-Match when updating")
            int version) {}

    @Schema(name = "RetailCustomerList")
    record CustomerList(List<Customer> items, String nextCursor) {}

    @Schema(name = "RetailOpenSale")
    record OpenSale(
            UUID saleId,
            String saleNo,
            UUID branchId,
            LocalDate saleDate,
            LocalDate dueDate,
            long totalMinor,
            long paidMinor,
            long balanceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "True for an imported credit sale (never posted to the ledger, skipped by payment on account);"
                                    + " present only while the customer_accounts capability is on, and only when true")
            Boolean historical,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "True for a credit sale counted when the buyer pays (ADR-043): a payment that pays it is dated today;"
                                    + " present only while the customer_accounts capability is on, and only when true")
            Boolean countedWhenPaid) {}

    @Schema(name = "RetailCustomerBalance", description = "Credit sales in the caller's branch scope")
    record CustomerBalance(
            UUID customerId,

            @Schema(description = "Issue #1844: a sale to a customer on the list does not carry their name")
            String customerName,

            String currency,

            @Schema(description = "Owed on the open credit sales: what a payment on account can settle")
            long balanceMinor,

            List<OpenSale> openSales,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #385: delivery fees of customer orders left on the account and not yet paid, owed"
                                    + " besides balance_minor and paid on each order (POST /retail/orders/{order_id}/fee-payment)")
            Long deliveryFeesOwedMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) List<FeeOwed> deliveryFees) {}

    @Schema(
            name = "RetailDeliveryFeeOwed",
            description = "A delivery fee left on the buyer's account, paid on its order")
    record FeeOwed(
            UUID orderId,
            String orderNo,
            UUID saleId,
            String saleNo,
            UUID branchId,
            LocalDate deliveredOn,
            long feeMinor) {}

    @Schema(name = "RetailPaymentRequest")
    record PaymentRequest(
            @NotNull @Positive @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            Long amountMinor,

            @NotNull @Pattern(regexp = "cash|mobile_money|bank")
            String method,

            @Schema(description = "Defaults to today; not before the sale, not in the future")
            LocalDate paidOn,

            // Left out of the key's hash when absent, so a key stored before ADR-152 still replays (review of #1057).
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Valid
            @Schema(
                    description =
                            "Issue #1055 (ADR-152): a payment kept on the phone offline; paid_on as chosen is kept, absent"
                                    + " it is the day the payment was made, and the 'when the buyer pays' rule counts"
                                    + " from that day")
            OfflineEntry offline) {

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        PaymentRequest forKey() {
            return new PaymentRequest(amountMinor, method, paidOn, null);
        }
    }

    @Schema(name = "RetailPayment")
    record Payment(
            UUID id,
            UUID saleId,
            long amountMinor,
            String currency,
            String method,
            LocalDate paidOn,
            UUID journalEntryId,
            Instant createdAt,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Who took it: shown to the owner (retail.profit.read at the branch) and to the person (ADR-055)")
            UUID createdBy) {}

    @Schema(name = "RetailPaymentResult")
    record PaymentResult(Payment payment, long salePaidMinor, long saleBalanceMinor) {}

    @Schema(name = "RetailPaymentList")
    record PaymentList(List<Payment> items) {}

    @Schema(
            name = "RetailCustomerPricing",
            description =
                    "Replaces the customer's group and own price list; an absent field clears it (price_lists capability)")
    record CustomerPricingRequest(UUID customerGroupId, UUID priceListId) {}

    @Schema(name = "RetailPriceResolveLineRequest")
    record ResolveLineRequest(
            @NotNull UUID productId,

            @Schema(description = "A pack unit of the product; absent or the base unit means the base unit")
            UUID unitId,

            @NotNull @Positive @Digits(integer = 11, fraction = 3) @Schema(type = "string", example = "2.500")
            BigDecimal qty) {}

    @Schema(name = "RetailPriceResolveRequest")
    record ResolveRequest(
            @Schema(description = "Defaults to the caller's one branch")
            UUID branchId,

            UUID customerId,

            @Schema(
                    description =
                            "As on a sale: needs retail.pricelist.use unless it is the customer's own or group's list")
            UUID priceListId,

            @Schema(description = "Defaults to today; not in the future")
            LocalDate saleDate,

            @NotEmpty @Size(max = 200) List<@Valid @NotNull ResolveLineRequest> lines) {}

    @Schema(name = "RetailPriceResolveLine")
    record ResolvedLine(
            UUID productId,
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID unitId,
            String qty,

            @Schema(description = "Per unit_id, or per base unit when none")
            long unitPriceMinor,

            long lineTotalMinor,
            @Schema(description = "retail or list") String priceSource,
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID priceListId,
            @JsonInclude(JsonInclude.Include.NON_NULL) String breakMinQty,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "For a pack with no price of its own in the list (issue #1621): the list's price of the"
                                    + " item's own unit, which unit_price_minor was worked out from; with price_source retail"
                                    + " the pack's own retail price is the lower one and is used; absent on any other line")
            Long piecePriceMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "With piece_price_minor: how many of the item's own unit the pack holds")
            String pieces,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "no_price_in_list when a strict list has no price for the line; the sale would be refused")
            String problem) {}

    @Schema(name = "RetailPriceResolution", description = "Price and source per line; never the cost")
    record Resolution(
            @JsonInclude(JsonInclude.Include.NON_NULL) UUID priceListId,
            @JsonInclude(JsonInclude.Include.NON_NULL) String priceList,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Why this list: request, customer or customer_group")
            String origin,

            List<ResolvedLine> lines) {}

    @Schema(
            name = "RetailPriceFloorCheckRequest",
            description = "Issue #1022: the live check the Sell screen calls while a price is typed, debounced")
    record PriceFloorCheckRequest(
            @Schema(description = "Defaults to the caller's one branch")
            UUID branchId,

            @NotNull UUID productId,

            @Schema(description = "A pack of the product; absent means the base unit")
            UUID unitId,

            @NotNull @Positive @Digits(integer = 11, fraction = 3) @Schema(type = "string", example = "2.5")
            BigDecimal qty,

            @NotNull @PositiveOrZero long priceMinor,

            @Schema(
                    description =
                            "Issue #1064: the price list this line is priced from, whose own band set then applies, or,"
                                    + " when it has none, the price in it (issue #1787); absent means the item's"
                                    + " category's set, else the general bands. Passed over, as the sale passes it over, unless the caller holds"
                                    + " retail.pricelist.use or it is the customer's own or group's list (issue #1073)")
            UUID priceListId,

            @Schema(
                    description = "Issue #1073: the buyer, whose own or group's list a caller may check without"
                            + " retail.pricelist.use, as on a sale")
            UUID customerId,

            @Schema(
                    description = "Issue #1073: the day the line is priced at, as the sale is; Edit this sale sends"
                            + " the sale's date. A new sale on an earlier day is held to today's prices as well (issue"
                            + " #1789), which this check does not say. Defaults to today; never in the future")
            LocalDate saleDate,

            @Schema(
                    description =
                            "Issue #1787: true for a line of a sale being corrected whose quantity changed and whose price"
                                    + " stays; a price the owner had for that quantity on the sale's day is then enough")
            Boolean keptPrice,

            @Schema(
                    description =
                            "Issue #1790: with kept_price, the sale being corrected; the price is then enough when"
                                    + " the buying price saved on the line or today's allows it. Passed over, so that today's counts, unless the"
                                    + " caller may correct that sale and the line has this product, unit and price")
            UUID saleId,

            @Schema(description = "Issue #1790: with sale_id, the number of the line being corrected")
            Integer lineNo) {}

    @Schema(
            name = "RetailPriceFloorCheckResult",
            description =
                    "Yes or no, and which rule applied; never the cost or the minimum profit (ADR-020 decision 5 as"
                            + " amended, issue #1064)")
    record PriceFloorCheckResult(
            boolean ok,

            @Schema(
                    description =
                            "minimum_profit when a band applies (cost plus the band's minimum profit), above_cost when"
                                    + " none does (the price must be above cost). A line priced from a list with no band"
                                    + " set of its own (issue #1787): list_price for staff (the price in the list),"
                                    + " at_cost for a holder of retail.price.edit or when that price is below the cost."
                                    + " owner_price for staff on a line not priced from a list: the lowest price the"
                                    + " owner's lists have for the item, or its own selling price if less",
                    allowableValues = {"minimum_profit", "above_cost", "list_price", "at_cost", "owner_price"})
            String rule,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "The lowest price allowed per unit sold, sent only when ok is false: to anyone under"
                            + " list_price, under minimum_profit and at_cost to a caller with"
                            + " retail.profit.read at the branch, under owner_price to a caller who may use or manage"
                            + " price lists or when it is the item's own selling price")
            Long lowestPriceMinor) {}
}
