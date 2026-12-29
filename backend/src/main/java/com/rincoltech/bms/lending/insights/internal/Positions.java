package com.rincoltech.bms.lending.insights.internal;

import java.sql.Date;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * Where each loan stands on a business date (R-DPD of chapter 3, the definitions of chapter 14
 * section 14.3). Two readings of the same rule: {@link #live} from the paid columns of the
 * schedule items, for today; {@link #standing} from the schedule and the allocation rows dated by the
 * value date of the payment they belong to, for any past date (the stored nights, their correction, and what was late on a past
 * day: ADR-223). A test checks that both agree on today.
 */
@Repository
class Positions {

    /** One active loan on the date. */
    record Position(
            UUID loanId,
            String loanNo,
            UUID memberId,
            UUID branchId,
            UUID officerUserId,
            UUID productId,
            long principalOutstandingMinor,
            long interestOutstandingMinor,
            long arrearsMinor,
            int daysPastDue) {

        String bucket() {
            return bucketOf(daysPastDue);
        }
    }

    static String bucketOf(int dpd) {
        if (dpd <= 0) {
            return "current";
        }
        if (dpd <= 30) {
            return "1_30";
        }
        if (dpd <= 60) {
            return "31_60";
        }
        if (dpd <= 90) {
            return "61_90";
        }
        return "over_90";
    }

    private final JdbcClient jdbc;

    /** Rows fetched from the server at a time by the streaming reads. */
    static final int FETCH = 2000;

    private final JdbcClient streaming;

    Positions(JdbcClient jdbc, javax.sql.DataSource dataSource) {
        this.jdbc = jdbc;
        // The same connection and transaction as every other read (a JdbcTemplate over the pool joins the transaction
        // in
        // progress), with a fetch size so the driver hands rows over in blocks instead of loading the whole result.
        org.springframework.jdbc.core.JdbcTemplate template =
                new org.springframework.jdbc.core.JdbcTemplate(dataSource);
        template.setFetchSize(FETCH);
        this.streaming = JdbcClient.create(template);
    }

    /** Active loans in the scope today, from the schedule items as they stand. */
    List<Position> live(Scope s) {
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        String sql = liveSql(s, p);
        return jdbc.sql(sql).params(p).query((rs, n) -> map(rs, s.today())).list();
    }

    /**
     * The same positions as {@link #live}, handed to {@code sink} one at a time as the server returns them in blocks of
     * {@link #FETCH}: memory does not grow with the book. For a report that totals them (ADR-038); call in a transaction.
     */
    void forEachLive(Scope s, java.util.function.Consumer<Position> sink) {
        if (s.empty()) {
            return;
        }
        Map<String, Object> p = new LinkedHashMap<>();
        String sql = liveSql(s, p);
        try (java.util.stream.Stream<Position> rows =
                streaming.sql(sql).params(p).query((rs, n) -> map(rs, s.today())).stream()) {
            rows.forEach(sink);
        }
    }

    private static String liveSql(Scope s, Map<String, Object> p) {
        p.put("today", Date.valueOf(s.today()));
        return """
                WITH items AS (
                    SELECT si.loan_id, si.due_date,
                           si.principal_due_minor - si.principal_paid_minor AS p_un,
                           si.interest_due_minor - si.interest_paid_minor - si.interest_waived_minor AS i_un,
                           si.fees_due_minor - si.fees_paid_minor - si.fees_waived_minor AS f_un
                      FROM lending_schedule_items si
                      JOIN lending_loans l ON l.id = si.loan_id
                     WHERE l.status = 'active'""" + s.loanFilter("l", p) + """
                )
                SELECT l.id, l.loan_no, l.member_id, l.branch_id, l.officer_user_id, pv.product_id,
                       coalesce(sum(i.p_un), 0) AS po, coalesce(sum(i.i_un), 0) AS io,
                       coalesce(sum(i.p_un + i.i_un + i.f_un) FILTER (WHERE i.due_date < :today), 0) AS arrears,
                       min(i.due_date) FILTER (WHERE i.due_date < :today AND i.p_un + i.i_un + i.f_un > 0) AS oldest
                  FROM items i
                  JOIN lending_loans l ON l.id = i.loan_id
                  JOIN lending_loan_product_versions pv ON pv.id = l.product_version_id
                 GROUP BY l.id, l.loan_no, l.member_id, l.branch_id, l.officer_user_id, pv.product_id
                """;
    }

    /**
     * What was late at the start of a past day, from the schedule and the payments by the day they were made (issue #1435). The
     * snapshot of that night holds what had been recorded by then, and payments are often typed in days later: set against today it
     * told a lender that late money had fallen when it had risen. A reversed payment counts on no day, and what was waived later
     * was owed then. Payments go to the oldest instalments first, so a loan is late by what fell due less what was paid.
     * A loan brought in from paper by mistake and undone never ran: it is cancelled, yet keeps its day and its schedule.
     *
     * @return null when it cannot be known: BMS did not hold the whole book of the scope on that day
     */
    Long lateOn(Scope s, LocalDate date, java.time.ZoneId zone) {
        if (s.empty()) {
            return null;
        }
        LocalDate complete = completeSince(s, zone);
        if (complete == null || complete.isAfter(date)) {
            return null;
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("d", Date.valueOf(date));
        String asked = "SELECT l.id AS loan_id, CAST(:d AS date) AS night FROM lending_loans l WHERE " + ran(":d")
                + UNSETTLED + s.loanFilter("l", p);
        return readOnce(() -> jdbc.sql(standing(asked) + " SELECT coalesce(sum(arrears), 0)::bigint FROM standing")
                .params(p)
                .query(Long.class)
                .single());
    }

    /**
     * The first day from which BMS holds the whole book: the day the first loan was entered, or the last day loans were brought
     * in from a paper register, whichever is later; one whose bring-in was undone does not count. Before it, a comparison would
     * show the move to BMS, not the business.
     */
    LocalDate completeSince(Scope s, java.time.ZoneId zone) {
        if (s.empty()) {
            return null;
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("zone", zone.getId());
        String sql = """
                SELECT greatest((min(l.created_at) AT TIME ZONE :zone)::date,
                                max(l.brought_in_on) FILTER (WHERE l.status <> 'cancelled')) AS since
                  FROM lending_loans l WHERE l.status <> 'draft'""" + s.loanFilter("l", p);
        Date since = jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Date[] {rs.getDate("since")})
                .single()[0];
        return since == null ? null : since.toLocalDate();
    }

    /** The loans that ran at the end of a night: paid out, and not yet written off or renewed. An undone bring-in never ran. */
    private static String ran(String night) {
        return " l.status <> 'cancelled' AND l.disbursed_on <= " + night
                + " AND (l.written_off_on IS NULL OR l.written_off_on > " + night
                + ") AND (l.restructured_on IS NULL OR l.restructured_on > " + night + ")";
    }

    /**
     * Leaves out the loans settled by the day: they owed nothing, and their payments need not be read. The day a loan was closed on
     * cannot say so, since it is that of the payment typed in last.
     */
    private static final String UNSETTLED = """
             AND NOT (l.status = 'closed'
                 AND NOT EXISTS (SELECT 1 FROM lending_loan_transactions t WHERE t.loan_id = l.id AND t.value_date > :d)
                 AND NOT EXISTS (SELECT 1 FROM lending_item_waivers w WHERE w.loan_id = l.id AND w.business_date > :d))""";

    // JUSTIFICATION-A3: issue #1443 asks for one place that says what was owed and late on a past day; the three
    // readings of it (one day, a night, many nights of some loans) differ only in the pairs they ask for.
    /**
     * What each loan owed at the end of a night, for the pairs that {@code asked} selects ({@code loan_id}, {@code night}), as the
     * common table expressions of a statement that ends in {@code standing} (ADR-223): principal and interest still to pay, what was
     * late, and the oldest day not paid. It follows the dates of the money and not the day it was typed in. A payment counts from its
     * value date with the split it has now, so one that was reversed counts on no day; what was waived, or rebated at an early
     * settlement, was owed before that. Payments go to the oldest instalments first, so the first day not paid is where what fell
     * due passes what was paid. Pairs that owed nothing are left out.
     */
    private static String standing(String asked) {
        return "WITH asked AS MATERIALIZED (" + asked + """
                ), loan AS MATERIALIZED (
                    SELECT DISTINCT loan_id FROM asked
                ), eased AS (
                    SELECT x.item_id, x.day, sum(x.i) AS i, sum(x.f) AS f FROM (
                        SELECT w.schedule_item_id AS item_id, w.business_date AS day,
                               CASE WHEN w.component = 'interest' THEN w.amount_minor ELSE 0 END AS i,
                               CASE WHEN w.component = 'fee' THEN w.amount_minor ELSE 0 END AS f
                          FROM lending_item_waivers w JOIN loan ON loan.loan_id = w.loan_id
                        UNION ALL
                        SELECT al.schedule_item_id, t.value_date, al.amount_minor, 0
                          FROM loan JOIN lending_loan_transactions t ON t.loan_id = loan.loan_id
                          JOIN lending_repayment_allocations al ON al.applies_to_txn_id = t.id
                         WHERE al.component = 'interest_rebate'
                    ) x GROUP BY x.item_id, x.day
                ), eased_by AS (
                    SELECT e.item_id, e.day AS since, lead(e.day) OVER w AS until,
                           sum(e.i) OVER w AS i, sum(e.f) OVER w AS f
                      FROM eased e WINDOW w AS (PARTITION BY e.item_id ORDER BY e.day)
                ), item AS MATERIALIZED (
                    SELECT si.id, si.loan_id, si.due_date, si.principal_due_minor AS p,
                           si.interest_due_minor - si.interest_waived_minor + coalesce(e.i, 0) AS i,
                           si.fees_due_minor - si.fees_waived_minor + coalesce(e.f, 0) AS f
                      FROM loan JOIN lending_schedule_items si ON si.loan_id = loan.loan_id
                      LEFT JOIN (SELECT item_id, sum(i) AS i, sum(f) AS f FROM eased GROUP BY item_id) e ON e.item_id = si.id
                ), paid AS (
                    SELECT t.loan_id, t.value_date AS day,
                           coalesce(sum(al.amount_minor) FILTER (WHERE al.component = 'principal'), 0) AS p,
                           coalesce(sum(al.amount_minor) FILTER (WHERE al.component = 'interest'), 0) AS i,
                           sum(al.amount_minor) AS whole
                      FROM loan JOIN lending_loan_transactions t ON t.loan_id = loan.loan_id
                      JOIN lending_repayment_allocations al ON al.applies_to_txn_id = t.id
                     WHERE al.component IN ('principal', 'interest', 'fee')
                     GROUP BY t.loan_id, t.value_date
                ), paid_by AS MATERIALIZED (
                    SELECT p.loan_id, p.day AS since, lead(p.day) OVER w AS until,
                           sum(p.p) OVER w AS p, sum(p.i) OVER w AS i, sum(p.whole) OVER w AS whole
                      FROM paid p WINDOW w AS (PARTITION BY p.loan_id ORDER BY p.day)
                ), owed AS (
                    SELECT a.loan_id, a.night, item.due_date, item.p, item.i - coalesce(e.i, 0) AS i,
                           item.p + item.i + item.f - coalesce(e.i, 0) - coalesce(e.f, 0) AS whole,
                           sum(item.p + item.i + item.f - coalesce(e.i, 0) - coalesce(e.f, 0))
                               OVER (PARTITION BY a.loan_id, a.night ORDER BY item.due_date, item.id) AS so_far,
                           coalesce(pb.p, 0) AS paid_p, coalesce(pb.i, 0) AS paid_i, coalesce(pb.whole, 0) AS paid
                      FROM asked a
                      JOIN item ON item.loan_id = a.loan_id
                      LEFT JOIN eased_by e ON e.item_id = item.id AND e.since <= a.night
                           AND (e.until IS NULL OR e.until > a.night)
                      LEFT JOIN paid_by pb ON pb.loan_id = a.loan_id AND pb.since <= a.night
                           AND (pb.until IS NULL OR pb.until > a.night)
                ), standing AS (
                    SELECT o.loan_id, o.night,
                           greatest(0, sum(o.p) - o.paid_p)::bigint AS po,
                           greatest(0, sum(o.i) - o.paid_i)::bigint AS io,
                           greatest(0, coalesce(sum(o.whole) FILTER (WHERE o.due_date < o.night), 0) - o.paid)::bigint AS arrears,
                           min(o.due_date) FILTER (WHERE o.due_date < o.night AND o.so_far > o.paid) AS oldest
                      FROM owed o
                     GROUP BY o.loan_id, o.night, o.paid_p, o.paid_i, o.paid
                    HAVING sum(o.whole) > o.paid
                )""";
    }

    /**
     * Runs a statement of {@link #standing} so that each part of it is read once (issue #1664). Its parts have no statistics, and a
     * lender who has just come has none in the tables either, however fresh those of the others are. The planner then expects one
     * row where there are thousands, and reads all payments again for each loan and night: work that grows with the square of the
     * book. Without nested loops it joins by hash, whatever it expects. The planner marks that choice by a very high cost, which
     * would set off JIT compiling for nothing, so that is off as well. And each run is planned for its own loans and nights: after some
     * runs on one connection the server may keep a plan that does not know them (issue #1684). The settings are put back; after a
     * failure the rollback does it, and until then they stay for the rest of the transaction. The figures do not depend on them.
     */
    private <T> T readOnce(java.util.function.Supplier<T> statement) {
        String[] before = jdbc.sql("SELECT current_setting('enable_nestloop'), current_setting('jit'),"
                        + " current_setting('plan_cache_mode')")
                .query((rs, n) -> new String[] {rs.getString(1), rs.getString(2), rs.getString(3)})
                .single();
        plan("off", "off", "force_custom_plan");
        T result = statement.get();
        plan(before[0], before[1], before[2]);
        return result;
    }

    private void plan(String nestedLoops, String jit, String reuse) {
        jdbc.sql("SELECT set_config('enable_nestloop', ?, true), set_config('jit', ?, true),"
                        + " set_config('plan_cache_mode', ?, true)")
                .params(nestedLoops, jit, reuse)
                .query((rs, n) -> 0)
                .list();
    }

    /** The rows of {@code standing} as they are stored, with the branch, officer and product of the loan now. */
    private static final String AS_STORED = """
             SELECT current_setting('app.tenant_id')::uuid AS tenant_id, x.night, x.loan_id, l.branch_id, l.officer_user_id,
                    pv.product_id, x.po, x.io, x.arrears, z.dpd,
                    CASE WHEN z.dpd = 0 THEN 'current' WHEN z.dpd <= 30 THEN '1_30' WHEN z.dpd <= 60 THEN '31_60'
                         WHEN z.dpd <= 90 THEN '61_90' ELSE 'over_90' END AS bucket
               FROM standing x
               JOIN lending_loans l ON l.id = x.loan_id
               JOIN lending_loan_product_versions pv ON pv.id = l.product_version_id
              CROSS JOIN LATERAL (SELECT coalesce(x.night - x.oldest, 0) AS dpd) z
            """;

    private static final String STORE = """
             INSERT INTO lending_loan_daily_snapshots (tenant_id, business_date, loan_id, branch_id, officer_user_id, product_id,
                    principal_outstanding_minor, interest_outstanding_minor, arrears_minor, days_past_due, par_bucket)
            """;

    /**
     * One writer of a business's stored nights at a time: the nightly job waits here, the correction leaves it for the next round.
     * Held to the end of the transaction.
     */
    boolean lockNights(boolean wait) {
        String key = "hashtextextended(current_setting('app.tenant_id') || ':lending.snapshots', 0))";
        if (wait) {
            jdbc.sql("SELECT pg_advisory_xact_lock(" + key).query((rs, n) -> 0).list();
            return true;
        }
        return jdbc.sql("SELECT pg_try_advisory_xact_lock(" + key)
                .query(Boolean.class)
                .single();
    }

    /**
     * Writes the snapshot of {@code date} in one statement, replacing any rows the date already has (a rerun upserts, FR-ARR-02).
     * Returns the number of loans written.
     */
    int writeSnapshot(LocalDate date) {
        Date d = Date.valueOf(date);
        jdbc.sql("DELETE FROM lending_loan_daily_snapshots WHERE business_date = ?")
                .param(d)
                .update();
        String asked =
                "SELECT l.id AS loan_id, CAST(:d AS date) AS night FROM lending_loans l WHERE " + ran(":d") + UNSETTLED;
        return readOnce(() ->
                jdbc.sql(standing(asked) + STORE + AS_STORED).param("d", d).update());
    }

    /** What a correction of stored nights did. */
    record Rewritten(long checked, long changed, long added, long removed) {}

    /**
     * Works out again the nights of these loans, each from its day up to {@code last}, the last night stored, and puts right those
     * that differ (ADR-223). A night that is there keeps its branch, officer and product, which are those of that night; run twice,
     * the second time changes nothing.
     *
     * <p>The nights to take away are asked for by lists of nights and loans besides the join (issue #1684): without nested loops a join
     * alone reads every night of the lender since {@code first}, and with the lists the primary key finds them. The bounds stay for a
     * lender who is newer than the statistics of the table, where the planner may use the lists only to throw rows away.
     */
    Rewritten rewrite(List<UUID> loans, List<LocalDate> from, LocalDate last) {
        String every = """
                SELECT m.loan_id, CAST(g.night AS date) AS night
                  FROM unnest(CAST(:loans AS uuid[]), CAST(:from AS date[])) AS m (loan_id, since)
                 CROSS JOIN LATERAL generate_series(m.since, CAST(:last AS date), interval '1 day') AS g (night)""";
        String asked = "SELECT e.loan_id, e.night FROM every e JOIN lending_loans l ON l.id = e.loan_id WHERE "
                + ran("e.night");
        String sql = standing(asked).replaceFirst("^WITH ", "WITH every AS MATERIALIZED (" + every + "), ")
                + ", fresh AS MATERIALIZED (" + AS_STORED + "), gone AS ("
                + """
                    DELETE FROM lending_loan_daily_snapshots s USING every e
                     WHERE s.business_date BETWEEN :first AND :last
                       AND s.business_date = ANY (ARRAY(SELECT DISTINCT night FROM every))
                       AND s.loan_id = ANY (CAST(:loans AS uuid[]))
                       AND s.business_date = e.night AND s.loan_id = e.loan_id
                       AND NOT EXISTS (SELECT 1 FROM fresh f WHERE f.loan_id = e.loan_id AND f.night = e.night)
                    RETURNING 1
                  ), put AS (
                  """
                + STORE + " SELECT * FROM fresh "
                + """
                    ON CONFLICT (tenant_id, business_date, loan_id) DO UPDATE SET
                        principal_outstanding_minor = excluded.principal_outstanding_minor,
                        interest_outstanding_minor = excluded.interest_outstanding_minor,
                        arrears_minor = excluded.arrears_minor,
                        days_past_due = excluded.days_past_due,
                        par_bucket = excluded.par_bucket
                     WHERE (lending_loan_daily_snapshots.principal_outstanding_minor,
                            lending_loan_daily_snapshots.interest_outstanding_minor,
                            lending_loan_daily_snapshots.arrears_minor, lending_loan_daily_snapshots.days_past_due)
                           IS DISTINCT FROM (excluded.principal_outstanding_minor, excluded.interest_outstanding_minor,
                            excluded.arrears_minor, excluded.days_past_due)
                    RETURNING (xmax = 0) AS added
                  )
                  SELECT (SELECT count(*) FROM fresh) AS checked, (SELECT count(*) FROM put WHERE NOT added) AS changed,
                         (SELECT count(*) FROM put WHERE added) AS added, (SELECT count(*) FROM gone) AS removed
                  """;
        return readOnce(() -> jdbc.sql(sql)
                .param("loans", loans.toArray(UUID[]::new))
                .param("from", from.stream().map(Date::valueOf).toArray(Date[]::new))
                .param("first", Date.valueOf(java.util.Collections.min(from)))
                .param("last", Date.valueOf(last))
                .query((rs, n) -> new Rewritten(
                        rs.getLong("checked"), rs.getLong("changed"), rs.getLong("added"), rs.getLong("removed")))
                .single());
    }

    /** The snapshot rows of a business date in the scope, one per loan, with the same column names as the live read. */
    private static String snapshotSql(Scope s, Map<String, Object> p) {
        return """
                SELECT sn.loan_id AS id, l.loan_no, l.member_id, sn.branch_id, sn.officer_user_id, sn.product_id,
                       sn.principal_outstanding_minor AS po, sn.interest_outstanding_minor AS io,
                       sn.arrears_minor AS arrears, sn.days_past_due
                  FROM lending_loan_daily_snapshots sn
                  JOIN lending_loans l ON l.id = sn.loan_id
                 WHERE sn.business_date = :d""" + s.snapshotFilter("sn", p);
    }

    /**
     * Distinct borrowers of the active loans in the scope, in total and per group, counted by the database over the very
     * statement that {@link #forEachLive} or {@link #forEachSnapshot} streams (so the loans are the same ones), in memory
     * of the number of groups. {@code groupColumn} is {@code branch_id}, {@code product_id}, {@code officer_user_id}, or
     * null for the total only. A member with loans in two groups counts once in each and once in the total.
     */
    Borrowers borrowers(Scope s, LocalDate date, boolean live, String groupColumn) {
        if (s.empty()) {
            return new Borrowers(0, new LinkedHashMap<>());
        }
        Map<String, Object> p = new LinkedHashMap<>();
        String inner;
        if (live) {
            inner = liveSql(s, p);
        } else {
            p.put("d", Date.valueOf(date));
            inner = snapshotSql(s, p);
        }
        if (groupColumn == null) {
            long total = jdbc.sql("SELECT count(DISTINCT member_id) FROM (" + inner + ") x")
                    .params(p)
                    .query(Long.class)
                    .single();
            return new Borrowers(total, new LinkedHashMap<>());
        }
        long[] total = {0};
        Map<UUID, Long> byGroup = new LinkedHashMap<>();
        jdbc.sql("SELECT " + groupColumn + " AS g, GROUPING(" + groupColumn
                        + ") AS whole, count(DISTINCT member_id) AS n" + " FROM (" + inner
                        + ") x GROUP BY GROUPING SETS ((" + groupColumn + "), ())")
                .params(p)
                .query((rs, n) -> {
                    if (rs.getInt("whole") == 1) {
                        total[0] = rs.getLong("n");
                    } else {
                        byGroup.put(rs.getObject("g", UUID.class), rs.getLong("n"));
                    }
                    return 0;
                })
                .list();
        return new Borrowers(total[0], byGroup);
    }

    /** Distinct borrowers in total and by group id (a null id is the loans with no such value). */
    record Borrowers(long total, Map<UUID, Long> byGroup) {}

    // JUSTIFICATION-A3: borrowers() can only count; the regulator summary (issue #225) needs sums by gender,
    // purpose and product rate over the same position statement, so they are the loans PAR reads.

    /**
     * An aggregate over the very positions {@link #forEachLive} or {@link #forEachSnapshot} reads (issue #225, the regulator
     * summary): {@code select} and {@code groupBy} name the position {@code x} (columns {@code id}, {@code member_id},
     * {@code product_id}, {@code po}), its loan {@code ln} and its member {@code mb}. One row per group, read whole.
     */
    <T> List<T> overLoans(
            Scope s,
            LocalDate date,
            boolean live,
            String select,
            String groupBy,
            org.springframework.jdbc.core.RowMapper<T> row) {
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        String inner;
        if (live) {
            inner = liveSql(s, p);
        } else {
            p.put("d", Date.valueOf(date));
            inner = snapshotSql(s, p);
        }
        return jdbc.sql("SELECT " + select + " FROM (" + inner + ") x JOIN lending_loans ln ON ln.id = x.id"
                        + " JOIN lending_members mb ON mb.id = x.member_id GROUP BY " + groupBy)
                .params(p)
                .query(row)
                .list();
    }

    /** The snapshot rows of one business date in the scope, as positions. */
    List<Position> snapshot(Scope s, LocalDate date) {
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("d", Date.valueOf(date));
        String sql = snapshotSql(s, p);
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Position(
                        rs.getObject("id", UUID.class),
                        rs.getString("loan_no"),
                        rs.getObject("member_id", UUID.class),
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("officer_user_id", UUID.class),
                        rs.getObject("product_id", UUID.class),
                        rs.getLong("po"),
                        rs.getLong("io"),
                        rs.getLong("arrears"),
                        rs.getInt("days_past_due")))
                .list();
    }

    /** As {@link #snapshot}, one position at a time in blocks of {@link #FETCH} (see {@link #forEachLive}). */
    void forEachSnapshot(Scope s, LocalDate date, java.util.function.Consumer<Position> sink) {
        if (s.empty()) {
            return;
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("d", Date.valueOf(date));
        String sql = snapshotSql(s, p);
        try (java.util.stream.Stream<Position> rows = streaming
                .sql(sql)
                .params(p)
                .query((rs, n) -> new Position(
                        rs.getObject("id", UUID.class),
                        rs.getString("loan_no"),
                        rs.getObject("member_id", UUID.class),
                        rs.getObject("branch_id", UUID.class),
                        rs.getObject("officer_user_id", UUID.class),
                        rs.getObject("product_id", UUID.class),
                        rs.getLong("po"),
                        rs.getLong("io"),
                        rs.getLong("arrears"),
                        rs.getInt("days_past_due")))
                .stream()) {
            rows.forEach(sink);
        }
    }

    /**
     * True when the snapshot job has passed {@code date}: it fills every date in order, so a row on
     * or after it means the date was written (with no rows when no loan was active).
     */
    boolean snapshotTaken(LocalDate date) {
        return Boolean.TRUE.equals(
                jdbc.sql("SELECT EXISTS (SELECT 1 FROM lending_loan_daily_snapshots WHERE business_date >= ?)")
                        .param(Date.valueOf(date))
                        .query(Boolean.class)
                        .single());
    }

    private static Position map(java.sql.ResultSet rs, LocalDate date) throws java.sql.SQLException {
        Date oldest = rs.getDate("oldest");
        int dpd = oldest == null ? 0 : (int) ChronoUnit.DAYS.between(oldest.toLocalDate(), date);
        return new Position(
                rs.getObject("id", UUID.class),
                rs.getString("loan_no"),
                rs.getObject("member_id", UUID.class),
                rs.getObject("branch_id", UUID.class),
                rs.getObject("officer_user_id", UUID.class),
                rs.getObject("product_id", UUID.class),
                rs.getLong("po"),
                rs.getLong("io"),
                rs.getLong("arrears"),
                dpd);
    }
}
