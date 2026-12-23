package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.identity.StaffDirectory;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.insights.InsightsFigures;
import com.rincoltech.bms.lending.insights.InsightsFigures.PortfolioScope;
import com.rincoltech.bms.lending.insights.LoanRecords;
import com.rincoltech.bms.lending.investments.InvestmentMetrics;
import com.rincoltech.bms.lending.savings.SavingsMetrics;
import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link LoanRecords} over the live loan tables, in the scope the Insights page gives the signed-in person. What is unpaid is
 * counted as {@link Positions} counts it, so an answer and the page behind it say the same. Read only, plain SQL, under
 * row-level security (ADR-030 decision 1).
 */
@Service
class LoanRecordsService implements LoanRecords {

    private static final String MEMBERS_READ = "lending.members.read";
    private static final String MEMBERS_CONTACT = "lending.members.contact";
    private static final String SAVINGS_READ = "lending.savings.read";
    private static final String INVESTMENTS_READ = "lending.investments.read";

    private static final String UNPAID = """
        (si.principal_due_minor - si.principal_paid_minor)
          + (si.interest_due_minor - si.interest_paid_minor - si.interest_waived_minor)
          + (si.fees_due_minor - si.fees_paid_minor - si.fees_waived_minor)""";

    private static final String NOT_REVERSED =
            " AND NOT EXISTS (SELECT 1 FROM lending_loan_transactions r WHERE r.reverses_txn_id = t.id)";

    private final JdbcClient jdbc;
    private final InsightsFigures figures;
    private final SavingsMetrics savings;
    private final InvestmentMetrics investments;
    private final Branches branches;
    private final StaffDirectory staff;
    private final CurrentTenant tenant;

    LoanRecordsService(
            JdbcClient jdbc,
            InsightsFigures figures,
            SavingsMetrics savings,
            InvestmentMetrics investments,
            Branches branches,
            StaffDirectory staff,
            CurrentTenant tenant) {
        this.jdbc = jdbc;
        this.figures = figures;
        this.savings = savings;
        this.investments = investments;
        this.branches = branches;
        this.staff = staff;
        this.tenant = tenant;
    }

    /** The caller's own scope, narrowed to one branch when asked; refuses a caller without {@code lending.insights.read}. */
    private Scope scope(UUID branchId) {
        PortfolioScope asked = figures.scope(null, null, branchId == null ? null : List.of(branchId), null, null);
        LocalDate today = asked.today();
        return new Scope(
                today,
                today,
                today,
                asked.branchIds(),
                asked.officerId(),
                null,
                tenant.profile().currency());
    }

    private static LocalDate date(ResultSet rs, String column) throws SQLException {
        Date d = rs.getDate(column);
        return d == null ? null : d.toLocalDate();
    }

    private static UUID id(ResultSet rs, String column) throws SQLException {
        return rs.getObject(column, UUID.class);
    }

    private static Map<String, Object> range(LocalDate from, LocalDate to) {
        if (from.isAfter(to)) {
            throw ApiException.rule("invalid_range", "The range starts on or before its end.");
        }
        if (ChronoUnit.DAYS.between(from, to) >= MAX_DAYS) {
            throw ApiException.rule("range_too_long", "Choose a shorter range.");
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("from", Date.valueOf(from));
        p.put("to", Date.valueOf(to));
        return p;
    }

    @Override
    @Transactional(readOnly = true)
    public Reach reach() {
        Scope s = scope(null);
        Map<UUID, String> open = new LinkedHashMap<>();
        boolean all = true;
        int places = 0;
        for (Branches.Branch b : branches.all()) {
            if (s.branchIds() != null && !s.branchIds().contains(b.id())) {
                // A closed branch can still have loans running.
                all = false;
                continue;
            }
            places++;
            if (b.active()) {
                open.put(b.id(), b.name());
            }
        }
        return new Reach(
                s.today(),
                s.currency(),
                open,
                all && s.officerId() == null,
                places,
                s.officerId() != null,
                completeSince(s));
    }

    /** As the morning brief reads it: the day the first loan was entered, or the last day loans were brought in, the later. */
    private LocalDate completeSince(Scope s) {
        if (s.empty()) {
            return null;
        }
        ZoneId zone = tenant.profile().timezone();
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("zone", zone.getId());
        String sql = """
                SELECT greatest((min(l.created_at) AT TIME ZONE :zone)::date,
                                max(l.brought_in_on) FILTER (WHERE l.status <> 'cancelled')) AS since
                  FROM lending_loans l WHERE l.status <> 'draft'""" + s.loanFilter("l", p);
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new LocalDate[] {date(rs, "since")})
                .single()[0];
    }

    @Override
    @Transactional(readOnly = true)
    public List<Running> running(UUID branchId) {
        return running(scope(branchId), null);
    }

    private List<Running> running(Scope s, UUID memberId) {
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("today", Date.valueOf(s.today()));
        String filter = s.loanFilter("l", p);
        if (memberId != null) {
            filter += " AND l.member_id = :member";
            p.put("member", memberId);
        }
        String sql =
                "WITH items AS (SELECT si.loan_id, si.due_date, " + UNPAID + """
                 AS unpaid
                  FROM lending_schedule_items si JOIN lending_loans l ON l.id = si.loan_id
                 WHERE l.status = 'active'""" + filter + """
                ), sums AS (
                    SELECT loan_id, sum(unpaid) AS owed,
                           coalesce(sum(unpaid) FILTER (WHERE due_date < :today), 0) AS late,
                           min(due_date) FILTER (WHERE due_date < :today AND unpaid > 0) AS oldest,
                           min(due_date) FILTER (WHERE due_date >= :today AND unpaid > 0) AS next_due,
                           max(due_date) FILTER (WHERE unpaid > 0) AS last_due
                      FROM items GROUP BY loan_id
                )
                SELECT l.id, l.member_id, l.branch_id, l.officer_user_id, l.principal_disbursed_minor, l.disbursed_on,
                       s.owed, s.late, s.oldest, s.next_due, s.last_due,
                       (SELECT coalesce(sum(i.unpaid), 0) FROM items i
                         WHERE i.loan_id = l.id AND i.due_date = s.next_due) AS next_minor,
                       (SELECT max(t.value_date) FROM lending_loan_transactions t
                         WHERE t.loan_id = l.id AND t.txn_type = 'repayment'\
                """ + NOT_REVERSED + """
                ) AS last_paid
                  FROM sums s JOIN lending_loans l ON l.id = s.loan_id
                 ORDER BY l.loan_no
                """;
        Set<UUID> ours = staff.platformStaff();
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Running(
                        id(rs, "id"),
                        id(rs, "member_id"),
                        id(rs, "branch_id"),
                        officer(ours, id(rs, "officer_user_id")),
                        rs.getLong("principal_disbursed_minor"),
                        date(rs, "disbursed_on"),
                        rs.getLong("owed"),
                        rs.getLong("late"),
                        date(rs, "oldest"),
                        date(rs, "next_due"),
                        rs.getLong("next_minor"),
                        date(rs, "last_due"),
                        date(rs, "last_paid")))
                .list();
    }

    private static UUID officer(Set<UUID> ours, UUID id) {
        return id == null || ours.contains(id) ? null : id;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Due> due(LocalDate from, LocalDate to, UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = range(from, to);
        String sql = "SELECT l.id, l.member_id, si.due_date, sum(" + UNPAID + """
                ) AS unpaid
                  FROM lending_schedule_items si JOIN lending_loans l ON l.id = si.loan_id
                 WHERE l.status = 'active' AND si.due_date BETWEEN :from AND :to""" + s.loanFilter("l", p)
                + " GROUP BY l.id, l.member_id, l.loan_no, si.due_date HAVING sum(" + UNPAID
                + ") > 0 ORDER BY si.due_date, l.loan_no";
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) ->
                        new Due(id(rs, "id"), id(rs, "member_id"), date(rs, "due_date"), rs.getLong("unpaid")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Settled> settled(LocalDate from, LocalDate to, UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = range(from, to);
        String paid = "(si.principal_paid_minor + si.interest_paid_minor + si.fees_paid_minor)";
        String sql = "SELECT l.id, l.officer_user_id, sum(" + paid + """
                ) AS paid
                  FROM lending_schedule_items si JOIN lending_loans l ON l.id = si.loan_id
                 WHERE l.status IN ('active', 'closed') AND si.due_date BETWEEN :from AND :to""" + s.loanFilter("l", p)
                + " GROUP BY l.id, l.officer_user_id, l.loan_no HAVING sum(" + paid + ") > 0 ORDER BY l.loan_no";
        Set<UUID> ours = staff.platformStaff();
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) ->
                        new Settled(id(rs, "id"), officer(ours, id(rs, "officer_user_id")), rs.getLong("paid")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Paid> paid(LocalDate from, LocalDate to, UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = range(from, to);
        String sql = """
                SELECT l.id, l.member_id, l.branch_id, l.officer_user_id, sum(t.amount_minor) AS amount,
                       count(*) AS payments, max(t.value_date) AS last_on
                  FROM lending_loan_transactions t JOIN lending_loans l ON l.id = t.loan_id
                 WHERE t.txn_type IN ('repayment', 'recovery') AND t.value_date BETWEEN :from AND :to\
                """ + NOT_REVERSED + s.loanFilter("l", p)
                + " GROUP BY l.id, l.member_id, l.branch_id, l.officer_user_id, l.loan_no ORDER BY l.loan_no";
        Set<UUID> ours = staff.platformStaff();
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Paid(
                        id(rs, "id"),
                        id(rs, "member_id"),
                        id(rs, "branch_id"),
                        officer(ours, id(rs, "officer_user_id")),
                        rs.getLong("amount"),
                        rs.getInt("payments"),
                        date(rs, "last_on")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Lent> lent(LocalDate from, LocalDate to, UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = range(from, to);
        String sql = """
                SELECT l.id, l.member_id, l.branch_id, l.officer_user_id, min(t.value_date) AS lent_on,
                       sum(t.amount_minor) AS amount
                  FROM lending_loan_transactions t JOIN lending_loans l ON l.id = t.loan_id
                 WHERE t.txn_type = 'disbursement' AND t.value_date BETWEEN :from AND :to\
                """ + NOT_REVERSED + s.loanFilter("l", p)
                + " GROUP BY l.id, l.member_id, l.branch_id, l.officer_user_id, l.loan_no ORDER BY 5, l.loan_no";
        Set<UUID> ours = staff.platformStaff();
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Lent(
                        id(rs, "id"),
                        id(rs, "member_id"),
                        id(rs, "branch_id"),
                        officer(ours, id(rs, "officer_user_id")),
                        date(rs, "lent_on"),
                        rs.getLong("amount")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Asked> applications(UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("zone", tenant.profile().timezone().getId());
        String sql = """
                SELECT l.id, l.member_id, l.branch_id, l.status,
                       coalesce(l.approved_principal_minor, l.requested_principal_minor) AS amount,
                       (l.submitted_at AT TIME ZONE :zone)::date AS sent_on
                  FROM lending_loans l
                 WHERE l.status IN ('submitted', 'appraised', 'approved')""" + s.loanFilter("l", p) + " ORDER BY l.submitted_at NULLS LAST, l.loan_no";
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Asked(
                        id(rs, "id"),
                        id(rs, "member_id"),
                        id(rs, "branch_id"),
                        rs.getString("status"),
                        rs.getLong("amount"),
                        date(rs, "sent_on")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Closed> closed(LocalDate from, LocalDate to, UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = range(from, to);
        String sql = """
                SELECT l.id, l.member_id, l.closed_on, l.principal_disbursed_minor,
                       EXISTS (SELECT 1 FROM lending_loans o WHERE o.member_id = l.member_id AND o.status = 'active') AS another
                  FROM lending_loans l
                 WHERE l.status = 'closed' AND l.closed_on BETWEEN :from AND :to""" + s.loanFilter("l", p) + " ORDER BY l.closed_on DESC, l.loan_no";
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Closed(
                        id(rs, "id"),
                        id(rs, "member_id"),
                        date(rs, "closed_on"),
                        rs.getLong("principal_disbursed_minor"),
                        rs.getBoolean("another")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Promise> promises(UUID branchId) {
        return promises(scope(branchId), null);
    }

    @Override
    @Transactional(readOnly = true)
    public Kept kept(LocalDate from, LocalDate to, UUID branchId) {
        Scope s = scope(branchId);
        if (s.empty()) {
            return new Kept(0, 0);
        }
        Map<String, Object> p = range(from, to);
        return jdbc.sql("""
                        SELECT count(*) FILTER (WHERE a.promise_status = 'kept') AS kept,
                               count(*) FILTER (WHERE a.promise_status = 'broken') AS broken
                          FROM lending_collection_actions a JOIN lending_loans l ON l.id = a.loan_id
                         WHERE a.promise_settled_on BETWEEN :from AND :to""" + s.loanFilter("l", p))
                .params(p)
                .query((rs, n) -> new Kept(rs.getInt("kept"), rs.getInt("broken")))
                .single();
    }

    private List<Promise> promises(Scope s, UUID memberId) {
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        String filter = s.loanFilter("l", p);
        if (memberId != null) {
            filter += " AND l.member_id = :member";
            p.put("member", memberId);
        }
        return jdbc.sql("""
                        SELECT l.id, l.member_id, a.promised_date, a.promised_amount_minor
                          FROM lending_collection_actions a JOIN lending_loans l ON l.id = a.loan_id
                         WHERE a.promise_status = 'pending' AND l.status = 'active'""" + filter + " ORDER BY a.promised_date, l.loan_no")
                .params(p)
                .query((rs, n) -> new Promise(
                        id(rs, "id"),
                        id(rs, "member_id"),
                        date(rs, "promised_date"),
                        rs.getLong("promised_amount_minor")))
                .list();
    }

    @Override
    @Transactional(readOnly = true)
    public Story story(UUID memberId) {
        Scope s = scope(null);
        UUID branch = jdbc.sql("SELECT branch_id FROM lending_members WHERE id = ?")
                .param(memberId)
                .query(UUID.class)
                .optional()
                .orElse(null);
        if (branch == null || !CurrentPrincipal.require().may(MEMBERS_READ, branch)) {
            return null;
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("member", memberId);
        p.put("today", Date.valueOf(s.today()));
        String mine = " l.member_id = :member" + (s.empty() ? " AND false" : s.loanFilter("l", p));
        long[] loans = jdbc.sql("""
                        SELECT count(*) FILTER (WHERE l.status = 'closed') AS closed,
                               coalesce(sum(l.principal_disbursed_minor) FILTER (WHERE l.status = 'closed'), 0) AS amount,
                               count(*) FILTER (WHERE l.status = 'written_off') AS written_off
                          FROM lending_loans l WHERE""" + mine)
                .params(p)
                .query((rs, n) -> new long[] {rs.getLong("closed"), rs.getLong("amount"), rs.getLong("written_off")})
                .single();
        Map<Boolean, Habit> habit = new LinkedHashMap<>();
        jdbc.sql("""
                        SELECT l.status = 'active' AS runs,
                               count(*) FILTER (WHERE si.status = 'paid' AND si.paid_on IS NOT NULL) AS paid,
                               count(*) FILTER (WHERE si.status = 'paid' AND si.paid_on <= si.due_date) AS on_time,
                               count(*) FILTER (WHERE l.status IN ('active', 'written_off') AND """ + " " + UNPAID + " > 0) AS unpaid " + """
                          FROM lending_schedule_items si JOIN lending_loans l ON l.id = si.loan_id
                         WHERE si.due_date < :today AND""" + mine + " GROUP BY 1")
                .params(p)
                .query((rs, n) -> habit.put(
                        rs.getBoolean("runs"), new Habit(rs.getInt("paid"), rs.getInt("on_time"), rs.getInt("unpaid"))))
                .list();
        // Loan by loan: what was paid on one that is closed must never read as paid on the one that runs.
        Map<UUID, PaidLoan> paid = new LinkedHashMap<>();
        jdbc.sql("""
                        SELECT t.loan_id, l.status, t.value_date, sum(t.amount_minor) AS amount
                          FROM lending_loan_transactions t JOIN lending_loans l ON l.id = t.loan_id
                         WHERE t.txn_type IN ('repayment', 'recovery')""" + NOT_REVERSED + " AND" + mine
                        + " GROUP BY t.loan_id, l.status, t.value_date ORDER BY t.value_date DESC, t.loan_id")
                .params(p)
                .query((rs, n) -> paid.merge(
                        id(rs, "loan_id"),
                        new PaidLoan(
                                id(rs, "loan_id"),
                                switch (rs.getString("status")) {
                                    case "active" -> "running";
                                    case "written_off" -> "written_off";
                                    case "restructured" -> "renewed";
                                    default -> "closed";
                                },
                                rs.getLong("amount"),
                                date(rs, "value_date"),
                                rs.getLong("amount")),
                        (last, before) -> new PaidLoan(
                                last.loanId(),
                                last.state(),
                                last.minor() + before.minor(),
                                last.lastOn(),
                                last.lastMinor())))
                .list();
        Habit none = new Habit(0, 0, 0);
        return new Story(
                memberId,
                running(s, memberId),
                (int) loans[0],
                loans[1],
                (int) loans[2],
                habit.getOrDefault(true, none),
                habit.getOrDefault(false, none),
                List.copyOf(paid.values()),
                promises(s, memberId));
    }

    @Override
    @Transactional(readOnly = true)
    public Others others(LocalDate from, LocalDate to) {
        Scope s = scope(null);
        if (s.officerId() != null) {
            return null;
        }
        List<UUID> savingsIn = where(SAVINGS_READ, s);
        List<UUID> investmentsIn = where(INVESTMENTS_READ, s);
        boolean seesSavings = savingsIn == null || !savingsIn.isEmpty();
        boolean seesInvestments = investmentsIn == null || !investmentsIn.isEmpty();
        boolean saves = seesSavings && exists("lending_savings_accounts");
        boolean invests = seesInvestments && exists("lending_investments");
        Map<String, Long> kept = new HashMap<>();
        if (saves) {
            savings.metrics(from, to, savingsIn).forEach(m -> kept.put(m.key(), m.value()));
        }
        long invested = 0;
        InvestmentMetrics.Ended ended = new InvestmentMetrics.Ended(0, 0, null);
        int next = 0;
        long nextMinor = 0;
        if (invests) {
            invested = investments.metrics(from, to, investmentsIn).stream()
                    .filter(m -> m.key().equals(InvestmentMetrics.KEY + ".balance"))
                    .mapToLong(InvestmentMetrics.Metric::value)
                    .sum();
            ended = investments.ended(s.today(), investmentsIn);
            for (InvestmentMetrics.LadderBucket b : investments.maturityLadder(s.today(), investmentsIn)) {
                if (b.bucket().equals("0_7") || b.bucket().equals("8_30")) {
                    next += b.count();
                    nextMinor += b.totalMinor();
                }
            }
        }
        return new Others(
                saves,
                seesSavings,
                savingsIn,
                kept.getOrDefault("savings.balances", 0L),
                kept.getOrDefault("savings.inflows", 0L),
                kept.getOrDefault("savings.outflows", 0L),
                invests,
                seesInvestments,
                investmentsIn,
                invested,
                ended.count(),
                ended.totalMinor(),
                ended.firstOn(),
                next,
                nextMinor);
    }

    @Override
    @Transactional(readOnly = true)
    public Long owedToInvestors(LocalDate until) {
        Scope s = scope(null);
        List<UUID> in = where(INVESTMENTS_READ, s);
        if (s.officerId() != null || (in != null && in.isEmpty())) {
            return null;
        }
        return investments.owedBy(s.today(), until, in);
    }

    /** The branches of the caller's own scope where they hold another permission too; null for all, empty for none. */
    private static List<UUID> where(String permission, Scope s) {
        return s.empty() ? List.of() : CurrentPrincipal.require().branchFilter(permission, s.branchIds());
    }

    private boolean exists(String table) {
        return Boolean.TRUE.equals(jdbc.sql("SELECT EXISTS (SELECT 1 FROM " + table + ")")
                .query(Boolean.class)
                .single());
    }

    @Override
    @Transactional(readOnly = true)
    public Directory directory() {
        Scope s = scope(null);
        Principal me = CurrentPrincipal.require();
        List<Named> members = jdbc
                .sql("SELECT id, full_name, branch_id FROM lending_members WHERE coalesce(full_name, '') <> ''")
                .query((rs, n) -> new Named(id(rs, "id"), rs.getString("full_name"), id(rs, "branch_id")))
                .list()
                .stream()
                .filter(m -> me.may(MEMBERS_READ, m.branchId()))
                .toList();
        List<Named> people = jdbc.sql("""
                        SELECT u.id, u.full_name FROM users u
                         WHERE coalesce(u.full_name, '') <> ''
                           AND (u.kind = 'staff' OR EXISTS (SELECT 1 FROM lending_loans l WHERE l.officer_user_id = u.id))
                        """)
                .query((rs, n) -> new Named(id(rs, "id"), rs.getString("full_name"), null))
                .list();
        Set<UUID> ours = staff.platformStaff();
        List<Named> places = branches.all().stream()
                .filter(Branches.Branch::active)
                .filter(b -> s.branchIds() == null || s.branchIds().contains(b.id()))
                .map(b -> new Named(b.id(), b.name(), b.id()))
                .toList();
        Map<String, UUID> numbers = new HashMap<>();
        if (!s.empty()) {
            Map<String, Object> p = new LinkedHashMap<>();
            jdbc.sql("SELECT l.loan_no, l.member_id FROM lending_loans l WHERE true" + s.loanFilter("l", p))
                    .params(p)
                    .query((rs, n) -> numbers.put(rs.getString("loan_no"), id(rs, "member_id")))
                    .list();
        }
        return new Directory(
                members, people.stream().filter(x -> !ours.contains(x.id())).toList(), places, numbers);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> names(Collection<UUID> ids) {
        Map<UUID, String> out = new HashMap<>();
        if (ids.isEmpty()) {
            return out;
        }
        Principal me = CurrentPrincipal.require();
        List<UUID> all = new ArrayList<>(ids);
        jdbc.sql("SELECT id, full_name, member_no, branch_id FROM lending_members WHERE id IN (:ids)")
                .param("ids", all)
                .query((rs, n) -> {
                    String name = rs.getString("full_name");
                    boolean may = name != null && !name.isBlank() && me.may(MEMBERS_READ, id(rs, "branch_id"));
                    return out.put(id(rs, "id"), may ? name.strip() : "Member " + rs.getString("member_no"));
                })
                .list();
        jdbc.sql("SELECT id, full_name AS name FROM users WHERE id IN (:ids) AND coalesce(full_name, '') <> ''"
                        + " UNION ALL SELECT id, name FROM branches WHERE id IN (:ids)"
                        + " UNION ALL SELECT id, 'Loan ' || loan_no FROM lending_loans WHERE id IN (:ids)"
                        + " UNION ALL SELECT id, name FROM lending_loan_products WHERE id IN (:ids)")
                .param("ids", all)
                .query((rs, n) -> out.put(id(rs, "id"), rs.getString("name")))
                .list();
        return out;
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Contact> contacts(Collection<UUID> loanIds) {
        Scope s = scope(null);
        Map<UUID, Contact> out = new HashMap<>();
        if (loanIds.isEmpty() || s.empty()) {
            return out;
        }
        Principal me = CurrentPrincipal.require();
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("loans", new ArrayList<>(loanIds));
        jdbc.sql("""
                        SELECT l.id, l.branch_id, m.branch_id AS member_branch, m.full_name, m.member_no, m.phone_e164
                          FROM lending_loans l JOIN lending_members m ON m.id = l.member_id
                         WHERE l.id IN (:loans) AND coalesce(m.phone_e164, '') <> ''""" + s.loanFilter("l", p)).params(p).query(rs -> {
            if (!me.may(MEMBERS_CONTACT, id(rs, "branch_id"))) {
                return;
            }
            String name = rs.getString("full_name");
            boolean named = name != null && !name.isBlank() && me.may(MEMBERS_READ, id(rs, "member_branch"));
            out.put(
                    id(rs, "id"),
                    new Contact(
                            named ? name.strip() : "Member " + rs.getString("member_no"), rs.getString("phone_e164")));
        });
        return out;
    }
}
