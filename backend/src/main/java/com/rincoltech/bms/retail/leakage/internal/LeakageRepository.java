package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.retail.reports.NetSales;
import java.math.BigDecimal;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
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
    record Window2(int sales, long salesMinor, int days, int discounts, long discountMinor) {}

    /**
     * What each person sold, and the prices they changed on it themselves (issue #1382). A changed price is a person's only when the
     * record says so: the line names them, or it names nobody and the sale was typed as it stands. So a price that came with a
     * corrected sale, a quotation or a sale made without the internet counts for nobody.
     */
    List<SellerFigures> sellers(Window w) {
        String sql = "WITH sold AS (SELECT s.branch_id, s.created_by AS user_id, (s.sale_date >= :rf) AS"
                + " recent, count(*) AS sales, sum(s.total_minor) AS sales_minor,"
                + " count(DISTINCT s.sale_date) AS days FROM"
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
                + " AND (l.price_overridden_by = s.created_by OR (l.price_overridden_by IS NULL"
                + " AND s.replaces_sale_id IS NULL AND NOT s.recorded_offline AND NOT EXISTS (SELECT 1 FROM"
                + " retail_quotations q WHERE q.tenant_id = s.tenant_id AND q.converted_sale_id = s.id)))"
                + branch(w, "s.branch_id")
                + " GROUP BY 1, 2, 3) SELECT sold.branch_id, sold.user_id, sold.recent, sold.sales,"
                + " sold.sales_minor, sold.days, coalesce(given.n, 0) AS discounts,"
                + " coalesce(given.minor, 0) AS discount_minor"
                + " FROM sold LEFT JOIN given USING (branch_id, user_id, recent)";
        record Row(UUID branchId, UUID userId, boolean recent, Window2 figures) {}
        List<Row> rows = sql(sql, w)
                .query((rs, n) -> new Row(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("user_id", UUID.class),
                        rs.getBoolean("recent"),
                        new Window2(
                                rs.getInt("sales"),
                                rs.getLong("sales_minor"),
                                rs.getInt("days"),
                                rs.getInt("discounts"),
                                rs.getLong("discount_minor"))))
                .list();
        Map<List<UUID>, Window2[]> by = new LinkedHashMap<>();
        for (Row r : rows) {
            Window2[] pair = by.computeIfAbsent(List.of(r.branchId(), r.userId()), k -> new Window2[2]);
            pair[r.recent() ? 0 : 1] = r.figures();
        }
        Window2 none = new Window2(0, 0, 0, 0, 0);
        return by.entrySet().stream()
                .map(e -> new SellerFigures(
                        e.getKey().get(0),
                        e.getKey().get(1),
                        e.getValue()[0] == null ? none : e.getValue()[0],
                        e.getValue()[1] == null ? none : e.getValue()[1]))
                .toList();
    }

    /**
     * What one person did at a shop, counted for whoever the record names as doing it (issue #1382), never for whose sale it was.
     *
     * @param recent how many in the last 4 weeks, worth {@code recentMinor}
     * @param baseMinor what they came to in the 8 weeks before
     * @param baseDays the days of those 8 weeks the person recorded anything here: a sale, a cancel or a return
     * @param baseSpan the days from the first of them to the last 4 weeks
     * @param sales the latest sales cancelled, to open; none for returns
     */
    record Acts(
            UUID branchId,
            UUID userId,
            int recent,
            long recentMinor,
            long baseMinor,
            int baseDays,
            int baseSpan,
            List<ActSale> sales) {}

    /** A sale to open. */
    record ActSale(UUID id, String no) {}

    /**
     * Sales cancelled more than {@code lateMinutes} after they were made, by the person who cancelled them. An edit is no cancel. A cancel
     * that needed an approval counts for nobody: one person asked and another decided, and its time is the approval's.
     */
    List<Acts> lateVoids(Window w, ZoneId zone, int lateMinutes) {
        return acts(
                w,
                zone,
                "SELECT s.branch_id, s.voided_by AS user_id, (s.voided_at AT TIME ZONE :zone)::date AS day,"
                        + " s.total_minor AS minor, s.id AS sale_id, s.sale_no, s.voided_at AS at"
                        + " FROM retail_sales s WHERE s.tenant_id = " + TENANT
                        + " AND s.status = 'voided' AND s.voided_by IS NOT NULL AND NOT s.historical"
                        + " AND s.voided_at > s.created_at + make_interval(mins => " + lateMinutes + ")"
                        + " AND NOT EXISTS (SELECT 1 FROM retail_sales r WHERE r.tenant_id = s.tenant_id AND"
                        + " r.replaces_sale_id = s.id)"
                        + " AND NOT EXISTS (SELECT 1 FROM approval_requests a WHERE a.tenant_id = s.tenant_id"
                        + " AND a.subject_id = s.id AND a.action_type = 'retail_sale_void' AND a.status = 'approved')"
                        + branch(w, "s.branch_id"));
    }

    /** Goods taken back, by the person who recorded the return; one that needed an approval counts for nobody. */
    List<Acts> returns(Window w, ZoneId zone) {
        return acts(
                w,
                zone,
                "SELECT r.branch_id, r.created_by AS user_id, r.returned_on AS day, r.total_minor AS minor,"
                        + " NULL::uuid AS sale_id, NULL::text AS sale_no, r.created_at AS at"
                        + " FROM retail_sale_returns r WHERE r.tenant_id = " + TENANT
                        + " AND r.status = 'completed' AND r.approved_by IS NULL" + branch(w, "r.branch_id"));
    }

    /** The acts of {@code did} by person, beside the days each person recorded anything at the shop in the 8 weeks before. */
    private List<Acts> acts(Window w, ZoneId zone, String did) {
        String sql = "WITH did AS (" + did + "), per AS (SELECT d.branch_id, d.user_id,"
                + " count(*) FILTER (WHERE d.day >= :rf) AS n,"
                + " coalesce(sum(d.minor) FILTER (WHERE d.day >= :rf), 0) AS recent,"
                + " coalesce(sum(d.minor) FILTER (WHERE d.day < :rf), 0) AS base,"
                + " string_agg(d.sale_id::text || ' ' || d.sale_no, '|' ORDER BY d.at DESC)"
                + " FILTER (WHERE d.day >= :rf) AS sales"
                + " FROM did d WHERE d.day >= :bf AND d.day <= :to GROUP BY 1, 2), there AS ("
                + "SELECT s.branch_id, s.created_by AS user_id, s.sale_date AS day FROM retail_sales s"
                + " WHERE s.tenant_id = " + TENANT
                + " AND NOT s.historical AND s.sale_date >= :bf AND s.sale_date < :rf" + branch(w, "s.branch_id")
                + " UNION SELECT s.branch_id, s.voided_by, (s.voided_at AT TIME ZONE :zone)::date FROM retail_sales s"
                + " WHERE s.tenant_id = " + TENANT
                + " AND s.status = 'voided' AND s.voided_by IS NOT NULL AND NOT s.historical"
                + " AND (s.voided_at AT TIME ZONE :zone)::date >= :bf AND (s.voided_at AT TIME ZONE :zone)::date < :rf"
                + branch(w, "s.branch_id")
                + " UNION SELECT r.branch_id, r.created_by, r.returned_on FROM retail_sale_returns r"
                + " WHERE r.tenant_id = " + TENANT + " AND r.returned_on >= :bf AND r.returned_on < :rf"
                + branch(w, "r.branch_id")
                + "), days AS (SELECT branch_id, user_id, count(DISTINCT day) AS days, min(day) AS first FROM there"
                + " GROUP BY 1, 2) SELECT p.*, coalesce(y.days, 0) AS days, coalesce(CAST(:rf AS date) - y.first, 0) AS span"
                + " FROM per p LEFT JOIN days y USING (branch_id, user_id)";
        return sql(sql, w)
                .param("zone", zone.getId())
                .query((rs, n) -> new Acts(
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("user_id", UUID.class),
                        rs.getInt("n"),
                        rs.getLong("recent"),
                        rs.getLong("base"),
                        rs.getInt("days"),
                        rs.getInt("span"),
                        sales(rs.getString("sales"))))
                .list();
    }

    private static List<ActSale> sales(String listed) {
        if (listed == null) {
            return List.of();
        }
        return Arrays.stream(listed.split("\\|"))
                .limit(LeakageRules.OPENS)
                .map(x -> new ActSale(UUID.fromString(x.substring(0, 36)), x.substring(37)))
                .toList();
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
                        // Issue #1787: what was sold from a price list is held to that list's floor, the rest to the
                        // item's. A line sold offline below the owner's price is counted by itself against that price,
                        // and never made good by what the same item brought in on other sales.
                        "WITH g AS (SELECT s.branch_id, l.product_id, l.price_list_id, sum(l.line_total_minor) AS total,"
                                + " sum(l.line_cost_minor) AS cost, sum(l.qty) AS base_qty"
                                + " FROM retail_sale_lines l JOIN retail_sales s ON s.tenant_id = l.tenant_id"
                                + " AND s.id = l.sale_id"
                                + " WHERE l.tenant_id = " + TENANT
                                + " AND s.status = 'completed' AND NOT s.historical"
                                + " AND s.sale_date >= :rf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id")
                                + " AND NOT EXISTS (SELECT 1 FROM retail_sale_clashes c WHERE c.tenant_id = l.tenant_id"
                                + " AND c.sale_id = l.sale_id AND c.line_no = l.line_no AND c.least_total_minor IS NOT NULL)"
                                + " GROUP BY s.branch_id, l.product_id, l.price_list_id), n AS (SELECT g.branch_id,"
                                + " g.product_id, sum(g.total) AS total, sum(g.cost) AS cost, sum(g.base_qty) AS"
                                + " base_qty, sum(round(g.base_qty *"
                                + " coalesce(bms_retail_profit_floor(round(g.cost / NULLIF(g.base_qty, 0))::bigint,"
                                + " g.product_id, g.price_list_id), round(g.cost / NULLIF(g.base_qty, 0))::bigint)))"
                                + " AS least FROM g WHERE g.base_qty > 0 GROUP BY g.branch_id, g.product_id),"
                                + " o AS (SELECT s.branch_id, l.product_id, l.line_total_minor AS total,"
                                + " l.line_cost_minor AS cost, l.qty AS base_qty, c.least_total_minor AS least"
                                + " FROM retail_sale_clashes c JOIN retail_sales s ON s.tenant_id = c.tenant_id"
                                + " AND s.id = c.sale_id JOIN retail_sale_lines l ON l.tenant_id = c.tenant_id"
                                + " AND l.sale_id = c.sale_id AND l.line_no = c.line_no"
                                + " WHERE c.tenant_id = " + TENANT
                                + " AND c.least_total_minor > l.line_total_minor"
                                + " AND s.status = 'completed' AND NOT s.historical"
                                + " AND s.sale_date >= :rf AND s.sale_date <= :to"
                                + branch(w, "s.branch_id")
                                + "), y AS (SELECT * FROM n WHERE n.total < n.least UNION ALL SELECT * FROM o),"
                                + " x AS (SELECT y.branch_id, y.product_id, sum(y.base_qty) AS base_qty,"
                                + " sum(greatest(y.cost - y.total, 0)) AS below_cost, sum(y.least - y.total) AS below_floor"
                                + " FROM y GROUP BY y.branch_id, y.product_id)"
                                + " SELECT x.branch_id, p.description AS item,"
                                + " un.name AS unit, x.base_qty AS qty, x.below_cost::bigint AS"
                                + " below_cost, x.below_floor::bigint AS below_floor FROM x JOIN retail_products p ON"
                                + " p.tenant_id = " + TENANT
                                + " AND p.id = x.product_id LEFT JOIN retail_units un ON un.tenant_id ="
                                + " p.tenant_id AND un.id = p.unit_id ORDER BY below_floor DESC LIMIT 100",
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
    // counts it (NetSales: sales less goods taken back, less the cost the items had when sold, imported history
    // included),
    // with what sits beside it.

    /**
     * One period's figures: profit from sales is {@code salesMinor - costMinor}. {@code creditRefunded}: money was paid out, or came
     * back, for goods returned on a credit sale, so credit alone no longer says how the cash differs from the sales.
     */
    record ProfitPeriod(
            long salesMinor,
            long costMinor,
            int sales,
            long expensesMinor,
            long usageMinor,
            long creditSoldMinor,
            long creditCollectedMinor,
            boolean creditRefunded) {

        /** With no money paid out for goods of a credit sale. */
        ProfitPeriod(
                long salesMinor,
                long costMinor,
                int sales,
                long expensesMinor,
                long usageMinor,
                long creditSoldMinor,
                long creditCollectedMinor) {
            this(salesMinor, costMinor, sales, expensesMinor, usageMinor, creditSoldMinor, creditCollectedMinor, false);
        }

        static final ProfitPeriod NONE = new ProfitPeriod(0, 0, 0, 0, 0, 0, 0);

        long profitMinor() {
            return salesMinor - costMinor;
        }
    }

    /** The figures of {@code from..to} over the branches (null is all), beside what was {@code sold} in it. */
    ProfitPeriod profitPeriod(LocalDate from, LocalDate to, List<UUID> branches, NetSales.Total sold) {
        Window w = new Window(from, from, to, branches);
        return sql(
                        "SELECT (SELECT"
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
                                + branch(w, "s.branch_id") + ") AS collected,"
                                + " EXISTS (SELECT 1 FROM retail_sale_returns r JOIN retail_sales s"
                                + " ON s.tenant_id = r.tenant_id AND s.id = r.sale_id WHERE r.tenant_id = " + TENANT
                                + " AND s.payment_method = 'credit' AND r.refund_minor > 0"
                                + " AND ((r.returned_on >= :bf AND r.returned_on <= :to)"
                                + " OR (r.voided_on >= :bf AND r.voided_on <= :to))"
                                + branch(w, "s.branch_id") + ") AS credit_refunded",
                        w)
                .query((rs, n) -> new ProfitPeriod(
                        sold.salesMinor(),
                        sold.costMinor(),
                        Math.toIntExact(sold.saleCount()),
                        rs.getLong("expenses"),
                        rs.getLong("usage_minor"),
                        sold.creditMinor(),
                        rs.getLong("collected"),
                        rs.getBoolean("credit_refunded")))
                .single();
    }

    /** A category's profit from sales in the period ({@code now}) and the period before ({@code before}). */
    record CategoryProfit(String category, long now, long before) {}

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
