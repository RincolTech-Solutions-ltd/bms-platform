package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.retail.reports.SalesPace;
import java.math.BigDecimal;
import java.sql.Date;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * Read-only SQL of the reorder brain (issue #1150, ADR-177), bounded by the items the pace query returned, and the one write
 * of a supplier's lead days. Every statement also filters on the bound tenant, a second guard behind row-level security.
 */
@Repository
class ReorderRepository {

    private final JdbcClient jdbc;

    ReorderRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    record SupplierRow(UUID id, String name, String contact, boolean active, Integer leadDays) {}

    record Pack(UUID unitId, String unit, BigDecimal factor) {}

    record Product(UUID id, long costMinor, UUID unitId) {}

    /**
     * The supplier each item was last bought from at each shop, and for the business as a whole (review of #1173): shop A may
     * buy an item from one supplier and shop B from another, so each shop's line goes under its own. {@link #of} falls back to
     * the business-wide supplier for a shop that never bought the item itself (stock moved in, or counted in).
     */
    record LastSuppliers(Map<String, UUID> byShop, Map<UUID, UUID> byItem) {

        UUID of(UUID branchId, UUID productId) {
            UUID own = byShop.get(key(branchId, productId));
            return own != null ? own : byItem.get(productId);
        }
    }

    /**
     * The supplier each item was last bought from at each shop, by the date of the purchase: a Buy stock that was not voided
     * (its shops are those its stock went into), goods received that were posted, or a purchase order that was not cancelled.
     * An item never bought from a named supplier has none.
     */
    LastSuppliers lastSuppliers(Collection<UUID> productIds) {
        Map<String, UUID> byShop = new HashMap<>();
        Map<UUID, UUID> byItem = new HashMap<>();
        if (productIds.isEmpty()) {
            return new LastSuppliers(byShop, byItem);
        }
        Map<UUID, Bought> latest = new HashMap<>();
        jdbc.sql("""
                        SELECT DISTINCT ON (x.branch_id, x.product_id) x.branch_id, x.product_id, x.supplier_id,
                               x.on_date, x.created_at FROM (
                            SELECT m.branch_id, l.product_id, p.supplier_id, p.purchased_on AS on_date, p.created_at
                              FROM retail_purchase_lines l
                              JOIN retail_purchases p ON p.tenant_id = l.tenant_id AND p.id = l.purchase_id
                              JOIN retail_stock_movements m ON m.tenant_id = p.tenant_id AND m.source_id = p.id
                                   AND m.source_type = 'retail.purchase' AND m.kind = 'purchase'
                                   AND m.product_id = l.product_id
                             WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
                               AND p.supplier_id IS NOT NULL AND l.product_id IN (:ids)
                               AND NOT EXISTS (SELECT 1 FROM retail_purchase_voids v
                                                WHERE v.tenant_id = p.tenant_id AND v.purchase_id = p.id)
                            UNION ALL
                            SELECT r.branch_id, rl.product_id, r.supplier_id, r.received_on, r.created_at
                              FROM retail_goods_receipt_lines rl
                              JOIN retail_goods_receipts r ON r.tenant_id = rl.tenant_id AND r.id = rl.receipt_id
                             WHERE rl.tenant_id = current_setting('app.tenant_id')::uuid
                               AND r.status = 'posted' AND rl.product_id IN (:ids)
                            UNION ALL
                            SELECT o.branch_id, ol.product_id, o.supplier_id, o.ordered_on, o.created_at
                              FROM retail_purchase_order_lines ol
                              JOIN retail_purchase_orders o ON o.tenant_id = ol.tenant_id AND o.id = ol.order_id
                             WHERE ol.tenant_id = current_setting('app.tenant_id')::uuid
                               AND o.status <> 'cancelled' AND ol.product_id IN (:ids)
                        ) x
                        ORDER BY x.branch_id, x.product_id, x.on_date DESC, x.created_at DESC
                        """).param("ids", List.copyOf(productIds)).query(rs -> {
            UUID product = rs.getObject("product_id", UUID.class);
            UUID supplier = rs.getObject("supplier_id", UUID.class);
            byShop.put(key(rs.getObject("branch_id", UUID.class), product), supplier);
            // The latest of the shops' latest is the business's latest.
            Bought at = new Bought(
                    rs.getDate("on_date").toLocalDate(),
                    rs.getTimestamp("created_at").toInstant());
            Bought was = latest.get(product);
            if (was == null || Bought.ORDER.compare(at, was) > 0) {
                latest.put(product, at);
                byItem.put(product, supplier);
            }
        });
        return new LastSuppliers(byShop, byItem);
    }

    private record Bought(LocalDate day, Instant at) {
        static final Comparator<Bought> ORDER =
                Comparator.comparing(Bought::day).thenComparing(Bought::at);
    }

    Map<UUID, SupplierRow> suppliers(Collection<UUID> ids) {
        Map<UUID, SupplierRow> out = new HashMap<>();
        if (ids.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT id, name, contact, active, lead_days FROM retail_suppliers"
                        + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id IN (:ids)")
                .param("ids", List.copyOf(ids))
                .query(rs -> {
                    UUID id = rs.getObject("id", UUID.class);
                    out.put(
                            id,
                            new SupplierRow(
                                    id,
                                    rs.getString("name"),
                                    rs.getString("contact"),
                                    rs.getBoolean("active"),
                                    rs.getObject("lead_days", Integer.class)));
                });
        return out;
    }

    /**
     * What is still to come on purchase orders per branch and item, in base units: each line of a draft, sent or partly
     * received order less what posted receipts took in against it, never below zero. A draft counts, so building the orders
     * twice does not order twice.
     */
    Map<String, BigDecimal> onOrder(Collection<UUID> productIds) {
        Map<String, BigDecimal> out = new HashMap<>();
        if (productIds.isEmpty()) {
            return out;
        }
        jdbc.sql("""
                        SELECT o.branch_id, l.product_id,
                               sum(greatest(l.qty - coalesce((SELECT sum(rl.qty) FROM retail_goods_receipt_lines rl
                                                                JOIN retail_goods_receipts r ON r.tenant_id = rl.tenant_id AND r.id = rl.receipt_id
                                                               WHERE rl.tenant_id = l.tenant_id AND rl.order_line_id = l.id
                                                                 AND r.status = 'posted'), 0), 0)) AS due
                          FROM retail_purchase_order_lines l
                          JOIN retail_purchase_orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
                         WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
                           AND o.status IN ('draft', 'sent', 'partly_received') AND l.product_id IN (:ids)
                         GROUP BY o.branch_id, l.product_id
                        """).param("ids", List.copyOf(productIds)).query(rs -> {
            out.put(
                    key(rs.getObject("branch_id", UUID.class), rs.getObject("product_id", UUID.class)),
                    rs.getBigDecimal("due"));
        });
        return out;
    }

    /**
     * The pack each item is bought in (ADR-107): the level marked as the usual buy, else its smallest active pack for buying
     * that holds more than one base unit. An item with none is bought in its own unit.
     */
    Map<UUID, Pack> buyingPacks(Collection<UUID> productIds) {
        Map<UUID, Pack> out = new HashMap<>();
        if (productIds.isEmpty()) {
            return out;
        }
        jdbc.sql("""
                        SELECT DISTINCT ON (k.product_id) k.product_id, k.unit_id, u.name, k.factor
                          FROM retail_product_units k
                          JOIN retail_units u ON u.tenant_id = k.tenant_id AND u.id = k.unit_id
                         WHERE k.tenant_id = current_setting('app.tenant_id')::uuid
                           AND k.product_id IN (:ids) AND k.active AND k.purpose <> 'sell' AND k.factor > 1
                         ORDER BY k.product_id, k.usual_buy DESC, k.factor, k.unit_id
                        """).param("ids", List.copyOf(productIds)).query(rs -> {
            out.put(
                    rs.getObject("product_id", UUID.class),
                    new Pack(rs.getObject("unit_id", UUID.class), rs.getString("name"), rs.getBigDecimal("factor")));
        });
        return out;
    }

    /** The cost of one base unit of each item now, the cost Buy stock last set (ADR-020). */
    Map<UUID, Product> products(Collection<UUID> productIds) {
        Map<UUID, Product> out = new HashMap<>();
        if (productIds.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT id, cost_minor, unit_id FROM retail_products"
                        + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id IN (:ids)")
                .param("ids", List.copyOf(productIds))
                .query(rs -> {
                    UUID id = rs.getObject("id", UUID.class);
                    out.put(id, new Product(id, rs.getLong("cost_minor"), rs.getObject("unit_id", UUID.class)));
                });
        return out;
    }

    /**
     * Items out at a shop (none or less left) that sold there since {@code since}: an item out for the whole pace window sold
     * nothing in it, so the pace query cannot see it, yet it is the most urgent to reorder (issue #1150, listed as out now).
     * The caller drops those the pace query already has. Lowest code first, at most {@code limit}.
     * JUSTIFICATION-A3: the one new query the lead's decision "stocked-out items stay listed" needs; no existing query has it.
     */
    List<SalesPace.ItemPace> outOfStock(Collection<UUID> branchIds, LocalDate since, int limit) {
        if (branchIds.isEmpty()) {
            return List.of();
        }
        return jdbc.sql("""
                        SELECT b.branch_id, p.id, p.code, p.description, u.name AS unit, b.qty
                          FROM retail_stock_balances b
                          JOIN retail_products p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
                          JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id
                         WHERE b.tenant_id = current_setting('app.tenant_id')::uuid
                           AND b.branch_id IN (:branches) AND b.qty <= 0 AND p.active
                           AND EXISTS (SELECT 1 FROM retail_sales s
                                         JOIN retail_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id
                                        WHERE s.tenant_id = b.tenant_id AND s.branch_id = b.branch_id
                                          AND l.product_id = b.product_id AND s.status = 'completed'
                                          AND s.sale_date >= :since)
                         ORDER BY p.code, b.branch_id, p.id
                         LIMIT :limit
                        """)
                .param("branches", List.copyOf(branchIds))
                .param("since", Date.valueOf(since))
                .param("limit", limit)
                .query((rs, n) -> new SalesPace.ItemPace(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("id", UUID.class),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getString("unit"),
                        rs.getBigDecimal("qty"),
                        BigDecimal.ZERO))
                .list();
    }

    /** The suppliers in use, by name, at most {@code limit}: the Delivery days list (review of #1173). */
    List<SupplierRow> activeSuppliers(int limit) {
        return jdbc.sql("SELECT id, name, contact, active, lead_days FROM retail_suppliers"
                        + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND active"
                        + " ORDER BY lower(name), id LIMIT ?")
                .param(limit)
                .query((rs, n) -> new SupplierRow(
                        rs.getObject("id", UUID.class),
                        rs.getString("name"),
                        rs.getString("contact"),
                        rs.getBoolean("active"),
                        rs.getObject("lead_days", Integer.class)))
                .list();
    }

    /** Sets a supplier's lead days (null clears them) and moves its version; false when there is no such supplier. */
    boolean setLeadDays(UUID supplierId, Integer leadDays) {
        return jdbc.sql("UPDATE retail_suppliers SET lead_days = ?, updated_at = now(), version = version + 1"
                                + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = ?")
                        .params(leadDays, supplierId)
                        .update()
                > 0;
    }

    static String key(UUID branchId, UUID productId) {
        return branchId + "/" + productId;
    }
}
