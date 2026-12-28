package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.stock.LowStockRule;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import com.rincoltech.bms.retail.stock.internal.StockSummaryApi.Group;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * One grouped query per level over the stock balances (issue #350), with the filters of the stock list (search,
 * category, negative only, stock level). Every shop and item is a row whether or not a balance row exists, as in the
 * list: an active item with no balance counts as nothing in stock. Row-level security supplies the tenant predicate.
 */
@Repository
class StockSummaryRepository {

    static final List<String> LEVELS = List.of("branch", "category");
    /** The key of the total, which is no branch and no category. */
    static final String ALL = "all";

    private static final String ACTIVE_OR_ASKED = "(p.active OR :includeInactive)";

    private final JdbcClient jdbc;
    private final RetailCapabilities capabilities;

    StockSummaryRepository(JdbcClient jdbc, RetailCapabilities capabilities) {
        this.jdbc = jdbc;
        this.capabilities = capabilities;
    }

    /**
     * What one level query needs; the parent selection of the chain arrives as the filters. {@code withCost} is the stock at
     * cost, {@code withValue} the stock at the selling price, each with the count of items it misses (ADR-055, ADR-247).
     */
    record Spec(
            String level,
            boolean withCost,
            boolean withValue,
            List<UUID> branchIds,
            Search.Query query,
            UUID categoryId,
            boolean negativeOnly,
            boolean includeInactive,
            String stockLevel,
            int offset,
            int limit) {}

    List<Group> groups(Spec spec) {
        Map<String, Object> params = new LinkedHashMap<>();
        boolean byBranch = spec.level().equals("branch");
        String inner = grouped(spec, byBranch ? "br.id" : "p.category_id", params);
        String names =
                byBranch ? " LEFT JOIN branches x ON x.id = g.grp" : " LEFT JOIN retail_categories x ON x.id = g.grp";
        String outer = "WITH g AS (" + inner + ") SELECT g.*, x.name AS label FROM g" + names
                + " ORDER BY lower(x.name), g.grp OFFSET :offset LIMIT :limit";
        params.put("offset", spec.offset());
        params.put("limit", spec.limit());
        return read(outer, params, spec);
    }

    /**
     * The groups of the level taken together (issue #1397), each item counted once however many shops hold it; empty
     * when the filters leave nothing.
     */
    Optional<Group> total(Spec spec) {
        Map<String, Object> params = new LinkedHashMap<>();
        String inner = grouped(spec, "'" + ALL + "'", params);
        return read("SELECT g.*, 'All' AS label FROM (" + inner + ") g", params, spec).stream()
                .findFirst();
    }

    /** The one grouped query, by {@code key}, with the filters of the stock list. */
    private String grouped(Spec spec, String key, Map<String, Object> params) {
        StringBuilder sql = new StringBuilder("SELECT " + key + " AS grp,");
        sql.append(" count(DISTINCT p.id) AS items_count,");
        sql.append(" count(DISTINCT p.id) FILTER (WHERE b.qty < 0) AS negative_count,");
        // Issue #1397: in stock with no price, so it is missing from the amount beside it.
        sql.append(" count(DISTINCT p.id) FILTER (WHERE b.qty > 0 AND b.avg_cost_minor = 0) AS no_buying_price_count,");
        sql.append(" count(DISTINCT p.id) FILTER (WHERE b.qty > 0 AND p.sell_minor = 0) AS no_selling_price_count,");
        // Only what is on the shelf, as Business evaluation counts it (ADR-197): below zero takes nothing off.
        sql.append(" coalesce(sum(round(b.qty * p.sell_minor)) FILTER (WHERE b.qty > 0), 0) AS value_minor,");
        sql.append(
                spec.withCost()
                        ? " coalesce(sum(round(b.qty * b.avg_cost_minor)) FILTER (WHERE b.qty > 0), 0) AS cost_minor"
                        : " 0 AS cost_minor");
        return sql + rows(spec, ACTIVE_OR_ASKED, params) + " GROUP BY 1";
    }

    /** Inactive items on the shelf that the same filters would list, were inactive items asked for (issue #1397). */
    long inactiveInStock(Spec spec) {
        return count("p.id", "NOT p.active AND b.qty > 0", spec);
    }

    /**
     * How many of the spec's branches its filters leave something of (issue #1397): an item the stock level or below zero
     * filter would list there, or with neither on, anything in stock.
     */
    long branchesListing(Spec spec) {
        boolean filtered = spec.negativeOnly() || spec.stockLevel() != null;
        return count("br.id", filtered ? ACTIVE_OR_ASKED : "b.qty > 0", spec);
    }

    private long count(String what, String which, Spec spec) {
        Map<String, Object> params = new LinkedHashMap<>();
        return jdbc.sql("SELECT count(DISTINCT " + what + ")" + rows(spec, which, params))
                .params(params)
                .query(Long.class)
                .single();
    }

    /** Every shop and item the filters keep, of those {@code which} says; its parameters go into {@code params}. */
    private String rows(Spec spec, String which, Map<String, Object> params) {
        String level = spec.level();
        // Per branch when a group is a branch or one branch is chosen, as the single-branch list reads them; over the
        // branches together otherwise, as the all-branches list does.
        boolean perRow = level.equals("branch") || spec.branchIds().size() == 1;
        StringBuilder sql = new StringBuilder(
                " FROM branches br CROSS JOIN retail_products p JOIN retail_categories c ON c.id = p.category_id");
        sql.append(" LEFT JOIN retail_stock_balances b ON b.branch_id = br.id AND b.product_id = p.id");
        sql.append(" WHERE br.id IN (:branchIds) AND ").append(which);
        params.put("branchIds", spec.branchIds());
        params.put("includeInactive", spec.includeInactive());
        Search.Match match = spec.query() == null ? null : spec.query().match(StockRepository.SEARCH);
        if (match != null) {
            sql.append(" AND ").append(match.where());
            params.putAll(match.params());
        }
        if (spec.categoryId() != null) {
            sql.append(" AND p.category_id = :categoryId");
            params.put("categoryId", spec.categoryId());
        }
        String held = "coalesce((SELECT sum(t.qty) FROM retail_stock_balances t WHERE t.product_id = p.id"
                + " AND t.branch_id IN (:branchIds)), 0)";
        if (spec.negativeOnly()) {
            sql.append(
                    perRow
                            ? " AND coalesce(b.qty, 0) < 0"
                            : " AND EXISTS (SELECT 1 FROM retail_stock_balances t WHERE t.product_id = p.id"
                                    + " AND t.branch_id IN (:branchIds) AND t.qty < 0)");
        }
        if (spec.stockLevel() != null) {
            // As the stock lists judge it (issue #490): only an item held where it is judged, low at or below its
            // minimum.
            boolean low = spec.stockLevel().equals(StockService.LEVEL_LOW);
            // Issue #1289 (ADR-203): low also asks that the item sold there within the selling window.
            java.time.LocalDate sellingFrom = capabilities.lowStockSellingSince();
            String since = sellingFrom == null ? null : ":since";
            if (sellingFrom != null) {
                params.put("since", java.sql.Date.valueOf(sellingFrom));
            }
            sql.append(" AND ")
                    .append(
                            perRow
                                    ? LowStockRule.atBranchSql(
                                            low, "p.tenant_id", "p.id", "br.id", "coalesce(b.qty, 0)", ":low", since)
                                    : LowStockRule.overBranchesSql(
                                            low, "p.tenant_id", "p.id", "lb.id IN (:branchIds)", held, ":low", since));
            params.put("low", capabilities.lowStockThreshold());
        }
        return sql.toString();
    }

    private List<Group> read(String sql, Map<String, Object> params, Spec spec) {
        return jdbc.sql(sql)
                .params(params)
                .query((rs, n) -> new Group(
                        rs.getString("grp"),
                        rs.getString("label") == null ? "Unknown" : rs.getString("label"),
                        rs.getLong("items_count"),
                        rs.getLong("negative_count"),
                        // ADR-055: the value of the stock at the selling price is the owner's figure, not the cost
                        // reader's.
                        spec.withValue() ? rs.getLong("value_minor") : null,
                        spec.withCost() ? rs.getLong("cost_minor") : null,
                        spec.withCost() ? rs.getLong("no_buying_price_count") : null,
                        spec.withValue() ? rs.getLong("no_selling_price_count") : null))
                .list();
    }
}
