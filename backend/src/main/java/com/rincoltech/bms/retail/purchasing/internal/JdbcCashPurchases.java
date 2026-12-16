package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.retail.purchasing.CashPurchases;
import com.rincoltech.bms.retail.stock.Quantities;
import java.sql.Date;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
class JdbcCashPurchases implements CashPurchases {

    private final JdbcClient jdbc;

    JdbcCashPurchases(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY, readOnly = true)
    public Map<LocalDate, Long> byDay(UUID branchId, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> out = new TreeMap<>();
        // One movement per branch and line carries the branch's quantity and the line's cost; each is
        // valued and rounded half up as the purchase's journal entry values it.
        jdbc.sql("""
                        SELECT p.purchased_on AS day, m.qty, m.unit_cost_minor
                          FROM retail_stock_movements m
                          JOIN retail_purchases p ON p.id = m.source_id
                         WHERE m.branch_id = :branch AND m.kind = 'purchase' AND m.source_type = 'retail.purchase'
                           AND p.payment_method = 'cash' AND p.purchased_on BETWEEN :from AND :to
                        """)
                .param("branch", branchId)
                .param("from", Date.valueOf(from))
                .param("to", Date.valueOf(to))
                .query((rs, n) -> {
                    out.merge(
                            rs.getDate("day").toLocalDate(),
                            Quantities.value(rs.getBigDecimal("qty"), rs.getLong("unit_cost_minor")),
                            Math::addExact);
                    return 0;
                })
                .list();
        // JUSTIFICATION-A3: the cash a voided cash restock gives back (issue #351) has to join the cash-out figure of
        // this method.
        // A voided cash restock gives its cash back on the day it was voided, valued as it was bought, so a closed day
        // is never changed.
        jdbc.sql("""
                        SELECT v.voided_on AS day, m.qty, m.unit_cost_minor
                          FROM retail_stock_movements m
                          JOIN retail_purchases p ON p.id = m.source_id
                          JOIN retail_purchase_voids v ON v.tenant_id = p.tenant_id AND v.purchase_id = p.id
                         WHERE m.branch_id = :branch AND m.kind = 'purchase' AND m.source_type = 'retail.purchase'
                           AND p.payment_method = 'cash' AND v.voided_on BETWEEN :from AND :to
                        """)
                .param("branch", branchId)
                .param("from", Date.valueOf(from))
                .param("to", Date.valueOf(to))
                .query((rs, n) -> {
                    out.merge(
                            rs.getDate("day").toLocalDate(),
                            -Quantities.value(rs.getBigDecimal("qty"), rs.getLong("unit_cost_minor")),
                            Math::addExact);
                    return 0;
                })
                .list();
        // A cash payment to a supplier (purchasing capability, issue #198) is a cash-out of the paying branch's till on
        // the
        // day it was paid, so the expected-to-bank amount never makes the till look short; its reversal puts the cash
        // back on
        // the day it was reversed. Mobile money and bank payments do not touch the cash book.
        jdbc.sql("""
                        SELECT paid_on AS day, sum(amount_minor) AS amount FROM retail_supplier_payments
                         WHERE branch_id = :branch AND method = 'cash' AND paid_on BETWEEN :from AND :to GROUP BY paid_on
                        """)
                .param("branch", branchId)
                .param("from", Date.valueOf(from))
                .param("to", Date.valueOf(to))
                .query((rs, n) -> {
                    out.merge(rs.getDate("day").toLocalDate(), rs.getLong("amount"), Math::addExact);
                    return 0;
                })
                .list();
        jdbc.sql("""
                        SELECT reversed_on AS day, sum(amount_minor) AS amount FROM retail_supplier_payments
                         WHERE branch_id = :branch AND method = 'cash' AND status = 'reversed'
                           AND reversed_on BETWEEN :from AND :to GROUP BY reversed_on
                        """)
                .param("branch", branchId)
                .param("from", Date.valueOf(from))
                .param("to", Date.valueOf(to))
                .query((rs, n) -> {
                    out.merge(rs.getDate("day").toLocalDate(), -rs.getLong("amount"), Math::addExact);
                    return 0;
                })
                .list();
        return out;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY, readOnly = true)
    public Set<LocalDate> historicalDays(UUID branchId, LocalDate from, LocalDate to) {
        Set<LocalDate> out = new TreeSet<>();
        jdbc.sql("""
                        SELECT DISTINCT p.purchased_on AS day
                          FROM retail_stock_movements m
                          JOIN retail_purchases p ON p.id = m.source_id
                         WHERE m.branch_id = :branch AND m.kind = 'purchase' AND m.source_type = 'retail.purchase'
                           AND p.payment_method = 'cash' AND p.historical
                           AND p.purchased_on BETWEEN :from AND :to
                        """)
                .param("branch", branchId)
                .param("from", Date.valueOf(from))
                .param("to", Date.valueOf(to))
                .query((rs, n) -> out.add(rs.getDate("day").toLocalDate()))
                .list();
        return out;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY, readOnly = true)
    public List<Restock> cashRestocks(UUID branchId, LocalDate from, LocalDate to, ZoneId zone) {
        // The branch's own lines, valued and rounded per line as byDay values them; a voided restock gave its cash
        // back.
        Map<UUID, Restock> out = new LinkedHashMap<>();
        jdbc.sql("""
                        SELECT p.id, p.purchase_no, p.purchased_on, (p.created_at AT TIME ZONE :zone)::date AS entered,
                               m.qty, m.unit_cost_minor
                          FROM retail_stock_movements m
                          JOIN retail_purchases p ON p.id = m.source_id
                         WHERE m.branch_id = :branch AND m.kind = 'purchase' AND m.source_type = 'retail.purchase'
                           AND p.payment_method = 'cash' AND NOT p.historical AND p.purchased_on BETWEEN :from AND :to
                           AND NOT EXISTS (SELECT 1 FROM retail_purchase_voids v
                                            WHERE v.tenant_id = p.tenant_id AND v.purchase_id = p.id)
                         ORDER BY p.purchased_on, p.purchase_no
                        """)
                .param("zone", zone.getId())
                .param("branch", branchId)
                .param("from", Date.valueOf(from))
                .param("to", Date.valueOf(to))
                .query((rs, n) -> {
                    UUID id = rs.getObject("id", UUID.class);
                    long value = Quantities.value(rs.getBigDecimal("qty"), rs.getLong("unit_cost_minor"));
                    Restock was = out.get(id);
                    out.put(
                            id,
                            new Restock(
                                    id,
                                    rs.getString("purchase_no"),
                                    rs.getDate("purchased_on").toLocalDate(),
                                    Math.addExact(was == null ? 0 : was.amountMinor(), value),
                                    rs.getDate("entered").toLocalDate()));
                    return 0;
                })
                .list();
        return new ArrayList<>(out.values());
    }
}
