package com.rincoltech.bms.retail.stock.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.NewPack;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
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
import java.util.List;
import java.util.UUID;

/**
 * Request and response bodies of the retail stock routes (chapter 7 section 7.11.20). Quantities
 * are decimal strings with three places; cost fields are absent without {@code retail.profit.read}.
 */
final class StockApi {

    static final String COST_ONLY = "Present only with retail.profit.read";

    private StockApi() {}

    @Schema(name = "RetailStockRow")
    record StockRow(
            UUID productId,
            String code,
            String description,
            UUID categoryId,
            String category,
            String unit,
            String qty,

            @Schema(description = "Below zero: flagged until a purchase or stock-take corrects it (ADR-020 decision 4)")
            boolean negative,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = RetailCatalogue.PRICE_ONLY)
            Long sellMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = RetailCatalogue.COST_OR_PROFIT)
            Long costMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #385: of qty, what open customer orders keep aside (not free to sell); absent when"
                                    + " nothing is kept")
            String reservedQty,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = STANDARD_PACK)
            StandardPack standardPack,

            // JUSTIFICATION-A3: the one response field and its element type the issue asks for, no new mechanism.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #807 (ADR-119): the quantity in every active shop of the business, this shop first and"
                                    + " marked here, a shop with none at 0; quantities only, whatever the caller's branch scope."
                                    + " Absent while the owner has switched other shops' stock off or fewer than two shops would be listed")
            List<ShopQty> shops) {}

    @Schema(name = "RetailShopQty", description = "Issue #807: how many of an item one shop holds, nothing else of it")
    record ShopQty(
            UUID branchId,
            String name,
            String qty,

            @Schema(description = "Below zero in this shop") boolean negative,

            @Schema(description = "True for the shop the list was read for")
            boolean here) {}

    static final String STANDARD_PACK =
            "Issue #650: the pack the stock is shown in (packs and pieces); absent while the units"
                    + " capability is off or the item has no active pack holding more than one";

    @Schema(name = "RetailStandardPack", description = "An item's standard pack: its unit and the base units one holds")
    record StandardPack(
            String unit,

            @Schema(description = "Base units in one pack, three places, for example 24.000")
            String factor,

            @Schema(
                    description = "Issue #699 (ADR-107): every active pack of the item holding a whole number of more"
                            + " than one base unit, biggest first, so stock is shown and counted at every level")
            List<PackLevel> levels) {}

    @Schema(
            name = "RetailPackLevel",
            description = "Issue #699: one level of an item's packages and the base units in one")
    record PackLevel(
            String unit,

            @Schema(description = "Base units in one, three places, for example 120.000")
            String factor) {}

    @Schema(name = "RetailStockPage")
    record StockPage(
            UUID branchId,
            List<StockRow> items,

            @Schema(
                    description = "A quantity at or below this is low stock (FR-RET-03) for an item with no "
                            + "minimum set; the same for every branch. The business's low stock level (FR-RET-120), 10 "
                            + "unless the owner chose; at 0 an item with no minimum counts as low only when out of "
                            + "stock")
            String lowStockThreshold,

            String nextCursor) {}

    @Schema(name = "RetailStockBranch")
    record StockBranch(
            UUID id,
            String code,
            String name,
            boolean headOffice,

            @Schema(description = "A closed branch that still holds stock; shown only when include_closed is true")
            boolean closed) {}

    @Schema(name = "RetailBranchBalance")
    record BranchBalance(
            UUID branchId,
            String qty,

            @Schema(description = "Below zero in this branch")
            boolean negative,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Of qty, what open customer orders keep aside here; absent when nothing is kept")
            String reservedQty) {}

    @Schema(name = "RetailAllBranchesRow", description = "One product with its balance in every branch of the page")
    record AllBranchesRow(
            UUID productId,
            String code,
            String description,
            UUID categoryId,
            String category,
            String unit,

            @Schema(description = "The sum over the branches of the page")
            String totalQty,

            @Schema(description = "True when any branch's balance is below zero")
            boolean negative,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = RetailCatalogue.PRICE_ONLY)
            Long sellMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = RetailCatalogue.COST_OR_PROFIT + " in every branch of the page")
            Long costMinor,

            @Schema(description = "One entry per branch of the page, in the page's branch order")
            List<BranchBalance> balances,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = STANDARD_PACK)
            StandardPack standardPack) {}

    @Schema(name = "RetailAllBranchesStock")
    record AllBranchesPage(
            List<StockBranch> branches,
            List<AllBranchesRow> items,

            @Schema(
                    description = "A balance at or below this is low stock for an item with no minimum set; the "
                            + "same for every branch. The business's low stock level (FR-RET-120), 10 unless the owner "
                            + "chose; at 0 an item with no minimum counts as low only when out of stock")
            String lowStockThreshold,

            @Schema(
                    description = "How many closed branches in the caller's scope still hold stock and are left out "
                            + "unless include_closed is true")
            int closedBranches,

            String nextCursor) {}

    @Schema(name = "RetailStockMovement")
    record MovementRow(
            UUID id,
            Instant at,
            UUID branchId,
            UUID productId,

            @Schema(description = "The item's code, name and unit, so a list across items needs no lookup (#145)")
            String code,

            String description,
            String unit,
            String kind,
            String qty,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Long unitCostMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "The quantity, without its sign, at the unit cost, rounded half up as the posting is"
                            + " (#145); present only with retail.profit.read")
            Long lineCostMinor,

            String sourceType,
            UUID sourceId,
            UUID reversesMovementId,
            boolean historical,
            String note,
            UUID by,

            @JsonInclude(JsonInclude.Include.NON_NULL) MovementCorrection correction,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    type = "string",
                    description = "The item page (issue #813): what the branch held of the item just after this"
                            + " movement, over its whole history in movement order; absent on the list across items")
            String balanceAfter,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "The item page (issue #813), on a sale: the sale line's total less its cost; " + COST_ONLY)
            Long profitMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL) MovementUndone undone,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description = "On a usage or damage movement (issue #818): how many lines its entry has, all of"
                            + " which an undo puts back, whatever the list's filter or page")
            Integer entryLines,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "On a usage or damage movement (issue #819, ADR-124): a photo of the paper receipt is on"
                                    + " its entry")
            Boolean hasReceiptPhoto) {}

    @Schema(
            name = "RetailStockMovementUndone",
            description = "Present on a usage or damage movement whose entry was undone (issue #818): who, when, why")
    record MovementUndone(Instant at, UUID by, String byName, String reason) {}

    @Schema(
            name = "RetailStockMovementCorrection",
            description = "Present on a quantity correction (issue #351): why, and the quantity before and after")
    record MovementCorrection(String reasonCode, String oldQty, String newQty) {}

    @Schema(name = "RetailStockMovementPage")
    record MovementPage(List<MovementRow> items, String nextCursor) {}

    @Schema(
            name = "RetailQuickAddRequest",
            description =
                    "Issue #632: an item, its prices and how many there are at a branch, in one tap. With product_id, an item"
                            + " already in the list, only the quantity is added and the other item fields are ignored")
    record QuickAddRequest(
            @Schema(description = "An item already in the list, chosen instead of a new item of the same name")
            UUID productId,

            @Size(max = 300) @Schema(description = "The new item's name; required without product_id")
            String description,

            @Schema(description = "Left out: the item goes under General, made when the business has none")
            UUID categoryId,

            @Schema(description = "Left out: the shop's piece unit (Piece or pc), made when the business has none")
            UUID unitId,

            @PositiveOrZero @Max(RetailCatalogue.MAX_AMOUNT_MINOR) @Schema(description = "Required without product_id")
            Long sellMinor,

            @PositiveOrZero
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(description = "Left out: 0, set by the first restock")
            Long costMinor,

            @PositiveOrZero
            @Digits(integer = 11, fraction = 3)
            @Schema(
                    type = "string",
                    example = "600",
                    description =
                            "How many to add to the item's stock at the branch (retail.stocktake.commit there), as"
                                    + " opening stock against opening balance equity; more than 0 with product_id; left out, no"
                                    + " stock is recorded")
            BigDecimal qty,

            @Schema(description = "Where the stock is; defaults to the caller's one branch")
            UUID branchId,

            @Size(max = 300)
            @Schema(description = "As on a new item: to add a name that exists already, administrators only")
            String duplicateReason,

            @Pattern(regexp = "cash|mobile_money|credit")
            @Schema(
                    description =
                            "Issue #646: the goods were just bought and paid from the branch's cash or mobile money"
                                    + " (retail.purchase.create there); issue #1161 (ADR-174): or credit, owed to supplier_id."
                                    + " qty above 0 and cost_minor above 0 are then needed, and the stock is recorded as a"
                                    + " purchase, as Buy stock does, never against opening balance equity. Left out: opening"
                                    + " stock, the stock a shop had before it used the app")
            String paidFrom,

            @Size(max = 10)
            @Schema(
                    description =
                            "Issue #695: the new item's packages, as packs of POST /retail/products (issue #689, ADR-106,"
                                    + " ADR-107), made in the same transaction; a refused package names its pack_index and"
                                    + " saves nothing. Ignored with product_id. qty stays in the item's smallest unit")
            @Valid
            List<@NotNull @Valid NewPack> packs,

            @Schema(
                    description =
                            "Issue #695: with paid_from, the package the goods were bought in (one of packs, or a pack of"
                                    + " product_id); sent with paid_level_cost_minor. The whole packages are then one line at"
                                    + " that price, as Buy stock records a pack, and only the pieces left over are at"
                                    + " cost_minor, so the money that leaves is what was paid")
            UUID paidLevelUnitId,

            @Positive
            @Max(RetailCatalogue.MAX_AMOUNT_MINOR)
            @Schema(description = "Issue #695: what one package of paid_level_unit_id cost")
            Long paidLevelCostMinor,

            // Left out of the key's hash when absent, so a key stored before ADR-174 still replays.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Issue #1161 (ADR-174): with paid_from credit, the supplier owed; refused otherwise")
            UUID supplierId,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Size(max = 50)
            @Valid
            @Schema(
                    description =
                            "Issue #1161 (ADR-174): the item split across shops, each shop once with how many go there"
                                    + " (retail.stocktake.commit at each, and retail.purchase.create at each with paid_from);"
                                    + " 0 adds nothing there, at least one above 0. Sent instead of qty and branch_id. With"
                                    + " paid_from, one purchase names each shop's quantity, so each shop's share leaves that"
                                    + " shop's own cash or mobile money")
            List<@NotNull @Valid ShopShare> shops,

            @Schema(
                    description =
                            "Issue #1055 (ADR-153): the temporary id the phone gave the new item, added with no network."
                                    + " The item is made once under it, as client_ref of POST /retail/products, so a sale"
                                    + " or a delivery kept on the phone that names it is recorded against this item."
                                    + " Ignored with product_id")
            UUID clientRef,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = WholesalePrices.LIST_DOC)
            UUID wholesaleListId,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = WholesalePrices.REF_DOC)
            UUID wholesaleListRef,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Size(max = 11)
            @Valid
            @Schema(description = WholesalePrices.PRICES_DOC + ". Ignored with product_id")
            List<WholesalePrices.@NotNull @Valid Price> wholesalePrices,

            // Left out of the key's hash when absent, so a key stored before ADR-153 still replays.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Valid
            @Schema(
                    description =
                            "Issue #1055 (ADR-153): sent only by a Quick add kept on the phone offline. The opening stock"
                                    + " is dated the day it was made, as an entry kept offline is (ADR-067 decision 13);"
                                    + " paid_from is refused with it (offline_paid_from): money leaves a till only online."
                                    + " Not covered by the Idempotency-Key")
            OfflineEntry offline) {

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13, issue #1055). */
        QuickAddRequest forKey() {
            return offline == null
                    ? this
                    : new QuickAddRequest(
                            productId,
                            description,
                            categoryId,
                            unitId,
                            sellMinor,
                            costMinor,
                            qty,
                            branchId,
                            duplicateReason,
                            paidFrom,
                            packs,
                            paidLevelUnitId,
                            paidLevelCostMinor,
                            supplierId,
                            shops,
                            clientRef,
                            wholesaleListId,
                            wholesaleListRef,
                            wholesalePrices,
                            null);
        }
    }

    @Schema(name = "RetailQuickAddShop", description = "Issue #1161: one shop of a Quick add split across shops")
    record ShopShare(
            @NotNull UUID branchId,

            @NotNull
            @PositiveOrZero
            @Digits(integer = 11, fraction = 3)
            @Schema(type = "string", example = "12", description = "How many go to this shop, in the item's own unit")
            BigDecimal qty) {}

    @Schema(name = "RetailQuickAddShopAdded", description = "Issue #1161: what one shop of a split received")
    record ShopAdded(
            UUID branchId,
            @Schema(type = "string") String qty,

            @Schema(type = "string", description = "What the shop holds now")
            String totalQty,

            @Schema(description = "The opening movement; absent when it was bought (the purchase's movement)")
            UUID movementId,

            @Schema(description = "What this shop's share cost, from its own account; absent when not bought")
            Long paidMinor) {}

    @Schema(name = "RetailQuickAdd")
    record QuickAdd(
            UUID productId,
            String code,
            String description,
            String unit,

            @Schema(description = "False when the item was already in the list")
            boolean itemMade,

            @Schema(description = "True when this add made the General category")
            boolean categoryMade,

            @Schema(description = "True when this add made the Piece unit")
            boolean unitMade,

            UUID branchId,

            @Schema(type = "string", description = "The quantity added; absent when no stock was recorded")
            String qty,

            @Schema(type = "string", description = "What the branch holds now; absent when no stock was recorded")
            String totalQty,

            @Schema(
                    description =
                            "The opening movement of source retail.quick_add; absent when nothing was added or when"
                                    + " it was paid for (the purchase's movement)")
            UUID movementId,

            @Schema(description = "cash or mobile_money when the goods were paid for (issue #646); absent otherwise")
            String paidFrom,

            @Schema(description = "The purchase recorded when the goods were paid for, as on Buy stock")
            String purchaseNo,

            @Schema(description = "What left the cash or mobile money account, or is owed; absent when not paid for")
            Long paidMinor,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #1161: present only for a split across shops, each shop that received stock; branch_id"
                                    + " and total_qty are then absent and qty is the total of the shops")
            List<ShopAdded> shops,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(description = "Issue #1613 (ADR-243): the wholesale prices saved with the item, and their list")
            WholesalePrices.Saved wholesale) {

        QuickAdd withWholesale(WholesalePrices.Saved saved) {
            return new QuickAdd(
                    productId,
                    code,
                    description,
                    unit,
                    itemMade,
                    categoryMade,
                    unitMade,
                    branchId,
                    qty,
                    totalQty,
                    movementId,
                    paidFrom,
                    purchaseNo,
                    paidMinor,
                    shops,
                    saved);
        }
    }

    @Schema(
            name = "RetailStockCorrectionRequest",
            description = "Issue #351: the right quantity of an item at a branch, with why it was wrong")
    record CorrectionRequest(
            @NotNull UUID branchId,
            @NotNull UUID productId,

            @NotNull
            @PositiveOrZero
            @Digits(integer = 11, fraction = 3)
            @Schema(
                    type = "string",
                    example = "12.500",
                    description = "The quantity there should be, not the difference")
            BigDecimal newQty,

            // No lower bound: a quantity below zero (imported history, ADR-020 decision 4) is the one most in need of a
            // correction, and the form sends it as it showed it (issue #804).
            @NotNull
            @Digits(integer = 11, fraction = 3)
            @Schema(
                    type = "string",
                    example = "12.5",
                    description =
                            "The quantity the form showed when it was opened, below zero when the shelf list "
                                    + "shows that; 409 stock_moved when it has changed since, with current_qty, the quantity now")
            BigDecimal expectedQty,

            @Pattern(regexp = "entry_mistake|miscount|other")
            @Schema(
                    description =
                            "entry_mistake (a restock or sale was entered wrongly), miscount, or other with the person's"
                                    + " own words in note. Needed only while the business asks for reasons (ADR-148);"
                                    + " with neither a code nor a note the correction is kept as quantity_changed")
            String reasonCode,

            @Size(max = 280) String note) {}

    @Schema(name = "RetailStockCorrection")
    record Correction(
            UUID id,
            UUID branchId,
            UUID productId,
            String code,
            String description,
            String oldQty,
            String newQty,
            String reasonCode,
            String note,
            UUID movementId,
            Instant at,
            UUID by) {}

    @Schema(name = "RetailStocktakeLineRequest")
    record StocktakeLineRequest(
            @NotNull UUID productId,

            @NotNull @PositiveOrZero @Digits(integer = 11, fraction = 3) @Schema(type = "string", example = "12.500")
            BigDecimal countedQty,

            // Review of #1059, round 5: left out of the key's hash when absent.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Valid
            @Schema(
                    description =
                            "Issue #1055 (ADR-154): with an offline count, when this line was counted, when it differs"
                                    + " from the count's own offline block: a line carried over from a refused count by Fix keeps"
                                    + " that count's times, so movements since then, the counter's own sales included, are judged"
                                    + " a clash; absent, the count's own block")
            OfflineEntry since) {

        StocktakeLineRequest(UUID productId, BigDecimal countedQty) {
            this(productId, countedQty, null);
        }
    }

    @Schema(name = "RetailStocktakeRequest")
    record StocktakeRequest(
            @Schema(description = "Defaults to the caller's one branch")
            UUID branchId,

            @NotEmpty @Size(max = 2000) List<@Valid @NotNull StocktakeLineRequest> lines,
            @Size(max = 300) String note,

            // Issue #1055 (ADR-154): the whole count kept on the phone with no network, sent once online.
            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Schema(
                    description =
                            "Issue #1055 (ADR-154): true commits the count in the same request, with the big drops"
                                    + " ticked in acknowledged (issue #636); the phone sends a count kept offline so. Absent or"
                                    + " false records a draft to review, as before")
            Boolean commit,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Size(max = 2000)
            @Schema(
                    description =
                            "With commit: the product ids of the big drops ticked as right, as on the commit route")
            List<@NotNull UUID> acknowledged,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Valid
            @Schema(
                    description = "Issue #1055 (ADR-154): a count kept on the phone offline. It is dated the day it was"
                            + " made, and refused with 409 stock_changed_since_count when someone else recorded a"
                            + " movement of a counted item after it was made, so it never undoes their sales")
            OfflineEntry offline) {

        /** A count of before ADR-154: a draft, nothing kept on the phone. */
        StocktakeRequest(UUID branchId, List<StocktakeLineRequest> lines, String note) {
            this(branchId, lines, note, null, null, null);
        }

        /** What the Idempotency-Key covers: the request without its offline block (ADR-067 decision 13). */
        StocktakeRequest forKey() {
            return new StocktakeRequest(branchId, lines, note, commit, acknowledged, null);
        }

        boolean commitNow() {
            return Boolean.TRUE.equals(commit);
        }
    }

    @Schema(
            name = "RetailStocktakeCommitRequest",
            description = "Issue #636: the lines of a big drop the person ticked as right on Review the difference")
    record StocktakeCommitRequest(
            @Size(max = 2000)
            @Schema(
                    description =
                            "The product ids of the lines that take an item holding stock to 0, or to less than half of"
                                    + " it, that were ticked as right. Every such line must be here, or the commit is"
                                    + " refused with 409 big_drop_not_acknowledged")
            List<@NotNull UUID> acknowledged,

            @JsonInclude(JsonInclude.Include.NON_NULL)
            @Size(max = 2000)
            @Schema(
                    description = "Issue #1069 (ADR-158): the product ids of the lines the approver keeps at the app's"
                            + " number (Keep the app number). Each moves no stock and is marked kept_app_number; a big"
                            + " drop kept so needs no tick. Every other line is taken from the count (Use the count)")
            List<@NotNull UUID> keepAppNumber) {}

    @Schema(
            name = "RetailStocktakeSendBackRequest",
            description = "Issue #1069 (ADR-158): the note to the counter of a count waiting for the owner")
    record StocktakeSendBackRequest(
            @NotBlank @Size(max = 300) @Schema(description = "What to count again, said to the counter")
            String note) {}

    @Schema(
            name = "RetailStocktakeSummary",
            description = "Issue #1069 (ADR-158): a count waiting for the owner, or one sent back to its counter")
    record StocktakeSummary(
            UUID id,
            UUID branchId,

            @Schema(description = "The branch's name, so a list of every branch says where each count was made")
            String branchName,

            @Schema(description = "waiting or sent_back") String status,
            Instant createdAt,

            @Schema(description = "Who counted") UUID createdBy,

            @Schema(description = "The counter's name, or null when the user is gone")
            String countedByName,

            @Schema(description = "How many items it counted")
            int lines,

            @Schema(
                    description = "How many counted items differ from the app's number when they were counted; null for"
                            + " a counter who may not see the app's number (review of #1071)")
            Integer differences,

            Instant sentBackAt,
            String sentBackNote) {}

    @Schema(name = "RetailStocktakeLine")
    record StocktakeLine(
            UUID productId,
            String code,
            String description,
            String countedQty,

            @Schema(description = "The balance when the count was recorded")
            String expectedQty,

            @Schema(description = "counted less expected") String varianceQty,

            @Schema(
                    description = "The adjustment written at commit: counted less expected, the variance "
                            + "measured when the count was taken; null for a draft")
            String committedVarianceQty,

            @JsonInclude(JsonInclude.Include.NON_NULL) @Schema(description = COST_ONLY)
            Long unitCostMinor,

            @Schema(
                    description = "Issue #1069 (ADR-158): true when the approver kept the app's number for this line,"
                            + " so it moved no stock")
            boolean keptAppNumber) {}

    @Schema(
            name = "RetailOpenStocktake",
            description = "Issue #728: a count started at a branch and neither saved nor thrown away (a draft)")
    record OpenStocktake(
            UUID id,
            UUID branchId,
            Instant createdAt,
            UUID createdBy,

            @Schema(description = "How many items it counted")
            int lines,

            @Schema(description = "The count's note; Sell's count of a new item carries its own (review of #729)")
            String note) {}

    @Schema(
            name = "RetailStocktakeExpected",
            description = "Issue #1069 (ADR-157): what the app holds of an item at the branch, for a holder of"
                    + " retail.stocktake.see_expected there; an item missing from the list holds 0")
    record StocktakeExpected(
            UUID productId,

            @Schema(description = "The quantity the app holds, in the base unit")
            String expectedQty) {}

    @Schema(name = "RetailStocktake")
    record Stocktake(
            UUID id,
            UUID branchId,

            @Schema(
                    description = "draft (to review and save), waiting (saved by someone without commit, waiting"
                            + " for the owner, issue #1069), committed, discarded, or sent_back (returned to the"
                            + " counter with a note)")
            String status,

            String note,
            List<StocktakeLine> lines,
            Instant createdAt,
            @Schema(description = "Who counted") UUID createdBy,

            @Schema(description = "The counter's name, or null when the user is gone")
            String countedByName,

            Instant committedAt,

            @Schema(description = "Who saved it, or approved it when it waited for the owner")
            UUID committedBy,

            UUID adjustmentEntryId,
            Instant sentBackAt,
            UUID sentBackBy,
            String sentBackNote,
            int version) {}
}
