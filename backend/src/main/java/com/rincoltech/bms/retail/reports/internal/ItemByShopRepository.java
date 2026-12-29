package com.rincoltech.bms.retail.reports.internal;

import java.math.BigDecimal;
import java.sql.Date;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * Read-only SQL of the item by shop matrix (issue #1275, ADR-197). One statement per call, bounded by the date range, the branch
 * scope and the row limit: the sale lines net of returns ({@link SalesAnalysisRepository#NET_LINES}), the deliveries, the usage
 * and damage entries of the period and the stock balances of today, summed per shop and item (an item with sizes is one item).
 * The sales, cost of goods, own use and damage, bad debts and expenses are the rows of the profit drill (ADR-194 decision 2), so
 * the gross and net profit here equal the drill's for the same days and shops. Each statement reads the bound tenant's rows by
 * name as well as by row-level security, as the drill does.
 */
@Repository
class ItemByShopRepository {

    private final JdbcClient jdbc;

    ItemByShopRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * The sums of one item in one shop, or, with a null {@code item}, of every item in that shop (the shop's total). {@code rank}
     * orders the items, from 1; a shop's total has rank 0.
     */
    record Cell(
            UUID branchId,
            UUID item,
            String code,
            String label,
            String unit,
            BigDecimal soldQty,
            long sales,
            long cost,
            BigDecimal boughtQty,
            long bought,
            BigDecimal lostQty,
            long lost,
            BigDecimal stockQty,
            long atCost,
            long atPrice,
            int rank,
            int itemsTotal) {}

    record Branch(UUID id, String code, String name, boolean closed) {}

    /** What a shop lost in the period beyond its goods (ADR-194 decision 2): debts written off and expenses. */
    record ShopCosts(long badDebts, long expenses) {}

    /**
     * The cells of the {@code limit} items with the largest sales, and the total of every shop over every item. Ties go to the
     * larger stock at cost for a reader of profit and stock ({@code profit} and {@code stock}), else to the larger quantity
     * in stock for a reader of stock, then by code. Deliveries and usage are read only with {@code profit}, stock only with
     * {@code stock}, so an item never shows, nor counts, by a figure the user may not see (ADR-055). A delivery counts on its
     * day unless a void dated by {@code to} reversed it, as in the damage share
     * (ADR-127); an undone usage or damage entry counts nowhere (issue #818). Stock values leave out a balance at or below zero.
     */
    List<Cell> cells(List<UUID> branchIds, LocalDate from, LocalDate to, int limit, boolean profit, boolean stock) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("from", Date.valueOf(from));
        params.put("to", Date.valueOf(to));
        params.put("limit", limit);
        String soldBranch = "";
        String movedBranch = "";
        String lostBranch = "";
        String stockBranch = "";
        if (branchIds != null) {
            params.put("branchIds", branchIds);
            soldBranch = " AND s.branch_id IN (:branchIds)";
            movedBranch = " AND m.branch_id IN (:branchIds)";
            lostBranch = " AND r.branch_id IN (:branchIds)";
            stockBranch = " AND b.branch_id IN (:branchIds)";
        }
        // What a user may not see never makes a row (ADR-055): without retail.profit.read no delivery or usage row, and
        // without retail.stock.read no stock row, so an all-zero row cannot tell which items are stocked, restocked or
        // damaged, and the items counted are only those the user sees.
        List<String> parts = new ArrayList<>();
        parts.add("sold AS (SELECT s.branch_id, l.product_id, sum(l.qty) AS qty,"
                + " sum(l.line_total_minor) AS sales, sum(l.line_cost_minor) AS cost"
                + "  FROM " + SalesAnalysisRepository.NET_LINES
                + " WHERE s.tenant_id = " + ProfitDrillRepository.TENANT
                + " AND s.status = 'completed' AND s.sale_date BETWEEN :from AND :to" + soldBranch
                + " GROUP BY s.branch_id, l.product_id)");
        String joins = "  FROM sold";
        String boughtCols = " CAST(0 AS numeric) AS bought_qty, CAST(0 AS numeric) AS bought,"
                + " CAST(0 AS numeric) AS lost_qty, CAST(0 AS numeric) AS lost,";
        if (profit) {
            parts.add("bought AS (SELECT m.branch_id, m.product_id, sum(m.qty) AS qty,"
                    + " sum(round(m.qty * m.unit_cost_minor)) AS cost"
                    + "  FROM retail_stock_movements m"
                    + " WHERE m.tenant_id = " + ProfitDrillRepository.TENANT
                    + "   AND m.kind = 'purchase' AND m.reverses_movement_id IS NULL"
                    + "   AND m.business_date BETWEEN :from AND :to" + movedBranch
                    + "   AND NOT EXISTS (SELECT 1 FROM retail_stock_movements v WHERE v.tenant_id = m.tenant_id"
                    + "       AND v.reverses_movement_id = m.id AND v.business_date <= :to)"
                    + " GROUP BY m.branch_id, m.product_id)");
            parts.add("lost AS (SELECT r.branch_id, l.product_id, sum(l.qty) AS qty, sum(l.line_cost_minor) AS cost"
                    + "  FROM retail_usage_reports r"
                    + "  JOIN retail_usage_lines l ON l.tenant_id = r.tenant_id AND l.report_id = r.id"
                    + " WHERE r.tenant_id = " + ProfitDrillRepository.TENANT
                    + "   AND r.occurred_on BETWEEN :from AND :to" + lostBranch
                    + "   AND NOT EXISTS (SELECT 1 FROM retail_usage_undos d"
                    + "       WHERE d.tenant_id = r.tenant_id AND d.report_id = r.id)"
                    + " GROUP BY r.branch_id, l.product_id)");
            joins += " FULL JOIN bought USING (branch_id, product_id) FULL JOIN lost USING (branch_id, product_id)";
            boughtCols = " coalesce(bought.qty, 0) AS bought_qty, coalesce(bought.cost, 0) AS bought,"
                    + " coalesce(lost.qty, 0) AS lost_qty, coalesce(lost.cost, 0) AS lost,";
        }
        String stockCols =
                " CAST(0 AS numeric) AS stock_qty, CAST(0 AS numeric) AS at_cost, CAST(0 AS numeric) AS at_price";
        if (stock) {
            parts.add("stock AS (SELECT b.branch_id, b.product_id, b.qty,"
                    + " CASE WHEN b.qty > 0 THEN round(b.qty * b.avg_cost_minor) ELSE 0 END AS at_cost,"
                    + " CASE WHEN b.qty > 0 THEN round(b.qty * p.sell_minor) ELSE 0 END AS at_price"
                    + "  FROM retail_stock_balances b JOIN retail_products p"
                    + "    ON p.tenant_id = b.tenant_id AND p.id = b.product_id"
                    + " WHERE b.tenant_id = " + ProfitDrillRepository.TENANT + " AND b.qty <> 0" + stockBranch
                    // ADR-041 amendment (issue #1582): a closed shop's stock is left out; its sales stay.
                    + EvaluationRepository.OPEN_BRANCH
                    + ")");
            joins += " FULL JOIN stock USING (branch_id, product_id)";
            stockCols = " coalesce(stock.qty, 0) AS stock_qty, coalesce(stock.at_cost, 0) AS at_cost,"
                    + " coalesce(stock.at_price, 0) AS at_price";
        }
        parts.add("merged AS (SELECT branch_id, product_id,"
                + " coalesce(sold.qty, 0) AS sold_qty, coalesce(sold.sales, 0) AS sales, coalesce(sold.cost, 0) AS cost,"
                + boughtCols + stockCols + joins + ")");
        // Ties go to the larger stock at cost only for a reader of profit and stock, otherwise to the larger quantity
        // in stock for a reader of stock, then by code, so cost never orders the rows of someone who may not see it
        // (ADR-055).
        String tie = profit && stock ? " sum(at_cost) DESC," : stock ? " sum(stock_qty) DESC," : "";
        return jdbc.sql("WITH " + String.join(", ", parts) + ","
                        + " cells AS (SELECT m.branch_id, coalesce(p.family_id, p.id) AS item,"
                        + " coalesce(f.base_code, p.code) AS code, coalesce(f.name, p.description) AS label,"
                        + " min(u.name) AS unit, sum(m.sold_qty) AS sold_qty, sum(m.sales) AS sales, sum(m.cost) AS cost,"
                        + " sum(m.bought_qty) AS bought_qty, sum(m.bought) AS bought, sum(m.lost_qty) AS lost_qty,"
                        + " sum(m.lost) AS lost, sum(m.stock_qty) AS stock_qty, sum(m.at_cost) AS at_cost,"
                        + " sum(m.at_price) AS at_price"
                        + "  FROM merged m"
                        + "  JOIN retail_products p ON p.tenant_id = " + ProfitDrillRepository.TENANT
                        + "       AND p.id = m.product_id"
                        + "  JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id"
                        + "  LEFT JOIN retail_product_families f ON f.tenant_id = p.tenant_id AND f.id = p.family_id"
                        + " GROUP BY m.branch_id, coalesce(p.family_id, p.id), coalesce(f.base_code, p.code),"
                        + " coalesce(f.name, p.description)),"
                        + " ranked AS (SELECT item, row_number() OVER (ORDER BY sum(sales) DESC," + tie
                        + " min(code), item) AS rn, count(*) OVER () AS items_total FROM cells GROUP BY item)"
                        + " SELECT c.branch_id, c.item, c.code, c.label, c.unit, c.sold_qty, c.sales, c.cost, c.bought_qty,"
                        + " c.bought, c.lost_qty, c.lost, c.stock_qty, c.at_cost, c.at_price, r.rn, r.items_total"
                        + "  FROM cells c JOIN ranked r USING (item) WHERE r.rn <= :limit"
                        + " UNION ALL"
                        + " SELECT branch_id, CAST(NULL AS uuid), CAST(NULL AS text), CAST(NULL AS text), CAST(NULL AS text),"
                        + " sum(sold_qty), sum(sales), sum(cost), sum(bought_qty), sum(bought), sum(lost_qty), sum(lost),"
                        + " sum(stock_qty), sum(at_cost), sum(at_price), 0, 0"
                        + "  FROM cells GROUP BY branch_id"
                        + " ORDER BY 16, 1")
                .params(params)
                .query((rs, n) -> new Cell(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("item", UUID.class),
                        rs.getString("code"),
                        rs.getString("label"),
                        rs.getString("unit"),
                        rs.getBigDecimal("sold_qty"),
                        rs.getLong("sales"),
                        rs.getLong("cost"),
                        rs.getBigDecimal("bought_qty"),
                        rs.getLong("bought"),
                        rs.getBigDecimal("lost_qty"),
                        rs.getLong("lost"),
                        rs.getBigDecimal("stock_qty"),
                        rs.getLong("at_cost"),
                        rs.getLong("at_price"),
                        rs.getInt("rn"),
                        rs.getInt("items_total")))
                .list();
    }

    /**
     * The columns of the matrix: the open branches that stock goods in the scope (every branch of the business when {@code branchIds}
     * is null), and any other branch of the scope that has a figure, such as a closed shop that still holds stock; by code.
     */
    List<Branch> branches(List<UUID> branchIds, Set<UUID> withFigures) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        Map<String, Object> params = new LinkedHashMap<>();
        String scope = "";
        if (branchIds != null) {
            params.put("branchIds", branchIds);
            scope = " AND id IN (:branchIds)";
        }
        String seen = "";
        if (!withFigures.isEmpty()) {
            params.put("seen", List.copyOf(withFigures));
            seen = " OR id IN (:seen)";
        }
        // A shop that is closed or no longer active is marked, so a column with figures never passes for an open shop.
        return jdbc.sql("SELECT id, code, name, (closed_at IS NOT NULL OR status <> 'active') AS closed FROM branches"
                        + " WHERE tenant_id = " + ProfitDrillRepository.TENANT
                        + " AND ((status = 'active' AND stocks_goods AND closed_at IS NULL)" + seen + ")" + scope
                        + " ORDER BY code, name, id")
                .params(params)
                .query((rs, n) -> new Branch(
                        rs.getObject("id", UUID.class),
                        rs.getString("code"),
                        rs.getString("name"),
                        rs.getBoolean("closed")))
                .list();
    }

    /**
     * Per shop: the debts of credit sales written off in the period, at what the buyer still owed less any delivery fee written
     * off with it, and the expenses of the period, voided ones left out; the same rows and dates as the profit drill (ADR-194
     * decision 2). A shop with neither is absent.
     */
    Map<UUID, ShopCosts> shopCosts(List<UUID> branchIds, LocalDate from, LocalDate to) {
        Map<UUID, ShopCosts> out = new LinkedHashMap<>();
        if (branchIds != null && branchIds.isEmpty()) {
            return out;
        }
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("from", Date.valueOf(from));
        params.put("to", Date.valueOf(to));
        String debtBranch = "";
        String spentBranch = "";
        if (branchIds != null) {
            params.put("branchIds", branchIds);
            debtBranch = " AND w.branch_id IN (:branchIds)";
            spentBranch = " AND e.branch_id IN (:branchIds)";
        }
        jdbc.sql("SELECT branch_id, sum(bad_debts) AS bad_debts, sum(expenses) AS expenses FROM ("
                        + " SELECT w.branch_id, sum(w.unpaid_minor - w.fee_minor) AS bad_debts, 0 AS expenses"
                        + "  FROM retail_sale_writeoffs w"
                        + " WHERE w.tenant_id = " + ProfitDrillRepository.TENANT
                        + "   AND w.written_off_on BETWEEN :from AND :to" + debtBranch
                        + " GROUP BY w.branch_id"
                        + " UNION ALL"
                        + " SELECT e.branch_id, 0, sum(e.amount_minor) FROM retail_expenses e"
                        + " WHERE e.tenant_id = " + ProfitDrillRepository.TENANT + " AND e.voided_at IS NULL"
                        + "   AND e.business_date BETWEEN :from AND :to" + spentBranch
                        + " GROUP BY e.branch_id) x GROUP BY branch_id")
                .params(params)
                .query(rs -> {
                    out.put(
                            rs.getObject("branch_id", UUID.class),
                            new ShopCosts(rs.getLong("bad_debts"), rs.getLong("expenses")));
                });
        return out;
    }
}
