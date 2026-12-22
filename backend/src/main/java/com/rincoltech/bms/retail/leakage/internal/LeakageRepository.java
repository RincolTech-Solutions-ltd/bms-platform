package com.rincoltech.bms.retail.leakage.internal;

import java.math.BigDecimal;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * The read-only SQL of Where money is leaking (issue #1152, ADR-195): one aggregate per check, over the last 4 weeks
 * ({@code recent}) and the 8 weeks before them ({@code base}), per branch where the record has one. Every statement names
 * the bound tenant itself ({@code tenant_id = current_setting('app.tenant_id')::uuid}) on top of row-level security, is
 * bounded by the 12 week window (counts and stock going below zero look back 12 weeks too), and leaves out imported history
 * ({@code historical}), which no member of staff did in this system. The two exceptions are what is owed now: {@link
 * #overdue} and {@link #overLimit} count imported credit sales too, because an imported debt is still money the business
 * is owed. The stock checks {@link #countShorts} and {@link #belowZero} read every count and movement too, as the balance
 * after each movement is worked back from today's through every later one. The rules live in {@link LeakageRules}.
 */
@Repository
class LeakageRepository {

    private static final String TENANT = "current_setting('app.tenant_id')::uuid";

    private final JdbcClient jdbc;

    LeakageRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The windows: recent is {@code recentFrom..to}, base is {@code baseFrom..recentFrom-1}; branches null is all. */
    record Window(LocalDate baseFrom, LocalDate recentFrom, LocalDate to, List<UUID> branches) {

        LocalDate baseTo() {
            return recentFrom.minusDays(1);
        }
    }

    private static Map<String, Object> params(Window w) {
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("bf", Date.valueOf(w.baseFrom()));
        p.put("rf", Date.valueOf(w.recentFrom()));
        p.put("to", Date.valueOf(w.to()));
        if (w.branches() != null) {
            p.put("branches", w.branches());
        }
        return p;
    }

    private static String branch(Window w, String column) {
        return w.branches() == null ? "" : " AND " + column + " IN (:branches)";
    }

    private JdbcClient.StatementSpec sql(String sql, Window w) {
        return jdbc.sql(sql).params(params(w));
    }

    /**
     * For a {@code timestamptz} column: the window as instants, {@code :bfAt} the start of its first day and
     * {@code :toAt} the start of the day after its last, both in the business's time zone, so a day ends at midnight
     * there and not at the database session's midnight.
     */
    private JdbcClient.StatementSpec sql(String sql, Window w, ZoneId zone) {
        return sql(sql, w)
                .param("bfAt", Timestamp.from(w.baseFrom().atStartOfDay(zone).toInstant()))
                .param(
                        "toAt",
                        Timestamp.from(w.to().plusDays(1).atStartOfDay(zone).toInstant()));
    }

    /** The names a sentence shows: every branch and staff user of the business, by id. */
    Map<UUID, String> branchNames() {
        Map<UUID, String> out = new LinkedHashMap<>();
        jdbc.sql("SELECT id, name FROM branches WHERE tenant_id = " + TENANT)
                .query((rs, n) -> out.put(rs.getObject("id", UUID.class), rs.getString("name")))
                .list();
        return out;
    }

    Map<UUID, String> staffNames() {
        Map<UUID, String> out = new LinkedHashMap<>();
        jdbc.sql("SELECT id, full_name FROM users WHERE kind = 'staff' AND tenant_id = " + TENANT)
                .query((rs, n) -> out.put(rs.getObject("id", UUID.class), rs.getString("full_name")))
                .list();
        return out;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Sales of each shop: the measure every other figure is set against.

    record ShopSales(UUID branchId, long recent, long base) {}

    List<ShopSales> shopSales(Window w) {
        return sql(
                        "SELECT s.branch_id,"
                                + " coalesce(sum(s.total_minor) FILTER (WHERE s.sale_date >= :rf), 0) AS recent,"
                                + " coalesce(sum(s.total_minor) FILTER (WHERE s.sale_date < :rf), 0) AS base"
                                + " FROM retail_sales s WHERE s.tenant_id = " + TENANT
                                + " AND s.status = 'completed' AND NOT s.historical"
                                + " AND s.sale_date >= :bf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id")
                                + " GROUP BY s.branch_id",
                        w)
                .query((rs, n) ->
                        new ShopSales(rs.getObject("branch_id", UUID.class), rs.getLong("recent"), rs.getLong("base")))
                .list();
    }

    // ------------------------------------------------------------------------------------------------------------
    // Expenses (not voided): per category, then the entries far above their category's usual size,
    // then the small ones.

    record ExpenseCategory(
            UUID branchId, UUID categoryId, String category, long recent, long base, int recentCount, int baseCount) {}

    List<ExpenseCategory> expenseCategories(Window w) {
        return sql(
                        "SELECT e.branch_id, e.category_id, max(e.category_name) AS category,"
                                + " coalesce(sum(e.amount_minor) FILTER (WHERE e.business_date >= :rf), 0) AS"
                                + " recent, coalesce(sum(e.amount_minor) FILTER (WHERE e.business_date < :rf), 0)"
                                + " AS base, count(*) FILTER (WHERE e.business_date >= :rf) AS recent_count,"
                                + " count(*) FILTER (WHERE e.business_date < :rf) AS base_count FROM"
                                + " retail_expenses e WHERE e.tenant_id = " + TENANT
                                + " AND e.voided_at IS NULL AND NOT e.historical"
                                + " AND e.business_date >= :bf AND e.business_date <= :to"
                                + branch(w, "e.branch_id")
                                + " GROUP BY e.branch_id, e.category_id",
                        w)
                .query((rs, n) -> new ExpenseCategory(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("category_id", UUID.class),
                        rs.getString("category"),
                        rs.getLong("recent"),
                        rs.getLong("base"),
                        rs.getInt("recent_count"),
                        rs.getInt("base_count")))
                .list();
    }

    /** The usual size of a category's expense at a shop: the median of the base weeks, with how many it was taken from. */
    private static final String MEDIANS = "WITH med AS (SELECT b.branch_id, b.category_id,"
            + " percentile_cont(0.5) WITHIN GROUP (ORDER BY b.amount_minor) AS median, count(*) AS n"
            + " FROM retail_expenses b WHERE b.tenant_id = " + TENANT
            + " AND b.voided_at IS NULL AND NOT b.historical AND b.business_date >= :bf AND"
            + " b.business_date < :rf GROUP BY b.branch_id, b.category_id)";

    record LargeExpense(
            UUID branchId, String category, String item, long amount, LocalDate day, long median, int medianOf) {}

    List<LargeExpense> largeExpenses(Window w, int times, int fewest) {
        return sql(
                        MEDIANS
                                + " SELECT e.branch_id, e.category_name, e.item_name, e.amount_minor,"
                                + " e.business_date, round(med.median)::bigint AS median, med.n FROM"
                                + " retail_expenses e JOIN med ON med.branch_id = e.branch_id AND med.category_id"
                                + " = e.category_id WHERE e.tenant_id = " + TENANT
                                + " AND e.voided_at IS NULL AND NOT e.historical"
                                + " AND e.business_date >= :rf AND e.business_date <= :to"
                                + " AND med.n >= :fewest AND e.amount_minor > :times * med.median"
                                + branch(w, "e.branch_id")
                                + " ORDER BY e.amount_minor DESC LIMIT 50",
                        w)
                .param("times", times)
                .param("fewest", fewest)
                .query((rs, n) -> new LargeExpense(
                        rs.getObject("branch_id", UUID.class),
                        rs.getString("category_name"),
                        rs.getString("item_name"),
                        rs.getLong("amount_minor"),
                        rs.getDate("business_date").toLocalDate(),
                        rs.getLong("median"),
                        rs.getInt("n")))
                .list();
    }

    /** Expenses at or below the category's usual size, counted per category and window. */
    record SmallExpenses(
            UUID branchId,
            String category,
            long median,
            int recentCount,
            long recentSum,
            int baseCount,
            long baseSum) {}

    List<SmallExpenses> smallExpenses(Window w) {
        return sql(
                        MEDIANS + " SELECT e.branch_id, max(e.category_name) AS category,"
                                + " round(max(med.median))::bigint AS median, count(*) FILTER (WHERE"
                                + " e.business_date >= :rf) AS recent_count, coalesce(sum(e.amount_minor)"
                                + " FILTER (WHERE e.business_date >= :rf), 0) AS recent_sum, count(*) FILTER"
                                + " (WHERE e.business_date < :rf) AS base_count, coalesce(sum(e.amount_minor)"
                                + " FILTER (WHERE e.business_date < :rf), 0) AS base_sum FROM retail_expenses"
                                + " e JOIN med ON med.branch_id = e.branch_id AND med.category_id ="
                                + " e.category_id WHERE e.tenant_id = " + TENANT
                                + " AND e.voided_at IS NULL AND NOT e.historical"
                                + " AND e.business_date >= :bf AND e.business_date <= :to"
                                + " AND e.amount_minor <= med.median"
                                + branch(w, "e.branch_id")
                                + " GROUP BY e.branch_id, e.category_id",
                        w)
                .query((rs, n) -> new SmallExpenses(
                        rs.getObject("branch_id", UUID.class),
                        rs.getString("category"),
                        rs.getLong("median"),
                        rs.getInt("recent_count"),
                        rs.getLong("recent_sum"),
                        rs.getInt("base_count"),
                        rs.getLong("base_sum")))
                .list();
    }

    // ------------------------------------------------------------------------------------------------------------
    // Sellers: what each person who made sales at a shop sold, gave off and voided, in both windows.
    // A void of a sale
    // that
    // an edit replaced is the edit, not a void; a late void is one made more than :late minutes after
    // the sale.

    record SellerFigures(UUID branchId, UUID userId, Window2 recent, Window2 base) {}

    /** One window of one seller. */
    record Window2(
            int sales,
            long salesMinor,
            long costMinor,
            int days,
            int discounts,
            long discountMinor,
            int lateVoids,
            long lateVoidMinor,
            int returns,
            long returnMinor) {}

    List<SellerFigures> sellers(Window w, int lateMinutes) {
        String sql = "WITH sold AS (SELECT s.branch_id, s.created_by AS user_id, (s.sale_date >= :rf) AS"
                + " recent, count(*) AS sales, sum(s.total_minor) AS sales_minor,"
                + " sum(s.cost_total_minor) AS cost_minor, count(DISTINCT s.sale_date) AS days FROM"
                + " retail_sales s WHERE s.tenant_id = " + TENANT
                + " AND s.status = 'completed' AND NOT s.historical AND s.sale_date >= :bf AND"
                + " s.sale_date <= :to"
                + branch(w, "s.branch_id")
                + " GROUP BY 1, 2, 3), given AS (SELECT s.branch_id, s.created_by AS user_id,"
                + " (s.sale_date >= :rf) AS recent, count(*) AS n,"
                + " sum(round((l.resolved_unit_price_minor - coalesce(l.sale_unit_price_minor,"
                + " l.unit_price_minor)) * coalesce(l.sale_qty, l.qty)))::bigint AS minor FROM"
                + " retail_sale_lines l JOIN retail_sales s ON s.tenant_id = l.tenant_id AND s.id ="
                + " l.sale_id WHERE l.tenant_id = " + TENANT
                + " AND s.status = 'completed' AND NOT s.historical AND s.sale_date >= :bf AND"
                + " s.sale_date <= :to AND l.price_source = 'override' AND l.resolved_unit_price_minor"
                + " > coalesce(l.sale_unit_price_minor, l.unit_price_minor)"
                + branch(w, "s.branch_id")
                + " GROUP BY 1, 2, 3), voided AS (SELECT s.branch_id, s.created_by AS user_id,"
                + " (s.sale_date >= :rf) AS recent, count(*) AS n, sum(s.total_minor) AS minor FROM"
                + " retail_sales s WHERE s.tenant_id = " + TENANT
                + " AND s.status = 'voided' AND NOT s.historical AND s.sale_date >= :bf AND"
                + " s.sale_date <= :to AND s.voided_at > s.created_at + make_interval(mins => :late)"
                + " AND NOT EXISTS (SELECT 1 FROM retail_sales r WHERE r.tenant_id = s.tenant_id AND"
                + " r.replaces_sale_id = s.id)"
                + branch(w, "s.branch_id")
                + " GROUP BY 1, 2, 3), returned AS (SELECT s.branch_id, s.created_by AS user_id,"
                + " (r.returned_on >= :rf) AS recent, count(*) AS n, sum(r.total_minor) AS minor FROM"
                + " retail_sale_returns r JOIN retail_sales s ON s.tenant_id = r.tenant_id AND s.id ="
                + " r.sale_id WHERE r.tenant_id = " + TENANT
                + " AND r.status = 'completed' AND NOT s.historical AND r.returned_on >= :bf AND"
                + " r.returned_on <= :to"
                + branch(w, "s.branch_id")
                + " GROUP BY 1, 2, 3), keys AS (SELECT branch_id, user_id, recent FROM sold UNION"
                + " SELECT branch_id, user_id, recent FROM voided UNION SELECT branch_id, user_id,"
                + " recent FROM returned) SELECT k.branch_id, k.user_id, k.recent,"
                + " coalesce(sold.sales, 0) AS sales, coalesce(sold.sales_minor, 0) AS sales_minor,"
                + " coalesce(sold.cost_minor, 0) AS cost_minor, coalesce(sold.days, 0) AS days,"
                + " coalesce(given.n, 0) AS discounts, coalesce(given.minor, 0) AS discount_minor,"
                + " coalesce(voided.n, 0) AS late_voids, coalesce(voided.minor, 0) AS late_void_minor,"
                + " coalesce(returned.n, 0) AS returns, coalesce(returned.minor, 0) AS return_minor"
                + " FROM keys k LEFT JOIN sold USING (branch_id, user_id, recent) LEFT JOIN given"
                + " USING (branch_id, user_id, recent) LEFT JOIN voided USING (branch_id, user_id,"
                + " recent) LEFT JOIN returned USING (branch_id, user_id, recent)";
        record Row(UUID branchId, UUID userId, boolean recent, Window2 figures) {}
        List<Row> rows = sql(sql, w)
                .param("late", lateMinutes)
                .query((rs, n) -> new Row(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("user_id", UUID.class),
                        rs.getBoolean("recent"),
                        new Window2(
                                rs.getInt("sales"),
                                rs.getLong("sales_minor"),
                                rs.getLong("cost_minor"),
                                rs.getInt("days"),
                                rs.getInt("discounts"),
                                rs.getLong("discount_minor"),
                                rs.getInt("late_voids"),
                                rs.getLong("late_void_minor"),
                                rs.getInt("returns"),
                                rs.getLong("return_minor"))))
                .list();
        Map<List<UUID>, Window2[]> by = new LinkedHashMap<>();
        for (Row r : rows) {
            Window2[] pair = by.computeIfAbsent(List.of(r.branchId(), r.userId()), k -> new Window2[2]);
            pair[r.recent() ? 0 : 1] = r.figures();
        }
        Window2 none = new Window2(0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        return by.entrySet().stream()
                .map(e -> new SellerFigures(
                        e.getKey().get(0),
                        e.getKey().get(1),
                        e.getValue()[0] == null ? none : e.getValue()[0],
                        e.getValue()[1] == null ? none : e.getValue()[1]))
                .toList();
    }

    /** A day of a shop whose banking came short of what was expected, by how much, in the whole 12 weeks. */
    record ShortDay(UUID branchId, LocalDate day, long shortMinor) {}

    List<ShortDay> bankedDays(Window w) {
        return sql(
                        "SELECT k.branch_id, k.business_date, sum(k.expected_minor - k.amount_minor) AS"
                                + " short_minor FROM retail_cash_bankings k WHERE k.tenant_id = " + TENANT
                                + " AND k.voided_at IS NULL AND NOT k.historical"
                                + " AND k.business_date >= :bf AND k.business_date <= :to"
                                + branch(w, "k.branch_id")
                                + " GROUP BY k.branch_id, k.business_date",
                        w)
                .query((rs, n) -> new ShortDay(
                        rs.getObject("branch_id", UUID.class),
                        rs.getDate("business_date").toLocalDate(),
                        rs.getLong("short_minor")))
                .list();
    }

    /** The days each person made a sale at each shop, in the whole 12 weeks. */
    record SellerDay(UUID branchId, UUID userId, LocalDate day) {}

    List<SellerDay> sellerDays(Window w) {
        return sql(
                        "SELECT DISTINCT s.branch_id, s.created_by, s.sale_date"
                                + " FROM retail_sales s WHERE s.tenant_id = " + TENANT
                                + " AND s.status = 'completed' AND NOT s.historical"
                                + " AND s.sale_date >= :bf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id"),
                        w)
                .query((rs, n) -> new SellerDay(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("created_by", UUID.class),
                        rs.getDate("sale_date").toLocalDate()))
                .list();
    }

    // ------------------------------------------------------------------------------------------------------------
    // Stock: own use and damage at cost (an undone entry left out), the counts short, the items that
    // went below zero.

    record Usage(UUID branchId, String kind, long recent, long base) {}

    List<Usage> usage(Window w) {
        return sql(
                        "SELECT u.branch_id, u.kind, coalesce(sum(u.cost_total_minor) FILTER (WHERE"
                                + " u.occurred_on >= :rf), 0) AS recent, coalesce(sum(u.cost_total_minor) FILTER"
                                + " (WHERE u.occurred_on < :rf), 0) AS base FROM retail_usage_reports u WHERE"
                                + " u.tenant_id = " + TENANT
                                + " AND NOT u.historical AND u.occurred_on >= :bf AND u.occurred_on <= :to AND NOT"
                                + " EXISTS (SELECT 1 FROM retail_usage_undos d WHERE d.tenant_id = u.tenant_id AND"
                                + " d.report_id = u.id)"
                                + branch(w, "u.branch_id")
                                + " GROUP BY u.branch_id, u.kind",
                        w)
                .query((rs, n) -> new Usage(
                        rs.getObject("branch_id", UUID.class),
                        rs.getString("kind"),
                        rs.getLong("recent"),
                        rs.getLong("base")))
                .list();
    }

    record CountShort(
            UUID branchId, UUID productId, String item, String unit, int counts, BigDecimal qty, long valueMinor) {}

    /**
     * Items counted short in at least {@code fewest} committed counts of the 12 weeks, at the cost the count used; the
     * days are the business's, in {@code zone}.
     */
    List<CountShort> countShorts(Window w, ZoneId zone, int fewest) {
        return sql(
                        "SELECT t.branch_id, l.product_id, max(p.description) AS item, max(un.name) AS unit,"
                                + " count(DISTINCT t.id) AS counts, sum(-l.committed_variance_qty) AS qty,"
                                + " round(sum(-l.committed_variance_qty * coalesce(l.unit_cost_minor, p.cost_minor,"
                                + " 0)))::bigint AS value_minor"
                                + " FROM retail_stocktake_lines l"
                                + " JOIN retail_stocktakes t ON t.tenant_id = l.tenant_id AND t.id = l.stocktake_id"
                                + " JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id"
                                + " LEFT JOIN retail_units un ON un.tenant_id = p.tenant_id AND un.id = p.unit_id"
                                + " WHERE l.tenant_id = " + TENANT
                                + " AND t.status = 'committed' AND l.committed_variance_qty < 0"
                                + " AND t.committed_at >= :bfAt AND t.committed_at < :toAt"
                                + branch(w, "t.branch_id")
                                + " GROUP BY t.branch_id, l.product_id"
                                + " HAVING count(DISTINCT t.id) >= :fewest"
                                + " ORDER BY value_minor DESC LIMIT 50",
                        w,
                        zone)
                .param("fewest", fewest)
                .query((rs, n) -> new CountShort(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("product_id", UUID.class),
                        rs.getString("item"),
                        rs.getString("unit"),
                        rs.getInt("counts"),
                        rs.getBigDecimal("qty"),
                        rs.getLong("value_minor")))
                .list();
    }

    record BelowZero(
            UUID branchId, UUID productId, String item, String unit, int times, BigDecimal deepest, long cost) {}

    /**
     * Items whose balance at a shop went from zero or more to below zero at least {@code fewest} times in the 12 weeks. The
     * balance after each movement of the window is the balance now less every later movement, so the history before the
     * window is never read. The days are the business's, in {@code zone}.
     */
    List<BelowZero> belowZero(Window w, ZoneId zone, int fewest) {
        return sql(
                        "WITH m AS (SELECT m.branch_id, m.product_id, m.qty, b.qty - coalesce(sum(m.qty) OVER"
                                + " (PARTITION BY m.branch_id, m.product_id ORDER BY m.occurred_at DESC, m.id DESC"
                                + " ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS after FROM"
                                + " retail_stock_movements m JOIN retail_stock_balances b ON b.tenant_id ="
                                + " m.tenant_id AND b.branch_id = m.branch_id AND b.product_id = m.product_id"
                                + " WHERE m.tenant_id = " + TENANT
                                + " AND m.occurred_at >= :bfAt AND m.occurred_at < :toAt"
                                + branch(w, "m.branch_id")
                                + ") SELECT m.branch_id, m.product_id, max(p.description) AS item, max(un.name) AS"
                                + " unit, count(*) FILTER (WHERE m.after < 0 AND m.after - m.qty >= 0) AS times,"
                                + " -min(m.after) AS deepest, max(p.cost_minor) AS cost FROM m JOIN"
                                + " retail_products p ON p.tenant_id = " + TENANT
                                + " AND p.id = m.product_id"
                                + " LEFT JOIN retail_units un ON un.tenant_id = p.tenant_id AND un.id = p.unit_id"
                                + " GROUP BY m.branch_id, m.product_id"
                                + " HAVING count(*) FILTER (WHERE m.after < 0 AND m.after - m.qty >= 0) >= :fewest"
                                + " ORDER BY times DESC LIMIT 50",
                        w,
                        zone)
                .param("fewest", fewest)
                .query((rs, n) -> new BelowZero(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("product_id", UUID.class),
                        rs.getString("item"),
                        rs.getString("unit"),
                        rs.getInt("times"),
                        rs.getBigDecimal("deepest"),
                        rs.getLong("cost")))
                .list();
    }

    // ------------------------------------------------------------------------------------------------------------
    // Credit: what is overdue now, the credit given and collected in both windows, and the buyers
    // over their limit.

    /** @param buyers how many different buyers owe it, by account or, without one, by name as credit control counts them */
    record Overdue(UUID branchId, int sales, long overdue, long over30, int buyers) {}

    /** Credit sales past their due date and not fully paid, imported ones included: an imported debt is still owed. */
    List<Overdue> overdue(Window w) {
        return sql(
                        "SELECT s.branch_id, count(*) AS sales, sum(s.total_minor - s.paid_minor) AS overdue,"
                                + " coalesce(sum(s.total_minor - s.paid_minor) FILTER (WHERE s.due_date < CAST(:to"
                                + " AS date) - 30), 0) AS over30,"
                                + " count(DISTINCT coalesce(s.customer_id::text, 'n:' || lower(btrim(s.buyer_name))))"
                                + " AS buyers FROM retail_sales s WHERE s.tenant_id = " + TENANT
                                + " AND s.payment_method = 'credit' AND s.status = 'completed'"
                                + " AND s.total_minor > s.paid_minor AND s.due_date < :to"
                                + branch(w, "s.branch_id")
                                + " GROUP BY s.branch_id",
                        w)
                .query((rs, n) -> new Overdue(
                        rs.getObject("branch_id", UUID.class),
                        rs.getInt("sales"),
                        rs.getLong("overdue"),
                        rs.getLong("over30"),
                        rs.getInt("buyers")))
                .list();
    }

    record CreditFlow(UUID branchId, long givenRecent, long givenBase, long collectedRecent, long collectedBase) {}

    List<CreditFlow> creditFlow(Window w) {
        String given = "SELECT s.branch_id,"
                + " coalesce(sum(s.total_minor) FILTER (WHERE s.sale_date >= :rf), 0) AS given_recent,"
                + " coalesce(sum(s.total_minor) FILTER (WHERE s.sale_date < :rf), 0) AS given_base,"
                + " 0::bigint AS collected_recent, 0::bigint AS collected_base"
                + " FROM retail_sales s WHERE s.tenant_id = " + TENANT
                + " AND s.payment_method = 'credit' AND s.status = 'completed' AND NOT s.historical"
                + " AND s.sale_date >= :bf AND s.sale_date <= :to"
                + branch(w, "s.branch_id")
                + " GROUP BY s.branch_id";
        String collected = "SELECT s.branch_id, 0::bigint, 0::bigint, coalesce(sum(p.amount_minor)"
                + " FILTER (WHERE p.paid_on >= :rf), 0), coalesce(sum(p.amount_minor) FILTER (WHERE"
                + " p.paid_on < :rf), 0) FROM retail_sale_payments p JOIN retail_sales s ON s.tenant_id ="
                + " p.tenant_id AND s.id = p.sale_id WHERE p.tenant_id = " + TENANT
                + " AND s.payment_method = 'credit' AND NOT p.historical"
                + " AND p.paid_on >= :bf AND p.paid_on <= :to"
                + branch(w, "s.branch_id")
                + " GROUP BY s.branch_id";
        return sql(
                        "SELECT branch_id, sum(given_recent) AS gr, sum(given_base) AS gb,"
                                + " sum(collected_recent) AS cr,"
                                + " sum(collected_base)"
                                + " AS cb"
                                + " FROM"
                                + " (" + given + " UNION ALL " + collected + ") f"
                                + " GROUP BY branch_id",
                        w)
                .query((rs, n) -> new CreditFlow(
                        rs.getObject("branch_id", UUID.class),
                        rs.getLong("gr"),
                        rs.getLong("gb"),
                        rs.getLong("cr"),
                        rs.getLong("cb")))
                .list();
    }

    record OverLimit(int buyers, long overMinor) {}

    /**
     * Credit buyers who owe more than their limit, over the whole business: how many and by how much in all. What they
     * owe counts imported credit sales too, as {@link #overdue} does.
     */
    OverLimit overLimit() {
        return jdbc.sql("SELECT count(*) AS buyers, coalesce(sum(owed - limit_minor), 0) AS over_minor FROM ("
                        + " SELECT c.id, c.credit_limit_minor AS limit_minor, sum(s.total_minor -"
                        + " s.paid_minor) AS owed FROM retail_customers c JOIN retail_sales s ON"
                        + " s.tenant_id = c.tenant_id AND s.customer_id = c.id WHERE c.tenant_id"
                        + " = " + TENANT
                        + " AND c.credit_limit_minor > 0 AND s.payment_method = 'credit' AND s.status ="
                        + " 'completed' AND s.total_minor > s.paid_minor GROUP BY c.id,"
                        + " c.credit_limit_minor) o WHERE owed > limit_minor")
                .query((rs, n) -> new OverLimit(rs.getInt("buyers"), rs.getLong("over_minor")))
                .single();
    }

    // ------------------------------------------------------------------------------------------------------------
    // Prices: what was sold below cost or below the minimum profit in the recent weeks, per item and
    // shop.

    record BelowFloor(
            UUID branchId, String item, String unit, BigDecimal qty, long belowCostMinor, long belowFloorMinor) {}

    List<BelowFloor> belowFloor(Window w) {
        return sql(
                        "WITH x AS (SELECT s.branch_id, l.product_id, sum(l.line_total_minor) AS total,"
                                + " sum(l.line_cost_minor) AS cost, sum(l.qty) AS base_qty"
                                + " FROM retail_sale_lines l JOIN retail_sales s ON s.tenant_id = l.tenant_id"
                                + " AND s.id = l.sale_id"
                                + " WHERE l.tenant_id = " + TENANT
                                + " AND s.status = 'completed' AND NOT s.historical"
                                + " AND s.sale_date >= :rf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id")
                                + " GROUP BY s.branch_id, l.product_id) SELECT x.branch_id, p.description AS item,"
                                + " un.name AS unit, x.base_qty AS qty, greatest(x.cost - x.total, 0) AS"
                                + " below_cost, greatest(round(x.base_qty *"
                                + " coalesce(bms_retail_profit_floor(round(x.cost / NULLIF(x.base_qty, 0))::bigint,"
                                + " x.product_id, NULL::uuid), round(x.cost / NULLIF(x.base_qty, 0))::bigint)) - x.total,"
                                + " 0)::bigint AS below_floor FROM x JOIN retail_products p ON"
                                + " p.tenant_id = " + TENANT
                                + " AND p.id = x.product_id LEFT JOIN retail_units un ON un.tenant_id ="
                                + " p.tenant_id AND un.id = p.unit_id WHERE x.base_qty > 0 AND x.total <"
                                + " round(x.base_qty * coalesce(bms_retail_profit_floor(round(x.cost /"
                                + " NULLIF(x.base_qty, 0))::bigint, x.product_id, NULL::uuid), round(x.cost /"
                                + " NULLIF(x.base_qty, 0))::bigint)) ORDER BY below_floor DESC LIMIT 100",
                        w)
                .query((rs, n) -> new BelowFloor(
                        rs.getObject("branch_id", UUID.class),
                        rs.getString("item"),
                        rs.getString("unit"),
                        rs.getBigDecimal("qty"),
                        rs.getLong("below_cost"),
                        rs.getLong("below_floor")))
                .list();
    }

    /** What each item sold in base units in the recent weeks, over the shops of the window. */
    Map<UUID, BigDecimal> recentQty(Window w) {
        Map<UUID, BigDecimal> out = new LinkedHashMap<>();
        sql(
                        "SELECT l.product_id, sum(l.qty) AS qty FROM retail_sale_lines l JOIN retail_sales s"
                                + " ON s.tenant_id = l.tenant_id AND s.id = l.sale_id WHERE l.tenant_id = " + TENANT
                                + " AND s.status = 'completed' AND NOT s.historical"
                                + " AND s.sale_date >= :rf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id")
                                + " GROUP BY l.product_id",
                        w)
                .query((rs, n) -> out.put(rs.getObject("product_id", UUID.class), rs.getBigDecimal("qty")))
                .list();
        return out;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Explain this (ADR-195): the profit of a period and of the period before, as Business evaluation
    // counts it (sales
    // less the cost the items had when sold, imported history included), with what sits beside it.

    /** One period's figures: profit from sales is {@code salesMinor - costMinor}. */
    record ProfitPeriod(
            long salesMinor,
            long costMinor,
            int sales,
            long expensesMinor,
            long usageMinor,
            long creditSoldMinor,
            long creditCollectedMinor) {

        static final ProfitPeriod NONE = new ProfitPeriod(0, 0, 0, 0, 0, 0, 0);

        long profitMinor() {
            return salesMinor - costMinor;
        }
    }

    /** The figures of {@code from..to} over the branches (null is all). */
    ProfitPeriod profitPeriod(LocalDate from, LocalDate to, List<UUID> branches) {
        Window w = new Window(from, from, to, branches);
        String sales = " FROM retail_sales s WHERE s.tenant_id = " + TENANT
                + " AND s.status = 'completed' AND s.sale_date >= :bf AND s.sale_date <= :to"
                + branch(w, "s.branch_id");
        return sql(
                        "SELECT (SELECT coalesce(sum(s.total_minor), 0)" + sales + ") AS sales_minor,"
                                + " (SELECT coalesce(sum(s.cost_total_minor), 0)" + sales + ") AS cost_minor,"
                                + " (SELECT count(*)" + sales + ") AS sales,"
                                + " (SELECT coalesce(sum(s.total_minor), 0)" + sales
                                + " AND s.payment_method = 'credit') AS credit_sold, (SELECT"
                                + " coalesce(sum(e.amount_minor), 0) FROM retail_expenses e WHERE e.tenant_id = "
                                + TENANT
                                + " AND e.voided_at IS NULL AND e.business_date >= :bf AND e.business_date <= :to"
                                + branch(w, "e.branch_id") + ") AS expenses,"
                                + " (SELECT coalesce(sum(u.cost_total_minor), 0) FROM retail_usage_reports u"
                                + " WHERE u.tenant_id = " + TENANT
                                + " AND u.occurred_on >= :bf AND u.occurred_on <= :to AND NOT EXISTS (SELECT 1"
                                + " FROM retail_usage_undos d WHERE d.tenant_id = u.tenant_id AND d.report_id ="
                                + " u.id)" + branch(w, "u.branch_id") + ") AS usage_minor,"
                                + " (SELECT"
                                + " coalesce(sum(p.amount_minor),"
                                + " 0) FROM"
                                + " retail_sale_payments p"
                                + " JOIN retail_sales s ON"
                                + " s.tenant_id ="
                                + " p.tenant_id AND s.id ="
                                + " p.sale_id WHERE"
                                + " p.tenant_id ="
                                + " " + TENANT
                                + " AND s.payment_method = 'credit' AND p.paid_on >= :bf AND p.paid_on <= :to"
                                + branch(w, "s.branch_id") + ") AS collected",
                        w)
                .query((rs, n) -> new ProfitPeriod(
                        rs.getLong("sales_minor"),
                        rs.getLong("cost_minor"),
                        rs.getInt("sales"),
                        rs.getLong("expenses"),
                        rs.getLong("usage_minor"),
                        rs.getLong("credit_sold"),
                        rs.getLong("collected")))
                .single();
    }

    /** A category's profit from sales in the period ({@code now}) and the period before ({@code before}). */
    record CategoryProfit(String category, long now, long before) {}

    /** Per category over {@code w}: recent is the period, base the period before; at most the 50 that moved most. */
    List<CategoryProfit> categoryProfit(Window w) {
        String now = "coalesce(sum(l.line_total_minor - l.line_cost_minor) FILTER (WHERE s.sale_date >= :rf)," + " 0)";
        String before = "coalesce(sum(l.line_total_minor - l.line_cost_minor) FILTER (WHERE s.sale_date < :rf), 0)";
        return sql(
                        "SELECT max(c.name) AS category, " + now + " AS now_minor, " + before
                                + " AS before_minor"
                                + " FROM retail_sale_lines l JOIN retail_sales s ON s.tenant_id = l.tenant_id"
                                + " AND s.id = l.sale_id"
                                + " JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id"
                                + " JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id"
                                + " WHERE l.tenant_id = " + TENANT
                                + " AND s.status = 'completed' AND s.sale_date >= :bf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id")
                                + " GROUP BY c.id ORDER BY abs(" + now + " - " + before + ") DESC, 1 LIMIT 50",
                        w)
                .query((rs, n) -> new CategoryProfit(
                        rs.getString("category"), rs.getLong("now_minor"), rs.getLong("before_minor")))
                .list();
    }

    /** The Owner of the business, or null when none is named (ADR-064). */
    UUID owner() {
        return jdbc.sql("SELECT id FROM users WHERE is_owner AND status = 'active' AND tenant_id = " + TENANT)
                .query(UUID.class)
                .optional()
                .orElse(null);
    }

    /** The evening report's numbers while it is on (ADR-170), else none: the weekly note's WhatsApp goes only there. */
    List<String> eveningPhones() {
        return jdbc.sql("SELECT array_to_string(phones, ',') FROM retail_evening_settings WHERE enabled AND"
                        + " tenant_id = "
                        + TENANT)
                .query(String.class)
                .optional()
                .filter(s -> !s.isBlank())
                .map(s -> List.of(s.split(",")))
                .orElse(List.of());
    }
}
