package com.rincoltech.bms.lending.insights.internal;

import java.sql.Date;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * The money queries of How my lending is doing (issue #1256, ADR-199), grouped in the database by a period of the business's
 * own dates (every column read is a business date: a transaction's value date, a journal's entry date), so no time zone moves
 * a payment into another day. Each keeps the predicates of the insights query it must agree with and adds the grouping:
 *
 * <ul>
 *   <li>interest, fees and penalties are the allocation rows of repayments, by the value date of the repayment they belong to
 *       ({@code applies_to_txn_id}), so a reversed repayment's rows and their negatives cancel and a re-allocated one carries
 *       its final split, as {@link InsightsQueries#collectedOnDue} reads them; an early settlement rebate is interest waived,
 *       not collected;
 *   <li>fees also hold the upfront fees taken at disbursement ({@code fee_upfront}), a reversed one left out;
 *   <li>recoveries and write-offs are their transactions, a reversed one left out;
 *   <li>expenses are the posted lines on every expense account but the write-off expense (already a line of its own), from
 *       entries not posted by retail, so a business with a shop never sees its shop's costs here; by the entry's branch.
 * </ul>
 *
 * Plain SQL under row-level security, read only; amounts summed in the database as integers.
 */
@Repository
class PerformanceQueries {

    /** The parts of a period, in the order of the arrays {@link #periods} returns. */
    static final int INTEREST = 0;

    static final int FEES = 1;
    static final int PENALTIES = 2;
    static final int RECOVERED = 3;
    static final int WRITTEN_OFF = 4;
    static final int EXPENSES = 5;
    static final int COLLECTED = 6;
    static final int DISBURSED = 7;
    static final int DISBURSED_LOANS = 8;
    static final int PARTS = 9;

    private static final String NOT_REVERSED =
            " AND NOT EXISTS (SELECT 1 FROM lending_loan_transactions r WHERE r.reverses_txn_id = t.id)";

    private final JdbcClient jdbc;

    PerformanceQueries(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The first day of the period a date falls in: the year, the month, the week from Monday, or the day itself. */
    static String bucket(String grain, String column) {
        return switch (grain) {
            case "year" -> "date_trunc('year', " + column + ")::date";
            case "month" -> "date_trunc('month', " + column + ")::date";
            case "week" -> "date_trunc('week', " + column + ")::date";
            case "day" -> column;
            default -> throw new IllegalArgumentException("grain");
        };
    }

    private static Map<String, Object> range(LocalDate from, LocalDate to) {
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("from", Date.valueOf(from));
        p.put("to", Date.valueOf(to));
        return p;
    }

    private static long[] part(Map<LocalDate, long[]> out, LocalDate key) {
        return out.computeIfAbsent(key, k -> new long[PARTS]);
    }

    private static String branchFilter(String column, List<UUID> branchIds, Map<String, Object> p) {
        if (branchIds == null) {
            return "";
        }
        p.put("branches", branchIds);
        return " AND " + column + " IN (:branches)";
    }

    /**
     * The parts of every period of {@code grain} that has money in {@code [from, to]}, keyed by the period's first day (a
     * week may start before {@code from}: the caller clips it). {@code branchIds} null is every branch; call only with a
     * non-empty list or null.
     */
    Map<LocalDate, long[]> periods(String grain, LocalDate from, LocalDate to, List<UUID> branchIds) {
        Map<LocalDate, long[]> out = new HashMap<>();

        Map<String, Object> p = range(from, to);
        String allocations = "SELECT " + bucket(grain, "t.value_date") + " AS b," + """
                coalesce(sum(a.amount_minor) FILTER (WHERE a.component = 'interest'), 0) AS interest,
                coalesce(sum(a.amount_minor) FILTER (WHERE a.component = 'fee'), 0) AS fees,
                coalesce(sum(a.amount_minor) FILTER (WHERE a.component = 'penalty'), 0) AS penalties
                 FROM lending_repayment_allocations a
                 JOIN lending_loan_transactions t ON t.id = a.applies_to_txn_id
                 JOIN lending_loans l ON l.id = t.loan_id
                WHERE t.txn_type = 'repayment' AND t.value_date BETWEEN :from AND :to
                  AND a.component IN ('interest', 'fee', 'penalty')\
                """
                + branchFilter("l.branch_id", branchIds, p)
                + " GROUP BY 1";
        jdbc.sql(allocations)
                .params(p)
                .query((rs, n) -> {
                    long[] a = part(out, rs.getDate("b").toLocalDate());
                    a[INTEREST] += rs.getLong("interest");
                    a[FEES] += rs.getLong("fees");
                    a[PENALTIES] += rs.getLong("penalties");
                    return 0;
                })
                .list();

        p = range(from, to);
        String transactions = "SELECT " + bucket(grain, "t.value_date") + " AS b," + """
                coalesce(sum(t.amount_minor) FILTER (WHERE t.txn_type = 'fee_upfront'), 0) AS upfront,
                coalesce(sum(t.amount_minor) FILTER (WHERE t.txn_type = 'recovery'), 0) AS recovered,
                coalesce(sum(t.amount_minor) FILTER (WHERE t.txn_type = 'write_off'), 0) AS written_off,
                coalesce(sum(t.amount_minor) FILTER (WHERE t.txn_type IN ('repayment', 'recovery')), 0) AS collected,
                coalesce(sum(t.amount_minor) FILTER (WHERE t.txn_type = 'disbursement'), 0) AS disbursed,
                count(DISTINCT t.loan_id) FILTER (WHERE t.txn_type = 'disbursement') AS loans
                 FROM lending_loan_transactions t
                 JOIN lending_loans l ON l.id = t.loan_id
                WHERE t.txn_type IN ('fee_upfront', 'recovery', 'write_off', 'repayment', 'disbursement')
                  AND t.value_date BETWEEN :from AND :to\
                """ + NOT_REVERSED
                + branchFilter("l.branch_id", branchIds, p) + " GROUP BY 1";
        jdbc.sql(transactions)
                .params(p)
                .query((rs, n) -> {
                    long[] a = part(out, rs.getDate("b").toLocalDate());
                    a[FEES] += rs.getLong("upfront");
                    a[RECOVERED] += rs.getLong("recovered");
                    a[WRITTEN_OFF] += rs.getLong("written_off");
                    a[COLLECTED] += rs.getLong("collected");
                    a[DISBURSED] += rs.getLong("disbursed");
                    a[DISBURSED_LOANS] += rs.getLong("loans");
                    return 0;
                })
                .list();

        p = range(from, to);
        String expenses = "SELECT " + bucket(grain, "je.entry_date") + " AS b, sum(jl.debit - jl.credit) AS amount"
                + EXPENSE_FROM + branchFilter("je.branch_id", branchIds, p) + " GROUP BY 1";
        jdbc.sql(expenses)
                .params(p)
                .query((rs, n) -> part(out, rs.getDate("b").toLocalDate())[EXPENSES] += rs.getLong("amount"))
                .list();
        return out;
    }

    /** The expense lines of the period: every expense account but the write-off expense, entries not posted by retail. */
    private static final String EXPENSE_FROM = """
         FROM journal_entries je
         JOIN journal_lines jl ON jl.entry_id = je.id
         JOIN gl_accounts ga ON ga.id = jl.account_id
        WHERE ga.account_type = 'expense' AND ga.system_key IS DISTINCT FROM 'loan_write_off_expense'
          AND je.source_module <> 'retail'
          AND je.entry_date BETWEEN :from AND :to\
        """;

    /**
     * The expense of the period by account name and system key (null for an account the business made), largest first;
     * an account whose lines cancel is left out.
     */
    List<Object[]> expenseKinds(LocalDate from, LocalDate to, List<UUID> branchIds) {
        Map<String, Object> p = range(from, to);
        String sql = "SELECT ga.name, ga.system_key, sum(jl.debit - jl.credit) AS amount" + EXPENSE_FROM
                + branchFilter("je.branch_id", branchIds, p)
                + " GROUP BY ga.name, ga.system_key HAVING sum(jl.debit - jl.credit) <> 0 ORDER BY 3 DESC, 1";
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Object[] {rs.getString("name"), rs.getString("system_key"), rs.getLong("amount")})
                .list();
    }

    /**
     * The first date anything of lending money was recorded in the branches (a loan transaction or an expense line), or
     * null when nothing was: where the All level's years start.
     */
    LocalDate firstDate(List<UUID> branchIds) {
        Map<String, Object> p = new HashMap<>();
        String loans = "SELECT min(t.value_date) FROM lending_loan_transactions t JOIN lending_loans l ON l.id ="
                + " t.loan_id WHERE true" + branchFilter("l.branch_id", branchIds, p);
        LocalDate first =
                jdbc.sql(loans).params(p).query(LocalDate.class).optional().orElse(null);
        Map<String, Object> q = range(LocalDate.of(1900, 1, 1), LocalDate.of(9999, 12, 31));
        String expenses = "SELECT min(je.entry_date)" + EXPENSE_FROM + branchFilter("je.branch_id", branchIds, q);
        LocalDate firstExpense =
                jdbc.sql(expenses).params(q).query(LocalDate.class).optional().orElse(null);
        if (first == null) {
            return firstExpense;
        }
        return firstExpense == null || first.isBefore(firstExpense) ? first : firstExpense;
    }

    /**
     * Repayments and recoveries in {@code [from, to]} per branch (a reversed one left out), as the Insights collected
     * figure: the cash that came in on the loans of each branch.
     */
    Map<UUID, Long> collectedByBranch(LocalDate from, LocalDate to, List<UUID> branchIds) {
        Map<String, Object> p = range(from, to);
        String sql = "SELECT l.branch_id, sum(t.amount_minor) AS amount"
                + " FROM lending_loan_transactions t JOIN lending_loans l ON l.id = t.loan_id"
                + " WHERE t.txn_type IN " + InsightsQueries.COLLECTED_TYPES
                + " AND t.value_date BETWEEN :from AND :to" + NOT_REVERSED
                + branchFilter("l.branch_id", branchIds, p) + " GROUP BY 1";
        Map<UUID, Long> out = new HashMap<>();
        jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> out.put(rs.getObject("branch_id", UUID.class), rs.getLong("amount")))
                .list();
        return out;
    }

    /** Repayments and recoveries in {@code [from, to]} per responsible officer, a reversed one left out. */
    Map<UUID, Long> collectedByOfficer(LocalDate from, LocalDate to, List<UUID> branchIds) {
        Map<String, Object> p = range(from, to);
        String sql = "SELECT l.officer_user_id, sum(t.amount_minor) AS amount"
                + " FROM lending_loan_transactions t JOIN lending_loans l ON l.id = t.loan_id"
                + " WHERE t.txn_type IN " + InsightsQueries.COLLECTED_TYPES
                + " AND t.value_date BETWEEN :from AND :to" + NOT_REVERSED
                + branchFilter("l.branch_id", branchIds, p) + " GROUP BY 1";
        Map<UUID, Long> out = new HashMap<>();
        jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> out.put(rs.getObject("officer_user_id", UUID.class), rs.getLong("amount")))
                .list();
        return out;
    }

    /** The names of the staff users asked for; one with an empty name is left out. */
    Map<UUID, String> officerNames(Collection<UUID> ids) {
        Map<UUID, String> out = new HashMap<>();
        jdbc.sql("SELECT id, full_name FROM users"
                        + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id IN (:ids)"
                        + " AND coalesce(full_name, '') <> ''")
                .param("ids", ids)
                .query((rs, n) -> out.put(rs.getObject("id", UUID.class), rs.getString("full_name")))
                .list();
        return out;
    }

    /**
     * The arrears of the loans active at the end of {@code date} from its nightly snapshot, or null when the business has
     * no snapshot of that date at all (it was never written), so a missing night is never read as no arrears.
     */
    Long snapshotArrears(LocalDate date, List<UUID> branchIds) {
        Boolean written = jdbc.sql(
                        "SELECT EXISTS (SELECT 1 FROM lending_loan_daily_snapshots WHERE business_date = :d)")
                .param("d", Date.valueOf(date))
                .query(Boolean.class)
                .single();
        if (!Boolean.TRUE.equals(written)) {
            return null;
        }
        Map<String, Object> p = new HashMap<>();
        p.put("d", Date.valueOf(date));
        String sql = "SELECT coalesce(sum(sn.arrears_minor), 0) FROM lending_loan_daily_snapshots sn"
                + " WHERE sn.business_date = :d" + branchFilter("sn.branch_id", branchIds, p);
        return jdbc.sql(sql).params(p).query(Long.class).single();
    }

    /**
     * The branches named, or every branch of the business when {@code branchIds} is null, the head office first then by
     * name: the id, the name and whether the branch is active.
     */
    List<Object[]> branchNames(List<UUID> branchIds) {
        Map<String, Object> p = new HashMap<>();
        String sql = "SELECT b.id, b.name, b.status FROM branches b WHERE true" + branchFilter("b.id", branchIds, p)
                + " ORDER BY b.is_head_office DESC, b.name";
        List<Object[]> out = new ArrayList<>();
        jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> out.add(new Object[] {
                    rs.getObject("id", UUID.class), rs.getString("name"), "active".equals(rs.getString("status"))
                }))
                .list();
        return out;
    }
}
