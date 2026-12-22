package com.rincoltech.bms.retail.sales.internal;

import java.sql.Date;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * The credit collector's reads and writes (issue #1151, ADR-179). Every statement names the bound business
 * ({@code current_setting('app.tenant_id')}) as well as running under row-level security. What a buyer owes is the test of
 * the credit sales list and credit control: a completed credit sale whose total is above what was paid, plus a delivery fee
 * left on the account (issue #385).
 */
@Repository
class CollectorRepository {

    static final String TENANT = "current_setting('app.tenant_id')::uuid";

    private static final String OWED = "(s.total_minor - s.paid_minor + " + SalesRepository.feeOwed("s") + ")";

    /** Every credit sale still owing, as credit control counts it. */
    private static final String STILL_OWING = " WHERE s.tenant_id = " + TENANT
            + " AND s.payment_method = 'credit' AND s.status = 'completed'"
            + " AND (s.total_minor > s.paid_minor OR " + SalesRepository.feeOwed("s") + " > 0)";

    private static final String OPEN = STILL_OWING + " AND s.customer_id IS NOT NULL";

    private final JdbcClient jdbc;

    CollectorRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** A buyer with a record, as their record holds them. */
    record Customer(UUID id, String name, String contact) {}

    /** What a buyer owes in scope, how long, and their last credit purchase. */
    record Owing(
            UUID customerId,
            String name,
            String contact,
            long owed,
            int daysOwing,
            Integer oldestOverdueDays,
            LocalDate oldestDueOn,
            LocalDate lastPurchaseOn) {}

    /** What the buyer said about reminders. */
    record ConsentRow(String status, String how, String contactHash, Instant changedAt) {}

    /** A live promise and what was paid toward it. */
    record PromiseRow(UUID id, UUID customerId, LocalDate promisedOn, long amount, long paid) {}

    Optional<Customer> customer(UUID id) {
        return jdbc.sql("SELECT id, name, contact FROM retail_customers WHERE tenant_id = " + TENANT + " AND id = ?")
                .param(id)
                .query((rs, n) ->
                        new Customer(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("contact")))
                .optional();
    }

    /** The buyer's credit sales still owing now, in every shop: what a promise made now is a promise to pay. */
    List<UUID> owedSaleIds(UUID customerId) {
        return jdbc.sql("SELECT s.id FROM retail_sales s" + OPEN + " AND s.customer_id = ? ORDER BY s.id")
                .param(customerId)
                .query(UUID.class)
                .list();
    }

    /** Serialises the writes for one buyer (a reminder's three-day gap, the one live promise) to the transaction's end. */
    void lock(UUID customerId) {
        jdbc.sql("SELECT pg_advisory_xact_lock(hashtextextended(" + TENANT + "::text || 'collector' || ?, 0))")
                .param(customerId.toString())
                .query((rs, n) -> 1)
                .list();
    }

    private static Map<String, Object> params(List<UUID> branchIds, LocalDate today) {
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("today", Date.valueOf(today));
        if (branchIds != null) {
            params.put("branchIds", branchIds);
        }
        return params;
    }

    private static String branch(List<UUID> branchIds) {
        return branchIds == null ? "" : " AND s.branch_id IN (:branchIds)";
    }

    /** What is owed in scope by buyers with a record, and by names typed in with a sale (issue #1401). */
    record OwedTotals(long withRecord, long withoutRecord) {}

    /** Together they are the total of credit control for the same branches. */
    OwedTotals owedTotals(List<UUID> branchIds, LocalDate today) {
        if (branchIds != null && branchIds.isEmpty()) {
            return new OwedTotals(0, 0);
        }
        return jdbc.sql("SELECT coalesce(sum(" + OWED + ") FILTER (WHERE s.customer_id IS NOT NULL), 0) AS with_record,"
                        + " coalesce(sum(" + OWED + ") FILTER (WHERE s.customer_id IS NULL), 0) AS without_record"
                        + " FROM retail_sales s" + STILL_OWING + branch(branchIds))
                .params(params(branchIds, today))
                .query((rs, n) -> new OwedTotals(rs.getLong("with_record"), rs.getLong("without_record")))
                .single();
    }

    /** What is still owed at each closed shop of the scope (issue #1401): no picker names them, so the page does. */
    List<CollectorApi.ClosedShop> closedShops(List<UUID> branchIds, LocalDate today) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        return jdbc.sql("SELECT b.id, b.name, sum(" + OWED + ") AS owed FROM retail_sales s"
                        + " JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id" + STILL_OWING
                        + branch(branchIds) + " AND b.status <> 'active' GROUP BY b.id, b.name ORDER BY b.name, b.id")
                .params(params(branchIds, today))
                .query((rs, n) -> new CollectorApi.ClosedShop(
                        rs.getObject("id", UUID.class), rs.getString("name"), rs.getLong("owed")))
                .list();
    }

    /** How many buyers with a record owe in scope. */
    int owingCount(List<UUID> branchIds, LocalDate today) {
        if (branchIds != null && branchIds.isEmpty()) {
            return 0;
        }
        return jdbc.sql("SELECT count(DISTINCT s.customer_id) FROM retail_sales s" + OPEN + branch(branchIds))
                .params(params(branchIds, today))
                .query(Integer.class)
                .single();
    }

    /**
     * The buyers with a record who owe in scope (or the one buyer {@code customerId}), the amount owed times the days owing
     * first (ADR-179 decision 6), at most {@code limit}.
     */
    List<Owing> owing(List<UUID> branchIds, LocalDate today, UUID customerId, int limit) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        Map<String, Object> params = params(branchIds, today);
        params.put("limit", limit);
        String one = "";
        if (customerId != null) {
            params.put("customer", customerId);
            one = " AND s.customer_id = :customer";
        }
        String days = "(CAST(:today AS date) - min(s.sale_date))";
        return jdbc.sql("SELECT s.customer_id, c.name, c.contact, sum(" + OWED + ") AS owed,"
                        + " " + days + " AS days_owing, max(CASE WHEN s.due_date < :today THEN CAST(:today AS date) -"
                        + " s.due_date END) AS overdue, min(CASE WHEN s.due_date < :today THEN s.due_date"
                        + " END) AS oldest_due, max(s.sale_date) AS last_purchase FROM retail_sales s"
                        + " JOIN retail_customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id"
                        + OPEN + branch(branchIds) + one
                        + " GROUP BY s.customer_id, c.name, c.contact"
                        + " ORDER BY sum(" + OWED + ")::numeric * greatest(" + days + ", 1) DESC,"
                        + " sum(" + OWED + ") DESC, lower(c.name), s.customer_id LIMIT :limit")
                .params(params)
                .query((rs, n) -> new Owing(
                        rs.getObject("customer_id", UUID.class),
                        rs.getString("name"),
                        rs.getString("contact"),
                        rs.getLong("owed"),
                        rs.getInt("days_owing"),
                        (Integer) rs.getObject("overdue"),
                        rs.getObject("oldest_due", LocalDate.class),
                        rs.getObject("last_purchase", LocalDate.class)))
                .list();
    }

    Map<UUID, ConsentRow> consents(List<UUID> customerIds) {
        Map<UUID, ConsentRow> out = new HashMap<>();
        if (customerIds.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT customer_id, status, how, contact_hash, changed_at FROM retail_reminder_consents"
                        + " WHERE tenant_id = " + TENANT + " AND customer_id IN (:ids)")
                .param("ids", customerIds)
                .query((rs, n) -> out.put(
                        rs.getObject("customer_id", UUID.class),
                        new ConsentRow(
                                rs.getString("status"),
                                rs.getString("how"),
                                rs.getString("contact_hash"),
                                rs.getTimestamp("changed_at").toInstant())))
                .list();
        return out;
    }

    /** The time of each buyer's last reminder. */
    Map<UUID, Instant> lastReminders(List<UUID> customerIds) {
        Map<UUID, Instant> out = new HashMap<>();
        if (customerIds.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT customer_id, max(sent_at) AS last FROM retail_credit_reminders WHERE tenant_id = " + TENANT
                        + " AND customer_id IN (:ids) GROUP BY customer_id")
                .param("ids", customerIds)
                .query((rs, n) -> out.put(
                        rs.getObject("customer_id", UUID.class),
                        rs.getTimestamp("last").toInstant()))
                .list();
        return out;
    }

    /**
     * Each buyer's live promise with what was paid toward it: payments on the buyer's completed credit sales only (a cash or
     * mobile money purchase pays nothing toward a debt) that were already owed when the promise was made: the sales listed
     * on it ({@code owed_sale_ids}) and any sale that replaced one by Edit a sale (the {@code replaces_sale_id} chain), so an
     * edited sale still counts while a down payment on a new credit sale never does, and no sale's own time stamp is compared.
     * A credit sale with a payment cannot be edited, so no payment is ever carried into a replacement. In any shop, recorded at or after the promise and dated from the
     * promise's own business day ({@code made_on}) to its day, so a payment carried over from an earlier day (an edited sale
     * keeps its payments' dates) never counts; an opening balance's payment never counts, nor a payment on account that was
     * reversed.
     */
    Map<UUID, PromiseRow> openPromises(List<UUID> customerIds) {
        Map<UUID, PromiseRow> out = new HashMap<>();
        if (customerIds.isEmpty()) {
            return out;
        }
        jdbc.sql("""
                        SELECT pr.id, pr.customer_id, pr.promised_on, pr.amount_minor,
                               (SELECT coalesce(sum(p.amount_minor), 0)
                                  FROM retail_sale_payments p
                                  JOIN retail_sales s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id
                                  LEFT JOIN retail_account_payment_allocations al
                                         ON al.tenant_id = p.tenant_id AND al.sale_payment_id = p.id
                                  LEFT JOIN retail_account_payments ap
                                         ON ap.tenant_id = al.tenant_id AND ap.id = al.receipt_id
                                 WHERE p.tenant_id = pr.tenant_id AND s.customer_id = pr.customer_id
                                   AND s.payment_method = 'credit' AND s.status = 'completed' AND NOT p.historical
                                   AND s.id IN (
                                       WITH RECURSIVE chain (id) AS (
                                           SELECT o.id FROM retail_sales o
                                            WHERE o.tenant_id = pr.tenant_id AND o.id = ANY (pr.owed_sale_ids)
                                           UNION
                                           SELECT r.id FROM retail_sales r
                                             JOIN chain c ON r.replaces_sale_id = c.id
                                            WHERE r.tenant_id = pr.tenant_id)
                                       SELECT id FROM chain)
                                   AND p.created_at >= pr.created_at AND p.paid_on <= pr.promised_on
                                   AND p.paid_on >= pr.made_on
                                   AND (ap.id IS NULL OR ap.status <> 'reversed')) AS paid
                          FROM retail_credit_promises pr
                         WHERE pr.tenant_id = current_setting('app.tenant_id')::uuid AND pr.status = 'open'
                           AND pr.customer_id IN (:ids)
                        """)
                .param("ids", customerIds)
                .query((rs, n) -> out.put(
                        rs.getObject("customer_id", UUID.class),
                        new PromiseRow(
                                rs.getObject("id", UUID.class),
                                rs.getObject("customer_id", UUID.class),
                                rs.getObject("promised_on", LocalDate.class),
                                rs.getLong("amount_minor"),
                                rs.getLong("paid"))))
                .list();
        return out;
    }

    /** Records what the buyer said; one row per buyer, changed in place. */
    void saveConsent(UUID customerId, String status, String how, String contactHash, UUID by) {
        jdbc.sql("""
            INSERT INTO retail_reminder_consents (id, tenant_id, customer_id, status, how, contact_hash, changed_by)
            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, customer_id) DO UPDATE
               SET status = EXCLUDED.status, how = EXCLUDED.how, contact_hash = EXCLUDED.contact_hash,
                   changed_by = EXCLUDED.changed_by, changed_at = now(),
                   version = retail_reminder_consents.version + 1
            """)
                .params(UUID.randomUUID(), customerId, status, how, contactHash, by)
                .update();
    }

    /** A reminder sent at {@code at}, the business clock, as the sale payments are stamped. */
    Instant insertReminder(UUID id, UUID customerId, String channel, long owed, String currency, UUID by, Instant at) {
        return jdbc.sql("""
            INSERT INTO retail_credit_reminders (id, tenant_id, customer_id, channel, owed_minor, currency, sent_by,
                                                 sent_at)
            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?)
            RETURNING sent_at
            """)
                .params(id, customerId, channel, owed, currency, by, Timestamp.from(at))
                .query((rs, n) -> rs.getTimestamp("sent_at").toInstant())
                .single();
    }

    /** Closes the buyer's live promise as replaced by a new one; returns the rows closed (0 or 1). */
    int replaceOpenPromise(UUID customerId, UUID by) {
        return jdbc.sql("UPDATE retail_credit_promises SET status = 'replaced', closed_by = ?, closed_at = now()"
                        + " WHERE tenant_id = " + TENANT + " AND customer_id = ? AND status = 'open'")
                .params(by, customerId)
                .update();
    }

    /**
     * A new live promise, made on the business day {@code madeOn} at {@code at}, the business clock, as the sale payments
     * it is compared with are stamped.
     */
    void insertPromise(
            UUID id,
            UUID customerId,
            LocalDate promisedOn,
            long amount,
            String currency,
            UUID by,
            LocalDate madeOn,
            List<UUID> owedSaleIds,
            Instant at) {
        jdbc.sql("""
            INSERT INTO retail_credit_promises (id, tenant_id, customer_id, promised_on, amount_minor, currency,
                                                created_by, made_on, owed_sale_ids, created_at)
            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, ?::uuid[], ?)
            """)
                .params(
                        id,
                        customerId,
                        Date.valueOf(promisedOn),
                        amount,
                        currency,
                        by,
                        Date.valueOf(madeOn),
                        uuidArray(owedSaleIds),
                        Timestamp.from(at))
                .update();
    }

    /** A PostgreSQL array literal of ids, for a {@code ?::uuid[]} parameter. */
    static String uuidArray(List<UUID> ids) {
        return ids.stream().map(UUID::toString).collect(Collectors.joining(",", "{", "}"));
    }

    /** Cancels the buyer's promise {@code id} while it is live; returns the rows changed (0 or 1). */
    int cancelPromise(UUID customerId, UUID id, UUID by) {
        return jdbc.sql("UPDATE retail_credit_promises SET status = 'cancelled', closed_by = ?, closed_at = now()"
                        + " WHERE tenant_id = " + TENANT + " AND customer_id = ? AND id = ? AND status = 'open'")
                .params(by, customerId, id)
                .update();
    }

    /** The status of the buyer's promise {@code id}, when it is theirs. */
    Optional<String> promiseStatus(UUID customerId, UUID id) {
        return jdbc.sql("SELECT status FROM retail_credit_promises WHERE tenant_id = " + TENANT
                        + " AND customer_id = ? AND id = ?")
                .params(customerId, id)
                .query(String.class)
                .optional();
    }
}
