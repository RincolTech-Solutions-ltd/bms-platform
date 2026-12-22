package com.rincoltech.bms.lending.watch.internal;

import static com.rincoltech.bms.lending.watch.internal.Words.count;
import static com.rincoltech.bms.lending.watch.internal.Words.day;
import static com.rincoltech.bms.lending.watch.internal.Words.list;
import static com.rincoltech.bms.lending.watch.internal.Words.money;
import static com.rincoltech.bms.lending.watch.internal.Words.percent;

import com.rincoltech.bms.core.identity.StaffDirectory;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * The deterministic checks of Loans to watch (ADR-193 decision 2), one read-only query each over the loan tables, every
 * one filtered on the bound tenant and the caller's branches. Each turns its rows into {@link Finding}s with the
 * thresholds below, which compare a loan, a group or a person with the business's own record: a clean history before a
 * miss, a vintage against every loan of the last 12 months, an officer or a cashier against the whole business. Call
 * inside a read-only transaction.
 */
@Repository
class WatchQueries {

    /** The window of the recent facts: the last four weeks. */
    static final int RECENT_DAYS = 28;

    /** A first miss counts when the instalment fell due in the last two weeks. */
    static final int FIRST_MISS_DAYS = 14;

    /** At least this many instalments paid on time before the miss make a clean record. */
    static final int CLEAN_BEFORE = 2;

    /** Paying later each time: the last three paid instalments, the latest due in the last 60 days and 3 or more days late. */
    static final int LATER_DAYS = 60;

    static final int LATER_MIN = 3;

    /** A loan ends soon when its last instalment is due in the next 30 days, with half or more of what was lent still owed. */
    static final int ENDING_DAYS = 30;

    /** Vintages: loans given out in the last 12 months; a group needs 3 loans, 2 behind, a fifth behind and twice the norm. */
    static final int VINTAGE_DAYS = 365;

    /** An officer's collections are noted when 15 or more points below the business's; early defaults count from two. */
    static final int OFFICER_GAP_POINTS = 15;

    static final int EARLY_DAYS = 180;

    static final int EARLY_LATE_DAYS = 30;

    /** Receipts reversed: two or more, and a tenth or more of the person's cash receipts and twice the business's share. */
    static final int REVERSED_MIN = 2;

    /** A receipt is back dated when entered 3 or more days after the date it carries; noted from three receipts. */
    static final int BACK_DATED_DAYS = 3;

    static final int BACK_DATED_MIN = 3;

    /** New loans above the product's limit or without the guarantor it asks for: those given out in the last 90 days. */
    static final int NEW_LOAN_DAYS = 90;

    /** What is still owed on an instalment: principal, interest and fees, less what was paid and waived. */
    private static final String UNPAID = """
        ((si.principal_due_minor - si.principal_paid_minor)
          + (si.interest_due_minor - si.interest_paid_minor - si.interest_waived_minor)
          + (si.fees_due_minor - si.fees_paid_minor - si.fees_waived_minor))\
        """;

    /** Instalments that still count: not written off, moved to a new loan or waived. */
    private static final String COUNTING = "si.status NOT IN ('written_off', 'restructured', 'waived')";

    private final JdbcClient jdbc;
    private final StaffDirectory staff;

    WatchQueries(JdbcClient jdbc, StaffDirectory staff) {
        this.jdbc = jdbc;
        this.staff = staff;
    }

    /** Every check, unranked. */
    List<Finding> all(WatchScope s) {
        if (s.empty()) {
            return List.of();
        }
        List<Finding> out = new ArrayList<>();
        out.addAll(firstMiss(s));
        out.addAll(payingLater(s));
        out.addAll(endingWithBalance(s));
        out.addAll(vintages(s));
        out.addAll(officers(s));
        out.addAll(receiptsReversed(s));
        out.addAll(backDated(s));
        out.addAll(repeatReschedules(s));
        out.addAll(severalLoans(s));
        out.addAll(aboveLimit(s));
        out.addAll(noGuarantor(s));
        return out;
    }

    /**
     * The balance of every active loan in scope from its instalments as they stand, its oldest unpaid instalment due
     * before today and its last due date, as the CTE {@code bal}.
     */
    private String balances(WatchScope s, Map<String, Object> p) {
        p.put("today", Date.valueOf(s.today()));
        return """
            bal AS (
                SELECT si.loan_id, sum(%1$s) AS balance,
                       min(si.due_date) FILTER (WHERE si.due_date < :today AND %1$s > 0) AS oldest_unpaid,
                       max(si.due_date) AS last_due
                  FROM lending_schedule_items si
                  JOIN lending_loans l ON l.id = si.loan_id AND l.tenant_id = si.tenant_id
                 WHERE l.status = 'active' AND %2$s%3$s
                 GROUP BY si.loan_id
            )\
            """.formatted(UNPAID, COUNTING, s.loans("l", p));
    }

    // ---- 1. Borrowers starting to slip
    // ---------------------------------------------------------------------------

    /** The first missed or partly paid instalment after a clean record: the latest one due, in the last two weeks. */
    List<Finding> firstMiss(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("since", Date.valueOf(s.today().minusDays(FIRST_MISS_DAYS)));
        p.put("clean", CLEAN_BEFORE);
        String sql = "WITH " + balances(s, p) + """
            , items AS (
                SELECT si.loan_id, si.item_no, si.due_date, si.status, si.paid_on,
                       si.principal_due_minor + si.interest_due_minor + si.fees_due_minor AS due,
                       %s AS unpaid
                  FROM lending_schedule_items si
                  JOIN lending_loans l ON l.id = si.loan_id AND l.tenant_id = si.tenant_id
                 WHERE l.status = 'active' AND si.due_date < :today AND %s%s
            ), latest AS (
                SELECT DISTINCT ON (loan_id) loan_id, item_no, due_date, due, unpaid
                  FROM items ORDER BY loan_id, due_date DESC, item_no DESC
            ), earlier AS (
                SELECT i.loan_id, count(*) AS n,
                       bool_and(i.status = 'paid' AND i.paid_on IS NOT NULL AND i.paid_on <= i.due_date) AS clean
                  FROM items i JOIN latest t ON t.loan_id = i.loan_id
                 WHERE (i.due_date, i.item_no) < (t.due_date, t.item_no)
                 GROUP BY i.loan_id
            )
            SELECT t.loan_id, t.due_date, t.due, t.unpaid, e.n, coalesce(b.balance, 0) AS balance
              FROM latest t
              JOIN earlier e ON e.loan_id = t.loan_id
              LEFT JOIN bal b ON b.loan_id = t.loan_id
             WHERE e.clean AND e.n >= :clean AND t.unpaid > 0 AND t.due_date >= :since
            """.formatted(UNPAID, COUNTING, s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID loan = rs.getObject("loan_id", UUID.class);
                    long due = rs.getLong("due");
                    long unpaid = rs.getLong("unpaid");
                    long balance = rs.getLong("balance");
                    String what = unpaid < due ? "paid only part of the one" : "missed the one";
                    String text = Finding.loan(loan) + " paid its first " + rs.getInt("n")
                            + " instalments on time, then " + what
                            + " due " + day(rs.getDate("due_date").toLocalDate()) + ": "
                            + money(unpaid, s.currency())
                            + " unpaid. " + money(balance, s.currency()) + " is still owed.";
                    return new Finding("first_miss", "slipping", "medium", text, balance, 1, "loan", loan);
                })
                .list();
    }

    /** The last three paid instalments, each paid later than the one before, the latest 3 or more days late. */
    List<Finding> payingLater(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("since", Date.valueOf(s.today().minusDays(LATER_DAYS)));
        p.put("min", LATER_MIN);
        String sql = "WITH " + balances(s, p) + """
            , paid AS (
                SELECT si.loan_id, si.due_date, (si.paid_on - si.due_date) AS late,
                       row_number() OVER (PARTITION BY si.loan_id ORDER BY si.due_date DESC, si.item_no DESC) AS rn
                  FROM lending_schedule_items si
                  JOIN lending_loans l ON l.id = si.loan_id AND l.tenant_id = si.tenant_id
                 WHERE l.status = 'active' AND si.status = 'paid' AND si.paid_on IS NOT NULL%s
            ), last3 AS (
                SELECT loan_id, max(late) FILTER (WHERE rn = 1) AS l1, max(late) FILTER (WHERE rn = 2) AS l2,
                       max(late) FILTER (WHERE rn = 3) AS l3, max(due_date) FILTER (WHERE rn = 1) AS last_due
                  FROM paid WHERE rn <= 3 GROUP BY loan_id HAVING count(*) = 3
            )
            SELECT t.loan_id, t.l1, t.l2, t.l3, coalesce(b.balance, 0) AS balance
              FROM last3 t LEFT JOIN bal b ON b.loan_id = t.loan_id
             WHERE t.l1 > t.l2 AND t.l2 > t.l3 AND t.l1 >= :min AND t.last_due >= :since
               AND coalesce(b.balance, 0) > 0
            """.formatted(s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID loan = rs.getObject("loan_id", UUID.class);
                    long balance = rs.getLong("balance");
                    int latest = rs.getInt("l1");
                    String text = Finding.loan(loan) + " paid its last three instalments later each time ("
                            + list(List.of(
                                    Words.late(rs.getInt("l3")), Words.late(rs.getInt("l2")), Words.late(latest)))
                            + "). " + money(balance, s.currency()) + " is still owed.";
                    return new Finding(
                            "paying_later",
                            "slipping",
                            latest >= 14 ? "medium" : "low",
                            text,
                            balance,
                            1,
                            "loan",
                            loan);
                })
                .list();
    }

    /** A loan due to finish in the next 30 days with half or more of what was lent still owed. */
    List<Finding> endingWithBalance(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("soon", Date.valueOf(s.today().plusDays(ENDING_DAYS)));
        String sql = "WITH " + balances(s, p) + """
            SELECT b.loan_id, b.balance, b.last_due, l.principal_disbursed_minor AS lent
              FROM bal b JOIN lending_loans l ON l.id = b.loan_id
             WHERE b.last_due BETWEEN :today AND :soon AND b.balance > 0
               AND b.balance * 2 >= greatest(l.principal_disbursed_minor, 1)
            """;
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID loan = rs.getObject("loan_id", UUID.class);
                    long balance = rs.getLong("balance");
                    long lent = rs.getLong("lent");
                    LocalDate end = rs.getDate("last_due").toLocalDate();
                    String text = Finding.loan(loan) + " is due to finish on " + day(end) + " with "
                            + money(balance, s.currency()) + " still owed"
                            + (lent > 0
                                    ? ", " + percent(balance, lent) + "% of the " + money(lent, s.currency()) + " lent."
                                    : ".");
                    String severity = !end.isAfter(s.today().plusDays(14)) ? "high" : "medium";
                    return new Finding("ending_with_balance", "slipping", severity, text, balance, 1, "loan", loan);
                })
                .list();
    }

    // ---- 2. Missed-payment trends: product, branch and month given out
    // --------------------------------------------

    record Vintage(UUID product, UUID branch, LocalDate month, long loans, long behind, long owed) {}

    List<Finding> vintages(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("since", Date.valueOf(s.today().minusDays(VINTAGE_DAYS)));
        String sql = "WITH " + balances(s, p) + """
            , given AS (
                SELECT l.id, l.branch_id, pv.product_id, date_trunc('month', l.disbursed_on)::date AS month,
                       coalesce(b.balance, 0) AS balance,
                       (l.status = 'written_off' OR b.oldest_unpaid IS NOT NULL) AS behind
                  FROM lending_loans l
                  JOIN lending_loan_product_versions pv ON pv.id = l.product_version_id
                  LEFT JOIN bal b ON b.loan_id = l.id
                 WHERE l.status IN ('active', 'closed', 'written_off', 'restructured')
                   AND l.disbursed_on >= :since%s
            )
            SELECT product_id, branch_id, month, count(*) AS loans, count(*) FILTER (WHERE behind) AS behind,
                   coalesce(sum(balance) FILTER (WHERE behind), 0) AS owed
              FROM given GROUP BY product_id, branch_id, month
            """.formatted(s.loans("l", p));
        List<Vintage> rows = jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Vintage(
                        rs.getObject("product_id", UUID.class),
                        rs.getObject("branch_id", UUID.class),
                        rs.getDate("month").toLocalDate(),
                        rs.getLong("loans"),
                        rs.getLong("behind"),
                        rs.getLong("owed")))
                .list();
        return vintageFindings(rows, s.currency());
    }

    /** The groups well above the business's own share of loans behind; pure, for the unit test. */
    static List<Finding> vintageFindings(List<Vintage> rows, String currency) {
        long all = rows.stream().mapToLong(Vintage::loans).sum();
        long allBehind = rows.stream().mapToLong(Vintage::behind).sum();
        long norm = percent(allBehind, all);
        List<Finding> out = new ArrayList<>();
        for (Vintage v : rows) {
            boolean enough = v.loans() >= 3 && v.behind() >= 2 && v.behind() * 5 >= v.loans();
            // Twice the business's share or more, in integers: behind/loans >= 2 * allBehind/all.
            boolean twice = v.behind() * all >= 2 * allBehind * v.loans();
            if (!enough || !twice || all <= v.loans()) {
                continue;
            }
            long share = percent(v.behind(), v.loans());
            String text = "Loans of " + Finding.product(v.product()) + " at " + Finding.branch(v.branch())
                    + " given out in " + Words.month(v.month()) + ": " + v.behind() + " of " + v.loans()
                    + " are behind on payments (" + share + "%), against " + norm
                    + "% of all loans given out in the last 12 months. " + money(v.owed(), currency)
                    + " is owed on them.";
            boolean high = v.behind() * all >= 3 * allBehind * v.loans() || share >= 50;
            out.add(new Finding(
                    "vintage_arrears",
                    "trend",
                    high ? "high" : "medium",
                    text,
                    v.owed(),
                    (int) v.behind(),
                    "insights",
                    null));
        }
        return out;
    }

    // ---- 3. Loan officers: facts only
    // -----------------------------------------------------------------------------

    /** One officer's four weeks. */
    static final class Officer {
        long due;
        long paid;
        long newArrears;
        long writeOffs;
        long writtenOffMinor;
        long reschedules;
        long early;
        long earlyOwed;
    }

    List<Finding> officers(WatchScope s) {
        LocalDate from = s.today().minusDays(RECENT_DAYS);
        Map<UUID, Officer> by = new LinkedHashMap<>();
        Map<String, Object> p = new HashMap<>();
        p.put("from", Date.valueOf(from));
        p.put("today", Date.valueOf(s.today()));
        jdbc.sql("""
            SELECT l.officer_user_id AS officer,
                   sum(si.principal_due_minor + si.interest_due_minor + si.fees_due_minor) AS due,
                   sum(si.principal_paid_minor + si.interest_paid_minor + si.fees_paid_minor) AS paid
              FROM lending_schedule_items si
              JOIN lending_loans l ON l.id = si.loan_id AND l.tenant_id = si.tenant_id
             WHERE si.due_date >= :from AND si.due_date < :today AND l.status IN ('active', 'closed')
               AND si.status NOT IN ('restructured', 'written_off')%s
             GROUP BY l.officer_user_id
            """.formatted(s.loans("l", p)))
                .params(p)
                .query((rs, n) -> {
                    Officer o = by.computeIfAbsent(rs.getObject("officer", UUID.class), k -> new Officer());
                    o.due = rs.getLong("due");
                    o.paid = rs.getLong("paid");
                    return o;
                })
                .list();
        Map<String, Object> q = new HashMap<>();
        q.put("from", Date.valueOf(from));
        q.put("early_since", Date.valueOf(s.today().minusDays(EARLY_DAYS)));
        q.put("early_late", Date.valueOf(s.today().minusDays(EARLY_LATE_DAYS)));
        jdbc.sql("WITH " + balances(s, q) + """
            SELECT l.officer_user_id AS officer,
                   count(*) FILTER (WHERE b.oldest_unpaid >= :from) AS new_arrears,
                   count(*) FILTER (WHERE l.disbursed_on >= :early_since
                                      AND b.oldest_unpaid <= :early_late) AS early,
                   coalesce(sum(b.balance) FILTER (WHERE l.disbursed_on >= :early_since
                                                    AND b.oldest_unpaid <= :early_late), 0) AS early_owed
              FROM bal b JOIN lending_loans l ON l.id = b.loan_id
             GROUP BY l.officer_user_id
            """)
                .params(q)
                .query((rs, n) -> {
                    Officer o = by.computeIfAbsent(rs.getObject("officer", UUID.class), k -> new Officer());
                    o.newArrears = rs.getLong("new_arrears");
                    o.early = rs.getLong("early");
                    o.earlyOwed = rs.getLong("early_owed");
                    return o;
                })
                .list();
        Map<String, Object> w = new HashMap<>();
        w.put("from", Date.valueOf(from));
        w.put("today", Date.valueOf(s.today()));
        jdbc.sql("""
            SELECT l.officer_user_id AS officer, count(DISTINCT l.id) AS loans, coalesce(sum(t.amount_minor), 0) AS amount
              FROM lending_loan_transactions t
              JOIN lending_loans l ON l.id = t.loan_id AND l.tenant_id = t.tenant_id
             WHERE t.txn_type = 'write_off' AND t.value_date >= :from AND t.value_date <= :today
               AND NOT EXISTS (SELECT 1 FROM lending_loan_transactions r
                                WHERE r.reverses_txn_id = t.id AND r.tenant_id = t.tenant_id)%s
             GROUP BY l.officer_user_id
            """.formatted(s.loans("l", w)))
                .params(w)
                .query((rs, n) -> {
                    Officer o = by.computeIfAbsent(rs.getObject("officer", UUID.class), k -> new Officer());
                    o.writeOffs = rs.getLong("loans");
                    o.writtenOffMinor = rs.getLong("amount");
                    return o;
                })
                .list();
        Map<String, Object> r = new HashMap<>();
        r.put("from", Date.valueOf(from));
        r.put("today", Date.valueOf(s.today()));
        jdbc.sql("""
            SELECT l.officer_user_id AS officer, count(*) AS n
              FROM lending_loans l
             WHERE l.restructured_on >= :from AND l.restructured_on <= :today%s
             GROUP BY l.officer_user_id
            """.formatted(s.loans("l", r)))
                .params(r)
                .query((rs, n) -> {
                    Officer o = by.computeIfAbsent(rs.getObject("officer", UUID.class), k -> new Officer());
                    o.reschedules = rs.getLong("n");
                    return o;
                })
                .list();
        return officerFindings(by, staff.platformStaff(), s.currency());
    }

    /**
     * The officers whose collections are well below the business's, or with two or more early defaults; pure. Loans in the name of
     * one of {@code ours} (the platform's staff who set the business up) count for the business, but no fact is told of them.
     */
    static List<Finding> officerFindings(Map<UUID, Officer> by, Set<UUID> ours, String currency) {
        long due = by.values().stream().mapToLong(o -> o.due).sum();
        long paid = by.values().stream().mapToLong(o -> o.paid).sum();
        long norm = percent(paid, due);
        List<Finding> out = new ArrayList<>();
        for (Map.Entry<UUID, Officer> e : by.entrySet()) {
            Officer o = e.getValue();
            long rate = percent(o.paid, o.due);
            boolean low = o.due > 0 && o.paid < o.due && rate + OFFICER_GAP_POINTS <= norm && due > o.due;
            boolean early = o.early >= 2;
            if ((!low && !early) || ours.contains(e.getKey())) {
                continue;
            }
            StringBuilder text = new StringBuilder(Finding.officer(e.getKey()));
            if (o.due > 0) {
                text.append(" collected ")
                        .append(money(o.paid, currency))
                        .append(" of ")
                        .append(money(o.due, currency))
                        .append(" due in the last 4 weeks (")
                        .append(rate)
                        .append("%; the business as a whole ")
                        .append(norm)
                        .append("%).");
            } else {
                text.append(" had nothing due in the last 4 weeks.");
            }
            List<String> facts = new ArrayList<>();
            if (o.newArrears > 0) {
                facts.add(count(o.newArrears, "of their loans fell behind", "of their loans fell behind"));
            }
            if (o.writeOffs > 0) {
                facts.add(count(o.writeOffs, "was written off", "were written off") + " ("
                        + money(o.writtenOffMinor, currency) + ")");
            }
            if (o.reschedules > 0) {
                facts.add(count(o.reschedules, "was rescheduled", "were rescheduled"));
            }
            if (!facts.isEmpty()) {
                text.append(" In the same 4 weeks ").append(list(facts)).append('.');
            }
            if (o.early > 0) {
                text.append(' ')
                        .append(count(o.early, "loan", "loans"))
                        .append(" they gave out in the last 6 months ")
                        .append(o.early == 1 ? "is" : "are")
                        .append(" already over 30 days late, with ")
                        .append(money(o.earlyOwed, currency))
                        .append(" owed.");
            }
            long atRisk = Math.max(0, o.due - o.paid) + o.earlyOwed;
            out.add(new Finding(
                    "officer_facts",
                    "officer",
                    o.early >= 3 ? "high" : "medium",
                    text.toString(),
                    atRisk,
                    (int) (o.newArrears + o.early),
                    "insights",
                    null));
        }
        return out;
    }

    // ---- 4. Cash discipline
    // ----------------------------------------------------------------------------------------

    record Cashier(UUID who, long receipts, long reversed, long reversedMinor) {}

    /** Cash receipts later reversed, by the person who recorded them, against the business's share. */
    List<Finding> receiptsReversed(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("from", Date.valueOf(s.today().minusDays(RECENT_DAYS)));
        p.put("today", Date.valueOf(s.today()));
        String sql = """
            SELECT who, count(*) AS receipts, count(*) FILTER (WHERE reversed) AS reversed,
                   coalesce(sum(amount_minor) FILTER (WHERE reversed), 0) AS reversed_minor
              FROM (SELECT o.recorded_by AS who, o.amount_minor,
                           EXISTS (SELECT 1 FROM lending_loan_transactions r
                                    WHERE r.reverses_txn_id = o.id AND r.tenant_id = o.tenant_id) AS reversed
                      FROM lending_loan_transactions o
                      JOIN lending_loans l ON l.id = o.loan_id AND l.tenant_id = o.tenant_id
                     WHERE o.txn_type IN ('repayment', 'recovery') AND o.payment_method_key = 'cash'
                       AND NOT o.is_historic AND o.recorded_by IS NOT NULL
                       AND o.value_date >= :from AND o.value_date <= :today%s) x
             GROUP BY who
            """.formatted(s.loans("l", p));
        List<Cashier> rows = jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Cashier(
                        rs.getObject("who", UUID.class),
                        rs.getLong("receipts"),
                        rs.getLong("reversed"),
                        rs.getLong("reversed_minor")))
                .list();
        return reversedFindings(rows, s.currency());
    }

    /** Pure, for the unit test. */
    static List<Finding> reversedFindings(List<Cashier> rows, String currency) {
        long all = rows.stream().mapToLong(Cashier::receipts).sum();
        long allReversed = rows.stream().mapToLong(Cashier::reversed).sum();
        List<Finding> out = new ArrayList<>();
        for (Cashier c : rows) {
            boolean enough = c.reversed() >= REVERSED_MIN && c.reversed() * 10 >= c.receipts();
            // Twice the business's share, unless this person records all the business's cash.
            boolean twice = all == c.receipts() || c.reversed() * all >= 2 * allReversed * c.receipts();
            if (!enough || !twice) {
                continue;
            }
            String text = Finding.officer(c.who()) + " recorded "
                    + count(c.receipts(), "cash payment", "cash payments")
                    + " in the last 4 weeks and " + c.reversed() + " of them ("
                    + money(c.reversedMinor(), currency)
                    + ") were later reversed: " + percent(c.reversed(), c.receipts()) + "%, against "
                    + percent(allReversed, all) + "% across the business.";
            out.add(new Finding(
                    "receipts_reversed",
                    "cash",
                    "high",
                    text,
                    c.reversedMinor(),
                    (int) c.reversed(),
                    "insights",
                    null));
        }
        return out;
    }

    /** Cash receipts entered 3 or more days after the date they carry, three or more by one person in four weeks. */
    List<Finding> backDated(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        LocalDate from = s.today().minusDays(RECENT_DAYS);
        p.put("from", Timestamp.from(from.atStartOfDay(s.zone()).toInstant()));
        p.put("zone", s.zone().getId());
        p.put("days", BACK_DATED_DAYS);
        p.put("min", BACK_DATED_MIN);
        String sql = """
            SELECT o.recorded_by AS who, count(*) AS n, sum(o.amount_minor) AS amount,
                   max((o.created_at AT TIME ZONE :zone)::date - o.value_date) AS most
              FROM lending_loan_transactions o
              JOIN lending_loans l ON l.id = o.loan_id AND l.tenant_id = o.tenant_id
             WHERE o.txn_type IN ('repayment', 'recovery') AND o.payment_method_key = 'cash' AND NOT o.is_historic
               AND o.recorded_by IS NOT NULL AND o.created_at >= :from
               AND (o.created_at AT TIME ZONE :zone)::date - o.value_date >= :days%s
             GROUP BY o.recorded_by
            HAVING count(*) >= :min
            """.formatted(s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID who = rs.getObject("who", UUID.class);
                    long amount = rs.getLong("amount");
                    int count = rs.getInt("n");
                    String text = Finding.officer(who) + " entered " + count(count, "cash payment", "cash payments")
                            + " ("
                            + money(amount, s.currency()) + ") in the last 4 weeks dated " + BACK_DATED_DAYS
                            + " or more days before the day they were entered, up to " + rs.getInt("most")
                            + " days.";
                    return new Finding("back_dated_receipts", "cash", "medium", text, amount, count, "insights", null);
                })
                .list();
    }

    // ---- 5. Risky patterns
    // -----------------------------------------------------------------------------------------

    /** Active loans rescheduled or renewed twice or more: the chain of loans each was moved from. */
    List<Finding> repeatReschedules(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        String sql = "WITH RECURSIVE " + balances(s, p) + """
            , chain AS (
                SELECT l.id AS loan_id, l.restructured_from_loan_id AS prev, 1 AS depth
                  FROM lending_loans l
                 WHERE l.status = 'active' AND l.restructured_from_loan_id IS NOT NULL%s
                UNION ALL
                SELECT c.loan_id, e.restructured_from_loan_id, c.depth + 1
                  FROM chain c JOIN lending_loans e ON e.id = c.prev
                 WHERE e.restructured_from_loan_id IS NOT NULL AND c.depth < 50
            ), times AS (
                SELECT loan_id, max(depth) AS times FROM chain GROUP BY loan_id
            )
            SELECT t.loan_id, t.times, coalesce(b.balance, 0) AS balance
              FROM times t LEFT JOIN bal b ON b.loan_id = t.loan_id
             WHERE t.times >= 2
            """.formatted(s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID loan = rs.getObject("loan_id", UUID.class);
                    int times = rs.getInt("times");
                    long balance = rs.getLong("balance");
                    String text = Finding.loan(loan) + " has been rescheduled " + times + " times; "
                            + money(balance, s.currency()) + " is still owed.";
                    return new Finding(
                            "repeat_reschedules",
                            "risk",
                            times >= 3 ? "high" : "medium",
                            text,
                            balance,
                            times,
                            "loan",
                            loan);
                })
                .list();
    }

    /** A borrower with two or more active loans at once. */
    List<Finding> severalLoans(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        String sql = "WITH " + balances(s, p) + """
            SELECT l.member_id, count(*) AS n, coalesce(sum(b.balance), 0) AS owed
              FROM lending_loans l LEFT JOIN bal b ON b.loan_id = l.id
             WHERE l.status = 'active'%s
             GROUP BY l.member_id
            HAVING count(*) >= 2
            """.formatted(s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID member = rs.getObject("member_id", UUID.class);
                    int loans = rs.getInt("n");
                    long owed = rs.getLong("owed");
                    String text = Finding.member(member) + " has " + loans + " active loans at once, owing "
                            + money(owed, s.currency()) + " in all.";
                    return new Finding(
                            "several_loans",
                            "risk",
                            loans >= 3 ? "medium" : "low",
                            text,
                            owed,
                            loans,
                            "member",
                            member);
                })
                .list();
    }

    /** A loan given out in the last 90 days above its product's limit. */
    List<Finding> aboveLimit(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("since", Date.valueOf(s.today().minusDays(NEW_LOAN_DAYS)));
        String sql = "WITH " + balances(s, p) + """
            SELECT l.id, l.principal_disbursed_minor AS lent, pv.max_principal_minor AS cap, pv.product_id,
                   coalesce(b.balance, 0) AS balance
              FROM lending_loans l
              JOIN lending_loan_product_versions pv ON pv.id = l.product_version_id
              LEFT JOIN bal b ON b.loan_id = l.id
             WHERE l.status = 'active' AND l.disbursed_on >= :since
               AND l.principal_disbursed_minor > pv.max_principal_minor%s
            """.formatted(s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID loan = rs.getObject("id", UUID.class);
                    long balance = rs.getLong("balance");
                    String text = Finding.loan(loan) + " was given out at " + money(rs.getLong("lent"), s.currency())
                            + ", above the " + money(rs.getLong("cap"), s.currency()) + " limit of "
                            + Finding.product(rs.getObject("product_id", UUID.class)) + ". "
                            + money(balance, s.currency())
                            + " is still owed.";
                    return new Finding("above_limit", "risk", "high", text, balance, 1, "loan", loan);
                })
                .list();
    }

    /** A loan given out in the last 90 days with no active guarantor, of a product that asks for one. */
    List<Finding> noGuarantor(WatchScope s) {
        Map<String, Object> p = new HashMap<>();
        p.put("since", Date.valueOf(s.today().minusDays(NEW_LOAN_DAYS)));
        String sql = "WITH " + balances(s, p) + """
            SELECT l.id, pv.product_id, coalesce(b.balance, 0) AS balance
              FROM lending_loans l
              JOIN lending_loan_product_versions pv ON pv.id = l.product_version_id
              LEFT JOIN bal b ON b.loan_id = l.id
             WHERE l.status = 'active' AND l.disbursed_on >= :since AND pv.requires_guarantor
               AND NOT EXISTS (SELECT 1 FROM lending_loan_guarantors g
                                WHERE g.loan_id = l.id AND g.tenant_id = l.tenant_id AND g.status = 'active')%s
            """.formatted(s.loans("l", p));
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID loan = rs.getObject("id", UUID.class);
                    long balance = rs.getLong("balance");
                    String text = Finding.loan(loan) + " has no guarantor recorded, although "
                            + Finding.product(rs.getObject("product_id", UUID.class)) + " asks for one. "
                            + money(balance, s.currency()) + " is still owed.";
                    return new Finding("no_guarantor", "risk", "medium", text, balance, 1, "loan", loan);
                })
                .list();
    }

    // ---- Names
    // ----------------------------------------------------------------------------------------------------

    /**
     * What each token stands for on the owner's screen, read now: a staff user's name, a loan's number, a member's name
     * (or number when the name was erased), a product's and a branch's name. A token that names nothing in this business
     * is left out, so the caller shows a neutral word.
     */
    Map<String, String> names(Set<String> tokens) {
        Map<Character, List<UUID>> ids = new HashMap<>();
        for (String t : tokens) {
            ids.computeIfAbsent(t.charAt(0), k -> new ArrayList<>()).add(UUID.fromString(t.substring(2)));
        }
        Map<String, String> out = new HashMap<>();
        read(out, 'o', ids, "SELECT id, coalesce(full_name, '') AS name FROM users");
        read(out, 'l', ids, "SELECT id, 'Loan ' || loan_no AS name FROM lending_loans");
        read(
                out,
                'm',
                ids,
                "SELECT id, coalesce(nullif(full_name, ''), 'Member ' || member_no) AS name FROM" + " lending_members");
        read(out, 'p', ids, "SELECT id, name FROM lending_loan_products");
        read(out, 'b', ids, "SELECT id, name FROM branches");
        return out;
    }

    private void read(Map<String, String> out, char kind, Map<Character, List<UUID>> ids, String select) {
        List<UUID> wanted = ids.get(kind);
        if (wanted == null || wanted.isEmpty()) {
            return;
        }
        jdbc.sql(select + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id IN (:ids)")
                .param("ids", wanted)
                .query((rs, n) -> {
                    String name = rs.getString("name");
                    if (name != null && !name.isBlank()) {
                        out.put(kind + ":" + rs.getObject("id", UUID.class), name);
                    }
                    return name;
                })
                .list();
    }
}
