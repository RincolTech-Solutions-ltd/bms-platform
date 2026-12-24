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

    /** An {@code owing} filter that starts so keeps the sales of the customers list: {@code buyers_all}, {@code buyers_late} and on. */
    static final String BUYERS = "buyers_";

    private final JdbcClient jdbc;

    CreditBuyersRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Whose debts are read; {@code sellerId} is the caller's own id when they see only their own sales. */
    record Spec(List<UUID> branchIds, Search.Query buyer, UUID sellerId, LocalDate today, int soonDays) {}

    /** One part of the buyers, and what of it is past its due date and due soon. */
    record PartRow(Part part, long lateMinor, long soonMinor) {}

    /**
     * Keeps the open sales of the buyers in one part (issue #1509): a late buyer with every sale they still owe, not only the late
     * ones. A {@code search} chooses the buyers and never their sales, so nobody seems to owe less than they do: whoever has one open
     * sale it finds is kept with all of them. {@code same} is the caller's own filters, the search left out, over which a buyer's
     * sales are told.
     */
    static void appendPart(
            StringBuilder sql,
            Map<String, Object> params,
            String owing,
            CharSequence same,
            Search.Query search,
            LocalDate today) {
        sql.append(" AND ").append(OpenCredit.open(SALE));
        if (search != null) {
            Search.Match match = search.match(SalesRepository.BUYER_SEARCH);
            sql.append(buyersOf(same + " AND " + match.where())).append(")");
            params.putAll(match.params());
        }
        String when = switch (owing.substring(BUYERS.length())) {
            case "all" -> null;
            case "late" -> "min(retail_sales.due_date) < :partToday";
            case "soon" -> "min(retail_sales.due_date) >= :partToday AND min(retail_sales.due_date) <= :partSoon";
            case "later" -> "coalesce(min(retail_sales.due_date) > :partSoon, true)";
            default -> throw new IllegalArgumentException("No such part of the buyers.");
        };
        if (when == null) {
            return;
        }
        sql.append(buyersOf(same)).append(" GROUP BY 1 HAVING ").append(when).append(")");
        if (when.contains(":partToday")) {
            params.put("partToday", Date.valueOf(today));
        }
        if (when.contains(":partSoon")) {
            params.put("partSoon", Date.valueOf(today.plusDays(CreditBuyersService.SOON_DAYS)));
        }
    }

    /** The start of "the buyer is one of those with such an open sale"; the caller closes the bracket. */
    private static String buyersOf(CharSequence such) {
        return " AND " + OpenCredit.buyer(SALE) + " IN (SELECT " + OpenCredit.buyer(SALE) + " FROM retail_sales WHERE "
                + OpenCredit.open(SALE) + such;
    }

    /** One row a buyer, {@code part} saying how near the earliest due date is. */
    private static String buyers(Spec spec, Map<String, Object> params) {
        StringBuilder sql = new StringBuilder("WITH b AS (SELECT " + OpenCredit.buyer(SALE) + " AS grp,"
                + " max(retail_sales.customer_id::text)::uuid AS customer_id,"
                + " coalesce(max(cu.name), min(retail_sales.buyer_name)) AS name,"
                + " max(retail_sales.buyer_contact) AS contact, count(*) AS sales,"
                + " sum(" + OpenCredit.owed(SALE) + ") AS owed, sum(" + OpenCredit.fee(SALE) + ") AS fee,"
                + " sum(CASE WHEN retail_sales.due_date < :today THEN " + OpenCredit.owed(SALE)
                + " ELSE 0 END) AS late, sum(CASE WHEN retail_sales.due_date BETWEEN :today AND :soon THEN "
                + OpenCredit.owed(SALE) + " ELSE 0 END) AS soon, min(retail_sales.due_date) AS due"
                + " FROM retail_sales LEFT JOIN retail_customers cu ON cu.tenant_id = retail_sales.tenant_id"
                + " AND cu.id = retail_sales.customer_id WHERE TRUE");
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
                BUYERS + "all",
                spec.today(),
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
                        + " SELECT part, count(*) AS buyers, sum(sales) AS sales, sum(owed) AS owed, sum(late) AS late,"
                        + " sum(soon) AS soon FROM p GROUP BY part")
                .params(params)
                .query((rs, n) -> Map.entry(
                        rs.getString("part"),
                        new PartRow(
                                new Part(rs.getLong("buyers"), rs.getLong("sales"), rs.getLong("owed")),
                                rs.getLong("late"),
                                rs.getLong("soon"))))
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
