package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.retail.reports.NetSales;
import com.rincoltech.bms.retail.stock.ImportedSellers;
import java.math.BigDecimal;
import java.sql.Date;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * Read-only SQL of the sales analysis (issue #149). Every statement is bounded by a date range, by
 * the caller's branch scope and by a row limit, and starts from {@code retail_sales_by_date}
 * (tenant, sale_date) with the lines read through {@code retail_sale_lines_by_sale} (ADR-028).
 */
@Repository
class SalesAnalysisRepository {

    /** What a line no price list priced was sold as. */
    static final String RETAIL = "Retail";

    private final JdbcClient jdbc;

    SalesAnalysisRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    enum Dimension {
        BRANCH,
        CATEGORY,
        /** A product, or the whole item for the sizes and colours of one (ADR-051): the rows of an item with sizes add up. */
        ITEM,
        SELLER,
        /** The price list that gave the line its price, by its name; no list is the shop's own price (issue #1817, ADR-255). */
        SOLD_AS
    }

    /** Sums over completed sales; {@code cost} is read here and leaves the module only for a profit reader. */
    record Agg(
            UUID id,
            String code,
            String label,
            String unit,
            BigDecimal qty,
            long sales,
            long cost,
            long saleCount,
            int total) {}

    enum Order {
        SALES,
        QTY,
        PROFIT,
        MARGIN
    }

    record Day(LocalDate day, long sales, long cost, long saleCount) {}

    /**
     * The lines of completed sales, and the lines of customer returns that were not voided (issue #201) as negative lines on
     * the day of the return, in the shape of {@code retail_sales s} joined to {@code retail_sale_lines l}, so a statement
     * written for sales reads net of returns without another change. A return line has no sale id (it is not a sale, so
     * {@code count(DISTINCT s.id)} still counts sales) and belongs to the seller of its sale ({@code origin_id} is the sale's
     * id on both halves, issue #1252) and to the price list of the line it takes back ({@code s.price_list_id}, issue #1817). A line written off as damaged gives back its credit and not its cost: the goods are gone, so the cost of the sale stands. The planner pushes the date filter into both halves, but the plans are
     * NOT the plans of the sales alone: the returns half adds scans of two small tables and an index scan of retail_sales, and the
     * lateral join is one more node. Measured on a scratch database of tens of thousands of sales: +0 to +4 percent with no
     * returns, +7 to +24 percent with returns for about a seventh of the sales (ADR-033, the amendment on returns).
     */
    static final String NET_LINES = """
              (SELECT s0.tenant_id, s0.id, s0.id AS origin_id, s0.sale_date, s0.branch_id, s0.created_by, s0.status,
                      s0.payment_method,
                      s0.historical, s0.sale_date AS origin_date, s0.created_at AS origin_created_at, l0.product_id, l0.qty, l0.line_total_minor, l0.line_cost_minor,
                      l0.price_list_id
                 FROM retail_sales s0
                 JOIN retail_sale_lines l0 ON l0.tenant_id = s0.tenant_id AND l0.sale_id = s0.id
                WHERE s0.status = 'completed'
               UNION ALL
               SELECT s0.tenant_id, CAST(NULL AS uuid), s0.id, r0.returned_on, r0.branch_id, s0.created_by, s0.status,
                      s0.payment_method, s0.historical, s0.sale_date, s0.created_at, rl0.product_id, -rl0.qty, -rl0.line_total_minor,
                      CASE WHEN rl0.disposition = 'write_off' THEN 0 ELSE -rl0.line_cost_minor END,
                      (SELECT sl0.price_list_id FROM retail_sale_lines sl0
                        WHERE sl0.tenant_id = rl0.tenant_id AND sl0.id = rl0.sale_line_id)
                 FROM retail_sale_returns r0
                 JOIN retail_sales s0 ON s0.tenant_id = r0.tenant_id AND s0.id = r0.sale_id
                 JOIN retail_sale_return_lines rl0 ON rl0.tenant_id = r0.tenant_id AND rl0.return_id = r0.id
                WHERE r0.status = 'completed' AND s0.status = 'completed') s
              JOIN LATERAL (VALUES (s.tenant_id, s.product_id, s.qty, s.line_total_minor, s.line_cost_minor))
                   AS l (tenant_id, product_id, qty, line_total_minor, line_cost_minor) ON true
            """;

    private static final String BASE = " FROM " + NET_LINES;

    /**
     * The same lines with no returns: what "sold" means for the lists of items that did or did not sell in a window (slow
     * movers, items with no sales). A return alone, in a window where an item was not sold, is not a sale, and the stock
     * health report counts sales the same way, so the three agree.
     */
    private static final String GROSS_LINES =
            " FROM retail_sales s JOIN retail_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id";

    private static final String WHERE = " WHERE s.status = 'completed' AND s.sale_date BETWEEN :from AND :to";

    private static Map<String, Object> params(List<UUID> branchIds, LocalDate from, LocalDate to) {
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("from", Date.valueOf(from));
        params.put("to", Date.valueOf(to));
        if (branchIds != null) {
            params.put("branchIds", branchIds);
        }
        return params;
    }

    private static String branchClause(List<UUID> branchIds) {
        return branchIds == null ? "" : " AND s.branch_id IN (:branchIds)";
    }

    List<Day> days(List<UUID> branchIds, LocalDate from, LocalDate to) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        return jdbc.sql("SELECT s.sale_date AS day, sum(l.line_total_minor) AS sales, sum(l.line_cost_minor) AS cost,"
                        + " count(DISTINCT s.id) AS sale_count" + BASE + WHERE + branchClause(branchIds)
                        + " GROUP BY s.sale_date ORDER BY s.sale_date")
                .params(params(branchIds, from, to))
                .query((rs, n) -> new Day(
                        rs.getDate("day").toLocalDate(),
                        rs.getLong("sales"),
                        rs.getLong("cost"),
                        rs.getLong("sale_count")))
                .list();
    }

    /**
     * Sales at a price list's price over the window (price lists, ADR-033 trade 5): the wholesale figure of the AI brief (#422).
     * A price changed by hand on a list's price stays with the list, as in the sales report (ADR-255).
     */
    long listPricedSales(List<UUID> branchIds, LocalDate from, LocalDate to) {
        if (branchIds != null && branchIds.isEmpty()) {
            return 0;
        }
        return jdbc.sql("SELECT coalesce(sum(l.line_total_minor), 0)" + GROSS_LINES + WHERE + branchClause(branchIds)
                        + " AND l.price_list_id IS NOT NULL")
                .params(params(branchIds, from, to))
                .query(Long.class)
                .single();
    }

    /** The whole window as one row with the part sold on credit, for {@link com.rincoltech.bms.retail.reports.NetSales}. */
    NetSales.Total netTotal(List<UUID> branchIds, LocalDate from, LocalDate to) {
        if (branchIds != null && branchIds.isEmpty()) {
            return new NetSales.Total(0, 0, 0, 0);
        }
        return jdbc.sql(
                        "SELECT coalesce(sum(l.line_total_minor), 0) AS sales, coalesce(sum(l.line_cost_minor), 0) AS cost,"
                                + " coalesce(sum(l.line_total_minor) FILTER (WHERE s.payment_method = 'credit'), 0) AS credit,"
                                + " count(DISTINCT s.id) AS sale_count" + BASE + WHERE + branchClause(branchIds))
                .params(params(branchIds, from, to))
                .query((rs, n) -> new NetSales.Total(
                        rs.getLong("sales"), rs.getLong("cost"), rs.getLong("credit"), rs.getLong("sale_count")))
                .single();
    }

    /** The whole window as one row, so totals do not depend on the row limit of the lists. */
    Agg total(List<UUID> branchIds, LocalDate from, LocalDate to) {
        if (branchIds != null && branchIds.isEmpty()) {
            return new Agg(null, null, null, null, BigDecimal.ZERO, 0, 0, 0, 0);
        }
        return jdbc.sql("SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.line_total_minor), 0) AS sales,"
                        + " coalesce(sum(l.line_cost_minor), 0) AS cost, count(DISTINCT s.id) AS sale_count"
                        + BASE + WHERE + branchClause(branchIds))
                .params(params(branchIds, from, to))
                .query((rs, n) -> new Agg(
                        null,
                        null,
                        null,
                        null,
                        rs.getBigDecimal("qty"),
                        rs.getLong("sales"),
                        rs.getLong("cost"),
                        rs.getLong("sale_count"),
                        1))
                .single();
    }

    /**
     * Sales grouped by a dimension, in the given order (largest first; margin lowest first), at most
     * {@code limit} rows. With {@code belowTargetBp} only groups whose margin is under that many basis
     * points (a group that sold for nothing at a cost counts); {@link Agg#total} is the count before the limit.
     */
    List<Agg> grouped(
            Dimension dimension,
            List<UUID> branchIds,
            LocalDate from,
            LocalDate to,
            Order order,
            Integer belowTargetBp,
            int limit) {
        return grouped(dimension, branchIds, from, to, order, belowTargetBp, limit, null, null);
    }

    /** The lines sold one way: at the prices of a list, or, with none, at the shop's own price. */
    record SoldAs(UUID priceListId) {}

    /** The items sold one way, the biggest first (issue #1817): {@link Agg#total} is how many there are before the limit. */
    List<Agg> itemsSoldAs(SoldAs soldAs, List<UUID> branchIds, LocalDate from, LocalDate to, int limit) {
        return grouped(Dimension.ITEM, branchIds, from, to, Order.SALES, null, limit, null, soldAs);
    }

    /**
     * What was sold at the shop's own price and at each price list, Retail (no id) first and there even with nothing sold, then
     * the lists, the biggest first. Empty when no line of the window was sold at a list: there is nothing to tell apart.
     */
    List<Agg> soldAs(List<UUID> branchIds, LocalDate from, LocalDate to) {
        List<Agg> found = grouped(Dimension.SOLD_AS, branchIds, from, to, Order.SALES, null, SalesTables.ROWS);
        List<Agg> lists = found.stream().filter(a -> a.id() != null).toList();
        if (lists.isEmpty()) {
            return List.of();
        }
        List<Agg> out = new ArrayList<>();
        out.add(found.stream()
                .filter(a -> a.id() == null)
                .findFirst()
                .orElse(new Agg(null, null, RETAIL, null, BigDecimal.ZERO, 0, 0, 0, found.size())));
        out.addAll(lists);
        return List.copyOf(out);
    }

    /** The sums of one branch, category, product or seller over the window, if it sold (the dashboard's comparison, issue #428). */
    Optional<Agg> one(Dimension dimension, List<UUID> branchIds, LocalDate from, LocalDate to, UUID id) {
        return grouped(dimension, branchIds, from, to, Order.SALES, null, 1, id, null).stream()
                .findFirst();
    }

    private List<Agg> grouped(
            Dimension dimension,
            List<UUID> branchIds,
            LocalDate from,
            LocalDate to,
            Order order,
            Integer belowTargetBp,
            int limit,
            UUID only,
            SoldAs soldAs) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        String join;
        String key;
        String code = "NULL";
        String label = "NULL";
        String unit = "NULL";
        switch (dimension) {
            case BRANCH -> {
                key = "s.branch_id";
                label = "b.name";
                join = " JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id";
            }
            case CATEGORY -> {
                join = " JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id"
                        + " JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id";
                key = "c.id";
                label = "c.name";
            }
            case ITEM -> {
                join = " JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id"
                        + " JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id"
                        + " LEFT JOIN retail_product_families f ON f.tenant_id = p.tenant_id AND f.id = p.family_id";
                key = "coalesce(p.family_id, p.id)";
                code = "coalesce(f.base_code, p.code)";
                label = "coalesce(f.name, p.description)";
                unit = "u.name";
            }
            case SOLD_AS -> {
                join = " LEFT JOIN retail_price_lists pl ON pl.tenant_id = s.tenant_id AND pl.id = s.price_list_id";
                key = "s.price_list_id";
                label = "coalesce(pl.name, '" + RETAIL + "')";
            }
            default -> {
                // Issue #1252 (ADR-190): an imported sale's seller is its source name when no user made it;
                // a return line belongs to the seller of the sale it returns (origin_id).
                join = ImportedSellers.join("se", "s.tenant_id", "s.origin_id", "s.created_by");
                key = ImportedSellers.key("se", "s.created_by");
                label = "max(" + ImportedSellers.name("se") + ")";
            }
        }
        String groupBy = switch (dimension) {
            case BRANCH -> "s.branch_id, b.name";
            case CATEGORY -> "c.id, c.name";
            case ITEM ->
                "coalesce(p.family_id, p.id), coalesce(f.base_code, p.code), coalesce(f.name, p.description), u.name";
            case SOLD_AS -> "s.price_list_id, pl.name";
            default -> key;
        };
        String orderBy = switch (order) {
            case QTY -> "sum(l.qty) DESC, sum(l.line_total_minor) DESC";
            case PROFIT -> "sum(l.line_total_minor) - sum(l.line_cost_minor) DESC, sum(l.line_total_minor) DESC";
            case MARGIN ->
                "(sum(l.line_total_minor) - sum(l.line_cost_minor))::numeric"
                        + " / nullif(sum(l.line_total_minor), 0) ASC NULLS FIRST, sum(l.line_total_minor) DESC";
            default -> "sum(l.line_total_minor) DESC, sum(l.qty) DESC";
        };
        String having = "";
        Map<String, Object> params = params(branchIds, from, to);
        if (belowTargetBp != null) {
            having = " HAVING (sum(l.line_total_minor) - sum(l.line_cost_minor))::numeric * 10000"
                    + " < :target::numeric * sum(l.line_total_minor)";
            params.put("target", belowTargetBp);
        }
        params.put("limit", limit);
        String one = "";
        if (only != null) {
            one = " AND " + key + " = :only";
            params.put("only", only);
        }
        if (soldAs != null) {
            one += soldAs.priceListId() == null ? " AND s.price_list_id IS NULL" : " AND s.price_list_id = :priceList";
            if (soldAs.priceListId() != null) {
                params.put("priceList", soldAs.priceListId());
            }
        }
        return jdbc.sql("SELECT " + key + " AS k, " + code + " AS code, " + label + " AS label, " + unit + " AS unit,"
                        + " sum(l.qty) AS qty, sum(l.line_total_minor) AS sales, sum(l.line_cost_minor) AS cost,"
                        + " count(DISTINCT s.id) AS sale_count, count(*) OVER () AS total"
                        + BASE + join + WHERE + branchClause(branchIds) + one
                        + " GROUP BY " + groupBy + having + " ORDER BY " + orderBy + ", 1 LIMIT :limit")
                .params(params)
                .query((rs, n) -> new Agg(
                        rs.getObject("k", UUID.class),
                        rs.getString("code"),
                        rs.getString("label"),
                        rs.getString("unit"),
                        rs.getBigDecimal("qty"),
                        rs.getLong("sales"),
                        rs.getLong("cost"),
                        rs.getLong("sale_count"),
                        rs.getInt("total")))
                .list();
    }

    record Stocked(
            UUID productId, String code, String description, String unit, BigDecimal qty, long sellMinor, int total) {}

    /**
     * Items with stock on hand in {@code stockedIn} and no completed sale from {@code since} to {@code today} in {@code soldIn}.
     * Two filters, each null for every branch (ADR-041 amendment, issue #1582): a closed branch's sale is still a sale, while
     * its stock is not counted, so {@code soldIn} is the whole scope and {@code stockedIn} its open branches.
     */
    List<Stocked> slowMovers(List<UUID> soldIn, List<UUID> stockedIn, LocalDate since, LocalDate today, int limit) {
        if (stockedIn != null && stockedIn.isEmpty()) {
            return List.of();
        }
        Map<String, Object> params = params(soldIn, since, today);
        params.put("limit", limit);
        String stockBranch = stockBranch(params, "b.branch_id", stockedIn);
        return jdbc.sql("WITH sold AS (SELECT DISTINCT l.product_id" + GROSS_LINES + WHERE + branchClause(soldIn)
                        + ")"
                        + " SELECT p.id, p.code, p.description, u.name AS unit, sum(b.qty) AS qty, p.sell_minor,"
                        + " count(*) OVER () AS total"
                        + "  FROM retail_stock_balances b"
                        + "  JOIN retail_products p ON p.tenant_id = b.tenant_id AND p.id = b.product_id"
                        + "  JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id"
                        + " WHERE b.qty > 0 AND p.active" + stockBranch
                        + "   AND NOT EXISTS (SELECT 1 FROM sold WHERE sold.product_id = p.id)"
                        + " GROUP BY p.id, p.code, p.description, u.name, p.sell_minor"
                        + " ORDER BY sum(b.qty) * p.sell_minor DESC, p.code, p.id LIMIT :limit")
                .params(params)
                .query(SalesAnalysisRepository::stocked)
                .list();
    }

    /**
     * Active items with no completed sale in the window in {@code soldIn}, with their stock on hand in {@code stockedIn}; the two
     * filters are those of {@link #slowMovers}. With no open branch in scope the items are still listed, holding nothing.
     */
    List<Stocked> noSales(List<UUID> soldIn, List<UUID> stockedIn, LocalDate from, LocalDate to, int limit) {
        if (soldIn != null && soldIn.isEmpty()) {
            return List.of();
        }
        Map<String, Object> params = params(soldIn, from, to);
        params.put("limit", limit);
        String stockBranch = stockBranch(params, "sb.branch_id", stockedIn);
        return jdbc.sql("WITH sold AS (SELECT DISTINCT l.product_id" + GROSS_LINES + WHERE + branchClause(soldIn)
                        + ")"
                        + " SELECT p.id, p.code, p.description, u.name AS unit, coalesce(st.qty, 0) AS qty, p.sell_minor,"
                        + " count(*) OVER () AS total"
                        + "  FROM retail_products p"
                        + "  JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id"
                        + "  LEFT JOIN (SELECT product_id, sum(sb.qty) AS qty FROM retail_stock_balances sb WHERE true"
                        + stockBranch
                        + "              GROUP BY product_id) st ON st.product_id = p.id"
                        + " WHERE p.active AND NOT EXISTS (SELECT 1 FROM sold WHERE sold.product_id = p.id)"
                        + " ORDER BY p.code, p.id LIMIT :limit")
                .params(params)
                .query(SalesAnalysisRepository::stocked)
                .list();
    }

    /** SQL: the balance is of one of {@code stockedIn} (null for every branch); binds them as {@code stockedIn}. */
    private static String stockBranch(Map<String, Object> params, String column, List<UUID> stockedIn) {
        if (stockedIn == null) {
            return "";
        }
        if (stockedIn.isEmpty()) {
            return " AND false";
        }
        params.put("stockedIn", stockedIn);
        return " AND " + column + " IN (:stockedIn)";
    }

    private static Stocked stocked(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        return new Stocked(
                rs.getObject("id", UUID.class),
                rs.getString("code"),
                rs.getString("description"),
                rs.getString("unit"),
                rs.getBigDecimal("qty"),
                rs.getLong("sell_minor"),
                rs.getInt("total"));
    }
}
