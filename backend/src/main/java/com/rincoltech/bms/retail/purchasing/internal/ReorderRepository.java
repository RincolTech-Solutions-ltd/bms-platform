package com.rincoltech.bms.retail.purchasing.internal;

import java.math.BigDecimal;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * Read-only SQL of the reorder brain (issue #1150, ADR-175), bounded by the items the pace query returned, and the one write
 * of a supplier's lead days. Every statement runs under the business's row-level security.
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
     * The supplier each item was last bought from, by the date of the purchase: a Buy stock that was not voided, goods received
     * that were posted, or a purchase order that was not cancelled. An item never bought from a named supplier has none.
     */
    Map<UUID, UUID> lastSupplier(Collection<UUID> productIds) {
        Map<UUID, UUID> out = new HashMap<>();
        if (productIds.isEmpty()) {
            return out;
        }
        jdbc.sql("""
                        SELECT DISTINCT ON (x.product_id) x.product_id, x.supplier_id FROM (
                            SELECT l.product_id, p.supplier_id, p.purchased_on AS on_date, p.created_at
                              FROM retail_purchase_lines l
                              JOIN retail_purchases p ON p.tenant_id = l.tenant_id AND p.id = l.purchase_id
                             WHERE p.supplier_id IS NOT NULL AND l.product_id IN (:ids)
                               AND NOT EXISTS (SELECT 1 FROM retail_purchase_voids v
                                                WHERE v.tenant_id = p.tenant_id AND v.purchase_id = p.id)
                            UNION ALL
                            SELECT rl.product_id, r.supplier_id, r.received_on, r.created_at
                              FROM retail_goods_receipt_lines rl
                              JOIN retail_goods_receipts r ON r.tenant_id = rl.tenant_id AND r.id = rl.receipt_id
                             WHERE r.status = 'posted' AND rl.product_id IN (:ids)
                            UNION ALL
                            SELECT ol.product_id, o.supplier_id, o.ordered_on, o.created_at
                              FROM retail_purchase_order_lines ol
                              JOIN retail_purchase_orders o ON o.tenant_id = ol.tenant_id AND o.id = ol.order_id
                             WHERE o.status <> 'cancelled' AND ol.product_id IN (:ids)
                        ) x
                        ORDER BY x.product_id, x.on_date DESC, x.created_at DESC
                        """).param("ids", List.copyOf(productIds)).query(rs -> {
            out.put(rs.getObject("product_id", UUID.class), rs.getObject("supplier_id", UUID.class));
        });
        return out;
    }

    Map<UUID, SupplierRow> suppliers(Collection<UUID> ids) {
        Map<UUID, SupplierRow> out = new HashMap<>();
        if (ids.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT id, name, contact, active, lead_days FROM retail_suppliers WHERE id IN (:ids)")
                .param("ids", List.copyOf(ids))
                .query(rs -> {
                    int lead = rs.getInt("lead_days");
                    UUID id = rs.getObject("id", UUID.class);
                    out.put(
                            id,
                            new SupplierRow(
                                    id,
                                    rs.getString("name"),
                                    rs.getString("contact"),
                                    rs.getBoolean("active"),
                                    rs.wasNull() ? null : lead));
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
                         WHERE o.status IN ('draft', 'sent', 'partly_received') AND l.product_id IN (:ids)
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
                         WHERE k.product_id IN (:ids) AND k.active AND k.purpose <> 'sell' AND k.factor > 1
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
        jdbc.sql("SELECT id, cost_minor, unit_id FROM retail_products WHERE id IN (:ids)")
                .param("ids", List.copyOf(productIds))
                .query(rs -> {
                    UUID id = rs.getObject("id", UUID.class);
                    out.put(id, new Product(id, rs.getLong("cost_minor"), rs.getObject("unit_id", UUID.class)));
                });
        return out;
    }

    /** Sets a supplier's lead days (null clears them) and moves its version; false when there is no such supplier. */
    boolean setLeadDays(UUID supplierId, Integer leadDays) {
        return jdbc.sql(
                                "UPDATE retail_suppliers SET lead_days = ?, updated_at = now(), version = version + 1 WHERE id = ?")
                        .params(leadDays, supplierId)
                        .update()
                > 0;
    }

    static String key(UUID branchId, UUID productId) {
        return branchId + "/" + productId;
    }
}
