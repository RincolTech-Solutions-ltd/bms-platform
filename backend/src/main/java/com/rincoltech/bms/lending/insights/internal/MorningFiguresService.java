package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.insights.InsightsFigures;
import com.rincoltech.bms.lending.insights.InsightsFigures.PortfolioScope;
import com.rincoltech.bms.lending.insights.MorningFigures;
import com.rincoltech.bms.lending.insights.internal.InsightsQueries.DayTotal;
import com.rincoltech.bms.lending.insights.internal.MorningBook.Running;
import com.rincoltech.bms.lending.investments.InvestmentMetrics;
import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link MorningFigures} over the live loan tables, in the scope the Insights page gives the signed-in person. What is unpaid is
 * counted as {@link Positions} counts it, so the brief and the page behind each point say the same.
 */
@Service
class MorningFiguresService implements MorningFigures {

    private static final String MEMBERS_READ = "lending.members.read";
    private static final String LOANS_READ = "lending.loans.read";
    private static final String LOANS_APPROVE = "lending.loans.approve";

    private final JdbcClient jdbc;
    private final InsightsFigures figures;
    private final InsightsQueries queries;
    private final Positions positions;
    private final InvestmentMetrics investments;
    private final Branches branches;
    private final CurrentTenant tenant;

    MorningFiguresService(
            JdbcClient jdbc,
            InsightsFigures figures,
            InsightsQueries queries,
            Positions positions,
            InvestmentMetrics investments,
            Branches branches,
            CurrentTenant tenant) {
        this.jdbc = jdbc;
        this.figures = figures;
        this.queries = queries;
        this.positions = positions;
        this.investments = investments;
        this.branches = branches;
        this.tenant = tenant;
    }

    @Override
    @Transactional(readOnly = true)
    public Morning forCaller() {
        Principal principal = CurrentPrincipal.require();
        PortfolioScope asked = figures.scope(null, null, null, null, null);
        LocalDate today = asked.today();
        ZoneId zone = tenant.profile().timezone();
        Scope s = new Scope(
                today,
                today,
                today,
                asked.branchIds(),
                asked.officerId(),
                null,
                tenant.profile().currency());
        LocalDate until = today.plusDays(COMING_DAYS);

        List<Running> loans = running(s, until);
        Waiting approved = waiting(s, "approved", zone, principal);
        Waiting appraised = waiting(s, "appraised", zone, principal);
        Waiting submitted = waiting(s, "submitted", zone, principal);
        Map<UUID, String[]> members =
                queries.members(loans.stream().map(Running::memberId).collect(Collectors.toSet()));
        MorningBook.Reader reader = new MorningBook.Reader() {
            @Override
            public String name(Running l) {
                return MorningFiguresService.name(principal, l.branchId(), members.get(l.memberId()));
            }

            @Override
            public boolean opens(Running l) {
                return principal.may(LOANS_READ, l.branchId());
            }
        };

        Coverage coverage = coverage(asked);
        LocalDate complete = coverage == Coverage.OWN_LOANS ? null : completeSince(s, zone);
        LocalDate monthAgo = today.minusMonths(1);
        boolean arrearsThen =
                complete != null && !complete.isAfter(monthAgo) && positions.snapshotTaken(monthAgo) && !s.empty();
        long earlier = arrearsThen
                ? positions.snapshot(s, monthAgo).stream()
                        .mapToLong(Positions.Position::arrearsMinor)
                        .sum()
                : 0;

        return new Morning(
                today,
                s.currency(),
                coverage,
                loans.size(),
                MorningBook.sum(loans, Running::owedMinor),
                MorningBook.late(loans, today, reader, arrearsThen ? monthAgo : null, earlier),
                MorningBook.late(
                        loans.stream()
                                .filter(l -> !MorningBook.veryLate(l, today))
                                .toList(),
                        today,
                        reader,
                        null,
                        0),
                oldLateChanged(s, loans, zone),
                MorningBook.dueToday(loans, today, reader),
                MorningBook.coming(loans, queries.forecast(s, until), until),
                approved,
                ended(s),
                investors(s),
                appraised,
                submitted,
                MorningBook.ending(loans, today, reader),
                sameDays(s, loans, complete));
    }

    private static String name(Principal principal, UUID branchId, String[] member) {
        String name = member == null ? null : member[1];
        return name == null || name.isBlank() || !principal.may(MEMBERS_READ, branchId) ? null : name.strip();
    }

    /** A person kept to branches that are every open branch of the business sees everything. */
    private Coverage coverage(PortfolioScope asked) {
        if (asked.officerId() != null) {
            return Coverage.OWN_LOANS;
        }
        if (asked.branchIds() == null) {
            return Coverage.EVERYTHING;
        }
        Set<UUID> open = branches.all().stream()
                .filter(Branches.Branch::active)
                .map(Branches.Branch::id)
                .collect(Collectors.toSet());
        return asked.branchIds().containsAll(open) ? Coverage.EVERYTHING : Coverage.SOME_BRANCHES;
    }

    /** The active loans. */
    private List<Running> running(Scope s, LocalDate until) {
        if (s.empty()) {
            return List.of();
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("today", Date.valueOf(s.today()));
        p.put("until", Date.valueOf(until));
        p.put("month", Date.valueOf(s.today().withDayOfMonth(1)));
        String sql = """
                WITH items AS (
                    SELECT l.id, l.loan_no, l.member_id, l.branch_id, si.due_date,
                           (si.principal_due_minor - si.principal_paid_minor)
                             + (si.interest_due_minor - si.interest_paid_minor - si.interest_waived_minor)
                             + (si.fees_due_minor - si.fees_paid_minor - si.fees_waived_minor) AS unpaid
                      FROM lending_schedule_items si
                      JOIN lending_loans l ON l.id = si.loan_id
                     WHERE l.status = 'active'""" + s.loanFilter("l", p) + """

                )
                SELECT id, loan_no, member_id, branch_id, sum(unpaid) AS owed,
                       coalesce(sum(unpaid) FILTER (WHERE due_date < :today), 0) AS late,
                       min(due_date) FILTER (WHERE due_date < :today AND unpaid > 0) AS oldest,
                       coalesce(sum(unpaid) FILTER (WHERE due_date = :today), 0) AS today,
                       coalesce(sum(unpaid) FILTER (WHERE due_date > :today AND due_date <= :until), 0) AS coming,
                       coalesce(sum(unpaid) FILTER (WHERE due_date >= :month AND due_date < :today), 0) AS this_month,
                       max(due_date) FILTER (WHERE unpaid > 0) AS last_due
                  FROM items
                 GROUP BY id, loan_no, member_id, branch_id
                 ORDER BY loan_no
                """;
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new Running(
                        rs.getObject("id", UUID.class),
                        rs.getString("loan_no"),
                        rs.getObject("member_id", UUID.class),
                        rs.getObject("branch_id", UUID.class),
                        rs.getLong("owed"),
                        rs.getLong("late"),
                        date(rs, "oldest"),
                        rs.getLong("today"),
                        rs.getLong("coming"),
                        rs.getLong("this_month"),
                        date(rs, "last_due")))
                .list();
    }

    private static LocalDate date(ResultSet rs, String column) throws SQLException {
        Date d = rs.getDate(column);
        return d == null ? null : d.toLocalDate();
    }

    /** One loan before its money goes out, with what decides whether the person may approve it. */
    private record Step(Loan loan, boolean decidable) {}

    /** The loans at one step, first sent in first. */
    private Waiting waiting(Scope s, String status, ZoneId zone, Principal principal) {
        if (s.empty()) {
            return new Waiting(0, 0, null, null);
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("status", status);
        p.put("zone", zone.getId());
        String sql = """
                SELECT l.id, l.loan_no, l.branch_id, m.member_no, m.full_name, l.submitted_by, l.appraised_by,
                       coalesce(l.approved_principal_minor, l.requested_principal_minor) AS amount,
                       (l.submitted_at AT TIME ZONE :zone)::date AS sent_on
                  FROM lending_loans l
                  JOIN lending_members m ON m.id = l.member_id
                 WHERE l.status = :status""" + s.loanFilter("l", p) + """

                 ORDER BY l.submitted_at NULLS LAST, l.loan_no
                """;
        List<Step> steps = jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> {
                    UUID branch = rs.getObject("branch_id", UUID.class);
                    UUID me = principal.userId();
                    return new Step(
                            new Loan(
                                    rs.getObject("id", UUID.class),
                                    rs.getString("loan_no"),
                                    name(principal, branch, new String[] {
                                        rs.getString("member_no"), rs.getString("full_name")
                                    }),
                                    rs.getLong("amount"),
                                    0,
                                    date(rs, "sent_on"),
                                    principal.may(LOANS_READ, branch)),
                            principal.may(LOANS_APPROVE, branch)
                                    && !me.equals(rs.getObject("submitted_by", UUID.class))
                                    && !me.equals(rs.getObject("appraised_by", UUID.class)));
                })
                .list();
        return new Waiting(
                steps.size(),
                steps.stream().mapToLong(x -> x.loan().minor()).sum(),
                steps.isEmpty() ? null : steps.getFirst().loan(),
                steps.stream()
                        .filter(Step::decidable)
                        .map(Step::loan)
                        .findFirst()
                        .orElse(null));
    }

    /**
     * Whether anything was entered or dated on the loans more than 90 days late since yesterday began: a payment, its reversal, a
     * waiver, a reschedule. An instalment missed since, or a loan that passed 90 days, has no entry of its own and is read
     * against the snapshot of the day before yesterday: another amount late, or another count of days than two more. Without that
     * snapshot nothing is known to have stayed the same.
     */
    private boolean oldLateChanged(Scope s, List<Running> loans, ZoneId zone) {
        List<Running> old =
                loans.stream().filter(l -> MorningBook.veryLate(l, s.today())).toList();
        if (old.isEmpty()) {
            return false;
        }
        LocalDate yesterday = s.today().minusDays(1);
        boolean entered = jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM lending_loan_transactions
                                        WHERE loan_id IN (:loans) AND (value_date >= :yesterday OR created_at >= :began))
                        """)
                .param("loans", old.stream().map(Running::id).toList())
                .param("yesterday", Date.valueOf(yesterday))
                .param("began", Timestamp.from(yesterday.atStartOfDay(zone).toInstant()))
                .query(Boolean.class)
                .single();
        LocalDate then = yesterday.minusDays(1);
        if (entered || !positions.snapshotTaken(then)) {
            return true;
        }
        Map<UUID, Positions.Position> before = positions.snapshot(s, then).stream()
                .collect(Collectors.toMap(Positions.Position::loanId, p -> p, (a, b) -> a));
        return old.stream().anyMatch(l -> {
            Positions.Position p = before.get(l.id());
            return p == null
                    || p.daysPastDue() <= MorningBook.VERY_LATE_DAYS
                    || p.daysPastDue() + 2 != l.daysLate(s.today())
                    || p.arrearsMinor() != l.lateMinor();
        });
    }

    private Ended ended(Scope s) {
        if (s.empty() || s.officerId() != null) {
            return new Ended(0, 0, null);
        }
        InvestmentMetrics.Ended e = investments.ended(s.today(), s.branchIds());
        return new Ended(e.count(), e.totalMinor(), e.firstOn());
    }

    /** Investments belong to a branch and to no officer, so a person who sees only their own loans is told nothing of them. */
    private long investors(Scope s) {
        if (s.empty() || s.officerId() != null) {
            return 0;
        }
        return investments.maturityLadder(s.today(), s.branchIds()).stream()
                .filter(b -> b.bucket().equals("0_7"))
                .mapToLong(InvestmentMetrics.LadderBucket::totalMinor)
                .sum();
    }

    /**
     * The first day from which BMS holds the whole book: the day the first loan was entered, or the last day loans were brought
     * in from a paper register, whichever is later. Before it, a comparison would show the move to BMS, not the business.
     */
    private LocalDate completeSince(Scope s, ZoneId zone) {
        if (s.empty()) {
            return null;
        }
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("zone", zone.getId());
        String sql = """
                SELECT greatest((min(l.created_at) AT TIME ZONE :zone)::date, max(l.brought_in_on)) AS since
                  FROM lending_loans l WHERE l.status <> 'draft'""" + s.loanFilter("l", p);
        return jdbc.sql(sql)
                .params(p)
                .query((rs, n) -> new LocalDate[] {date(rs, "since")})
                .single()[0];
    }

    private SameDays sameDays(Scope s, List<Running> loans, LocalDate complete) {
        LocalDate[] d = MorningBook.sameDays(s.today());
        if (d == null || complete == null || complete.isAfter(d[2])) {
            return null;
        }
        return new SameDays(
                d[0],
                d[1],
                d[2],
                d[3],
                moneyIn(s, d[0], d[1]),
                moneyIn(s, d[2], d[3]),
                MorningBook.sum(loans, Running::thisMonthMinor));
    }

    private long moneyIn(Scope s, LocalDate from, LocalDate to) {
        return queries.collectedByDay(s.withRange(from, to), InsightsQueries.COLLECTED_TYPES).stream()
                .mapToLong(DayTotal::amountMinor)
                .sum();
    }
}
