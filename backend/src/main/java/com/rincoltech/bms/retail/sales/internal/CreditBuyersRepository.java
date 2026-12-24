package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersApi.Buyer;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersApi.Part;
import com.rincoltech.bms.retail.stock.OpenCredit;
import java.sql.Date;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * The open credit sales as one row a buyer (issue #1509). It reads the filters of the sales list
 * ({@link SalesRepository#appendFilters}) and the open debt of Credit control ({@link OpenCredit}); the debt being open, not a date
 * range, bounds it. Row-level security supplies the tenant predicate (ADR-003).
 */
@Repository
class CreditBuyersRepository {

    private static final String SALE = "retail_sales";

    private final JdbcClient jdbc;

    CreditBuyersRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Whose debts are read; {@code sellerId} is the caller's own id when they see only their own sales. */
    record Spec(List<UUID> branchIds, Search.Query buyer, UUID sellerId, LocalDate today, int soonDays) {}

    /** One part of the buyers, and what of it is past its due date. */
    record PartRow(Part part, long lateMinor) {}

    /** One row a buyer, {@code part} saying how near the earliest due date is. */
    private static String buyers(Spec spec, Map<String, Object> params) {
        StringBuilder sql = new StringBuilder("WITH b AS (SELECT " + OpenCredit.buyer(SALE) + " AS grp,"
                + " max(retail_sales.customer_id::text)::uuid AS customer_id,"
                + " coalesce(max(cu.name), min(retail_sales.buyer_name)) AS name,"
                + " max(retail_sales.buyer_contact) AS contact, count(*) AS sales,"
                + " sum(" + OpenCredit.owed(SALE) + ") AS owed, sum(" + OpenCredit.fee(SALE) + ") AS fee,"
                + " sum(CASE WHEN retail_sales.due_date < :today THEN " + OpenCredit.owed(SALE)
                + " ELSE 0 END) AS late, min(retail_sales.due_date) AS due"
                + " FROM retail_sales LEFT JOIN retail_customers cu ON cu.tenant_id = retail_sales.tenant_id"
                + " AND cu.id = retail_sales.customer_id WHERE " + OpenCredit.open(SALE));
        params.put("today", Date.valueOf(spec.today()));
        params.put("soon", Date.valueOf(spec.today().plusDays(spec.soonDays())));
        SalesRepository.appendFilters(
                sql,
                params,
                spec.branchIds(),
                null,
                null,
                null,
                null,
                null,
                spec.buyer(),
                null,
                null,
                null,
                spec.sellerId(),
                null);
        return sql.append(" GROUP BY 1), p AS (SELECT b.*, CASE WHEN b.due < :today THEN 'late'"
                        + " WHEN b.due <= :soon THEN 'soon' ELSE 'later' END AS part FROM b)")
                .toString();
    }

    /** The parts that hold somebody: late, soon and later. */
    Map<String, PartRow> parts(Spec spec) {
        Map<String, Object> params = new LinkedHashMap<>();
        Map<String, PartRow> out = new HashMap<>();
        jdbc.sql(buyers(spec, params)
                        + " SELECT part, count(*) AS buyers, sum(sales) AS sales, sum(owed) AS owed, sum(late) AS late"
                        + " FROM p GROUP BY part")
                .params(params)
                .query((rs, n) -> Map.entry(
                        rs.getString("part"),
                        new PartRow(
                                new Part(rs.getLong("buyers"), rs.getLong("sales"), rs.getLong("owed")),
                                rs.getLong("late"))))
                .list()
                .forEach(e -> out.put(e.getKey(), e.getValue()));
        return out;
    }

    /** The buyers of one part, or of all: the earliest due date first, those with none last. */
    List<Buyer> page(Spec spec, String part, int offset, int limit) {
        Map<String, Object> params = new LinkedHashMap<>();
        String sql = buyers(spec, params) + " SELECT p.*, p.due - CAST(:today AS date) AS days_left FROM p";
        if (part != null) {
            sql += " WHERE p.part = :part";
            params.put("part", part);
        }
        params.put("offset", offset);
        params.put("limit", limit);
        return jdbc.sql(sql + " ORDER BY p.due NULLS LAST, p.owed DESC, p.grp OFFSET :offset LIMIT :limit")
                .params(params)
                .query((rs, n) -> new Buyer(
                        rs.getString("grp"),
                        rs.getObject("customer_id", UUID.class),
                        rs.getString("name"),
                        rs.getString("contact"),
                        rs.getLong("sales"),
                        rs.getLong("owed"),
                        rs.getLong("late"),
                        rs.getLong("fee") == 0 ? null : rs.getLong("fee"),
                        rs.getObject("due", LocalDate.class),
                        rs.getObject("days_left", Integer.class)))
                .list();
    }
}
