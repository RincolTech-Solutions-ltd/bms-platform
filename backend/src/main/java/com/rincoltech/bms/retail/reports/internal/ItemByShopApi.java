package com.rincoltech.bms.retail.reports.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Body of the item by shop matrix (issue #1275, ADR-197): one row per item, one cell per shop and a total cell, so the shops are
 * columns as on the old master sheet. Cost-bearing figures follow the sales analysis (ADR-055): absent without
 * retail.profit.read in every shop the report covers.
 */
final class ItemByShopApi {

    static final String PROFIT_ONLY = SalesAnalysisApi.PROFIT_ONLY;

    static final String STOCK_ONLY = "Present only with retail.stock.read in every branch the report covers";

    private ItemByShopApi() {}

    @Schema(
            name = "RetailItemByShopCell",
            description = "The figures of one item (or of every item) in one shop, or in every shop for a total cell")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Cell(
            @Schema(description = "The shop; absent on a total cell")
            UUID branchId,

            @Schema(
                    description =
                            "Units sold in the period, net of customer returns; absent on a total over every item")
            String qtySold,

            @Schema(description = "Sales in the period, net of customer returns")
            long salesMinor,

            @Schema(
                    description = PROFIT_ONLY
                            + "; units delivered in the period by a restock that was not voided by its last day; absent on a"
                            + " total over every item")
            String qtyPurchased,

            @Schema(description = PROFIT_ONLY + "; the delivered units at their buying price")
            Long purchasesMinor,

            @Schema(
                    description = PROFIT_ONLY
                            + "; units used or spoilt in the period (usage and damage entries not undone), as the damage"
                            + " share (ADR-127); absent on a total over every item")
            String qtyUsedOrSpoilt,

            @Schema(description = PROFIT_ONLY + "; the used or spoilt units at the cost each entry recorded")
            Long usedOrSpoiltCostMinor,

            @Schema(
                    description = PROFIT_ONLY
                            + "; gross profit (ADR-194 decision 3): sales less the cost snapshots of the sale lines")
            Long grossProfitMinor,

            @Schema(
                    description = PROFIT_ONLY
                            + "; profit after damage: the gross profit less the cost of what was used or spoilt, the own"
                            + " use and damage of ADR-194; may be below zero")
            Long profitAfterDamageMinor,

            @Schema(
                    description = PROFIT_ONLY
                            + "; a shop's total or the grand total only: credit sales written off in the period, as in the"
                            + " profit drill (ADR-194)")
            Long badDebtsMinor,

            @Schema(
                    description = PROFIT_ONLY
                            + "; a shop's total or the grand total only: the expenses of the period, voided ones left out,"
                            + " as in the profit drill (ADR-194)")
            Long expensesMinor,

            @Schema(
                    description =
                            PROFIT_ONLY
                                    + "; a shop's total or the grand total only: net profit (ADR-194 decision 3), the profit after"
                                    + " damage less bad debts and expenses; equals the profit drill's for the same days and shops")
            Long netProfitMinor,

            @Schema(
                    description =
                            STOCK_ONLY + "; on hand today, whatever the period; absent on a total over every item")
            String qtyInStock,

            @Schema(
                    description =
                            PROFIT_ONLY
                                    + ", and retail.stock.read there; stock on hand today at its average buying price, none below zero")
            Long stockAtCostMinor,

            @Schema(
                    description =
                            PROFIT_ONLY
                                    + ", and retail.stock.read there; stock on hand today at today's selling price, none below zero")
            Long stockAtPriceMinor) {}

    @Schema(
            name = "RetailItemByShopRow",
            description =
                    "One item; an item with sizes and colours is one row, all its sizes added up, with its base code")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Item(
            UUID id,
            String code,
            String label,
            String unit,

            @Schema(description = "One cell per shop, in the order of branches")
            List<Cell> shops,

            Cell total) {}

    @Schema(name = "RetailItemByShopBranch")
    record Shop(
            UUID id,
            String code,
            String name,

            @Schema(description = "A closed shop, listed only because it has figures in the period or stock")
            boolean closed) {}

    @Schema(name = "RetailItemByShop")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Report(
            LocalDate from,
            LocalDate to,
            String currency,
            int top,

            @Schema(description = "True when the cost-bearing figures are included")
            boolean profitVisible,

            @Schema(description = "True when the stock quantities are included")
            boolean stockVisible,

            @Schema(
                    description = "The columns: every open branch that stocks goods in the report's scope, and a closed"
                            + " one with figures; by code. The Total column is the total cell of each row")
            List<Shop> branches,

            @Schema(description = "Items with a figure in any shop, before the row limit")
            int itemsTotal,

            @Schema(description = "The items with the largest sales first, then the largest stock at cost; at most top")
            List<Item> byProductBranch,

            @Schema(description = "Every item of each shop, in the order of branches; not cut by top")
            List<Cell> shopTotals,

            @Schema(description = "Every item of every shop")
            Cell total) {}
}
