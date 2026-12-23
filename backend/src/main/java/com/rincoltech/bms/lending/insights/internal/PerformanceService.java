package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.identity.StaffDirectory;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.lending.insights.LendingPerformance;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Card;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Cards;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Period;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Periods;
import com.rincoltech.bms.lending.insights.internal.PerformanceApi.Statement;
import com.rincoltech.bms.lending.insights.internal.Positions.Position;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * How my lending is doing (issue #1256, ADR-199, FR-INS-12 to FR-INS-15): the portfolio cards, the levels of the income
 * drill, the statement of a period, and the facts the explainer is given ({@link LendingPerformance}). Every read is a
 * read-only transaction under row-level security, narrowed to the branches of {@link LendingPerformance#PERMISSION}; the
 * cards read the live positions of {@link Positions} (the rule of Insights and the PAR report), the money reads
 * {@link PerformanceQueries}. Dates are the business's own; today is the business date in its time zone.
 */
@Service
class PerformanceService implements LendingPerformance {

    static final List<String> GRAINS = List.of("year", "month", "week", "day");

    /** The most periods one level may hold: enough for every day of a year, never an unbounded list. */
    static final int MAX_ROWS = 400;

    private final Positions positions;

    private final PerformanceQueries queries;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final StaffDirectory staff;

    private final Branches places;

    PerformanceService(
            Positions positions,
            PerformanceQueries queries,
            CurrentTenant tenant,
            BusinessClock clock,
            StaffDirectory staff,
            Branches places) {
        this.places = places;
        this.positions = positions;
        this.queries = queries;
        this.tenant = tenant;
        this.clock = clock;
        this.staff = staff;
    }

    @Override
    public LocalDate today() {
        return clock.today(tenant.profile().timezone());
    }

    @Override
    public List<UUID> branches(List<UUID> requested) {
        return CurrentPrincipal.require().branchFilter(PERMISSION, requested);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> officerNames(Collection<UUID> officerIds) {
        return officerIds.isEmpty() ? Map.of() : queries.officerNames(officerIds);
    }

    private String currency() {
        return tenant.profile().currency();
    }

    private static boolean none(List<UUID> branchIds) {
        return branchIds != null && branchIds.isEmpty();
    }

    /** By the days things were due and paid, never the snapshot of that night: payments are often recorded days later. */
    private Long lateOn(LocalDate day, List<UUID> branchIds) {
        return positions.lateOn(live(branchIds), day, tenant.profile().timezone());
    }

    private Scope live(List<UUID> branchIds) {
        LocalDate today = today();
        return new Scope(today, today, today, branchIds, null, null, currency());
    }

    // ---- Cards ------------------------------------------------------------------------------

    /** A running total of one card. */
    private static final class Tally {
        long po;
        long io;
        long par30;
        long loans;
        long arrears;
        long arrearsLoans;
        long collected;
        final Set<UUID> borrowers = new HashSet<>();

        void add(Position p) {
            po += p.principalOutstandingMinor();
            io += p.interestOutstandingMinor();
            loans++;
            borrowers.add(p.memberId());
            if (p.daysPastDue() > 30) {
                par30 += p.principalOutstandingMinor();
            }
            if (p.arrearsMinor() > 0) {
                arrears += p.arrearsMinor();
                arrearsLoans++;
            }
        }

        boolean empty() {
            return loans == 0 && collected == 0;
        }

        Card card(UUID branchId, String name, long borrowersCount) {
            return new Card(
                    branchId,
                    name,
                    po,
                    io,
                    po + io,
                    par30,
                    Metrics.bp(par30, po),
                    loans,
                    borrowersCount,
                    collected,
                    arrears,
                    arrearsLoans);
        }
    }

    /**
     * One card per branch the person may see (shown only when there are two or more), then every one of them together. A
     * branch that is switched off and holds no active loan and no collection this month is left out. The together card is
     * "all" for a person who sees every branch, "yours" otherwise.
     */
    @Transactional(readOnly = true)
    Cards cards(List<UUID> requested) {
        return cardsOf(branches(requested));
    }

    /** As {@link #cards}, for branches already resolved (null for every branch): the Export's job has no caller. */
    @Transactional(readOnly = true)
    Cards cardsOf(List<UUID> branchIds) {
        boolean everyBranch = branchIds == null;
        LocalDate today = today();
        String label = everyBranch ? "all" : "yours";
        if (none(branchIds)) {
            return new Cards(
                    today, currency(), List.of(), new Tally().card(null, null, 0), label, places.cover(branchIds));
        }
        Map<UUID, Tally> byBranch = new LinkedHashMap<>();
        Tally together = new Tally();
        for (Position p : positions.live(live(branchIds))) {
            byBranch.computeIfAbsent(p.branchId(), k -> new Tally()).add(p);
            together.add(p);
        }
        for (Map.Entry<UUID, Long> e : queries.collectedByBranch(today.withDayOfMonth(1), today, branchIds)
                .entrySet()) {
            byBranch.computeIfAbsent(e.getKey(), k -> new Tally()).collected += e.getValue();
            together.collected += e.getValue();
        }
        List<Card> cards = new ArrayList<>();
        for (Object[] b : queries.branchNames(branchIds)) {
            UUID id = (UUID) b[0];
            Tally t = byBranch.getOrDefault(id, new Tally());
            if (!(Boolean) b[2] && t.empty()) {
                continue;
            }
            cards.add(t.card(id, (String) b[1], t.borrowers.size()));
        }
        // A member with loans in two branches is one borrower of the business.
        Card all = together.card(null, null, together.borrowers.size());
        return new Cards(today, currency(), cards.size() > 1 ? cards : List.of(), all, label, places.cover(branchIds));
    }

    // ---- Periods ----------------------------------------------------------------------------

    /** The first day of the period of {@code grain} a date falls in, as the database's {@code date_trunc} gives it. */
    static LocalDate truncate(LocalDate d, String grain) {
        return switch (grain) {
            case "year" -> d.withDayOfYear(1);
            case "month" -> d.withDayOfMonth(1);
            case "week" -> d.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
            default -> d;
        };
    }

    static LocalDate next(LocalDate start, String grain) {
        return switch (grain) {
            case "year" -> start.plusYears(1);
            case "month" -> start.plusMonths(1);
            case "week" -> start.plusWeeks(1);
            default -> start.plusDays(1);
        };
    }

    private static Period period(LocalDate start, LocalDate end, long[] a) {
        long gross = a[PerformanceQueries.INTEREST] + a[PerformanceQueries.FEES] + a[PerformanceQueries.PENALTIES];
        long net = gross
                + a[PerformanceQueries.RECOVERED]
                - a[PerformanceQueries.WRITTEN_OFF]
                - a[PerformanceQueries.EXPENSES];
        return new Period(
                start,
                end,
                a[PerformanceQueries.INTEREST],
                a[PerformanceQueries.FEES],
                a[PerformanceQueries.PENALTIES],
                gross,
                a[PerformanceQueries.RECOVERED],
                a[PerformanceQueries.WRITTEN_OFF],
                a[PerformanceQueries.EXPENSES],
                net,
                a[PerformanceQueries.COLLECTED],
                a[PerformanceQueries.DISBURSED],
                a[PerformanceQueries.DISBURSED_LOANS]);
    }

    private static long[] plus(long[] into, long[] add) {
        for (int i = 0; i < PerformanceQueries.PARTS; i++) {
            into[i] += add[i];
        }
        return into;
    }

    /** {@code from} and {@code to} checked and clipped: no later than today, the start no later than the end. */
    private LocalDate[] window(LocalDate from, LocalDate to, List<UUID> branchIds) {
        LocalDate today = today();
        LocalDate end = to == null || to.isAfter(today) ? today : to;
        LocalDate start = from;
        if (start == null) {
            LocalDate first = none(branchIds) ? null : queries.firstDate(branchIds);
            start = (first == null || first.isAfter(end) ? end : first).withDayOfYear(1);
        }
        if (from != null && to != null && from.isAfter(to)) {
            throw ApiException.rule("invalid_range", "The range starts on or before its end.");
        }
        return new LocalDate[] {start, end};
    }

    /**
     * Every period of {@code grain} in the range, each clipped to it, oldest first, with zeros where nothing happened, and
     * their total. A range with no {@code from} starts with the year of the first thing recorded (the All level); a range
     * that starts after today has no rows.
     */
    @Transactional(readOnly = true)
    Periods periods(String grain, LocalDate from, LocalDate to, List<UUID> requested) {
        if (grain == null || !GRAINS.contains(grain)) {
            throw ApiException.rule("invalid_grain", "Choose year, month, week or day.");
        }
        return periodsOf(grain, from, to, branches(requested));
    }

    /** As {@link #periods}, for branches already resolved (null for every branch): the Export's job has no caller. */
    @Transactional(readOnly = true)
    Periods periodsOf(String grain, LocalDate from, LocalDate to, List<UUID> branchIds) {
        LocalDate[] w = window(from, to, branchIds);
        LocalDate start = w[0];
        LocalDate end = w[1];
        List<Period> rows = new ArrayList<>();
        long[] total = new long[PerformanceQueries.PARTS];
        if (start.isAfter(end)) {
            return new Periods(grain, start, end, currency(), rows, period(start, end, total));
        }
        long count = switch (grain) {
            case "year" -> ChronoUnit.YEARS.between(truncate(start, grain), end) + 1;
            case "month" -> ChronoUnit.MONTHS.between(truncate(start, grain), end) + 1;
            case "week" -> ChronoUnit.WEEKS.between(truncate(start, grain), end) + 1;
            default -> ChronoUnit.DAYS.between(start, end) + 1;
        };
        if (count > MAX_ROWS) {
            throw ApiException.rule("range_too_long", "Choose a shorter range or a longer period.");
        }
        Map<LocalDate, long[]> found = none(branchIds) ? Map.of() : queries.periods(grain, start, end, branchIds);
        for (LocalDate b = truncate(start, grain); !b.isAfter(end); b = next(b, grain)) {
            long[] a = found.getOrDefault(b, new long[PerformanceQueries.PARTS]);
            LocalDate last = next(b, grain).minusDays(1);
            rows.add(period(b.isBefore(start) ? start : b, last.isAfter(end) ? end : last, a));
            plus(total, a);
        }
        return new Periods(grain, start, end, currency(), rows, period(start, end, total));
    }

    /** The money of one range, summed over the years it spans. */
    private long[] sum(LocalDate from, LocalDate to, List<UUID> branchIds) {
        long[] total = new long[PerformanceQueries.PARTS];
        if (none(branchIds) || from.isAfter(to)) {
            return total;
        }
        for (long[] a : queries.periods("year", from, to, branchIds).values()) {
            plus(total, a);
        }
        return total;
    }

    // ---- Statement --------------------------------------------------------------------------

    @Transactional(readOnly = true)
    Statement statement(LocalDate from, LocalDate to, List<UUID> requested) {
        return statementOf(from, to, branches(requested));
    }

    /** As {@link #statement}, for branches already resolved (null for every branch): the Export's job has no caller. */
    @Transactional(readOnly = true)
    Statement statementOf(LocalDate from, LocalDate to, List<UUID> branchIds) {
        LocalDate[] w = window(from, to, branchIds);
        Period figures = period(w[0], w[1], sum(w[0], w[1], branchIds));
        List<PerformanceApi.ExpenseKind> kinds = new ArrayList<>();
        long arrears = 0;
        long arrearsLoans = 0;
        if (!none(branchIds)) {
            if (!w[0].isAfter(w[1])) {
                for (Object[] k : queries.expenseKinds(w[0], w[1], branchIds)) {
                    kinds.add(new PerformanceApi.ExpenseKind((String) k[0], (Long) k[2]));
                }
            }
            for (Position p : positions.live(live(branchIds))) {
                if (p.arrearsMinor() > 0) {
                    arrears += p.arrearsMinor();
                    arrearsLoans++;
                }
            }
        }
        return new Statement(w[0], w[1], currency(), figures, kinds, arrears, arrearsLoans, places.cover(branchIds));
    }

    // ---- Facts for the explainer --------------------------------------------------------------

    /**
     * The period compared with a period: a whole month is set against the whole month before; a range inside one month
     * that starts on its first day against the same days of the month before (1 to 18 December against 1 to 18 November,
     * at most the whole month); a range inside one
     * year from its first day against the same days of the year before, anything else against as many days just before it.
     */
    static LocalDate[] before(LocalDate from, LocalDate to) {
        boolean oneMonth = from.getMonth() == to.getMonth() && from.getYear() == to.getYear();
        if (from.getDayOfMonth() == 1 && oneMonth && to.equals(to.with(TemporalAdjusters.lastDayOfMonth()))) {
            LocalDate start = from.minusMonths(1);
            return new LocalDate[] {start, start.with(TemporalAdjusters.lastDayOfMonth())};
        }
        if (from.getDayOfMonth() == 1 && oneMonth) {
            LocalDate start = from.minusMonths(1);
            LocalDate end = start.plusDays(ChronoUnit.DAYS.between(from, to));
            LocalDate monthEnd = start.with(TemporalAdjusters.lastDayOfMonth());
            return new LocalDate[] {start, end.isAfter(monthEnd) ? monthEnd : end};
        }
        if (from.getDayOfYear() == 1 && from.getYear() == to.getYear()) {
            return new LocalDate[] {from.minusYears(1), to.minusYears(1)};
        }
        long days = ChronoUnit.DAYS.between(from, to) + 1;
        return new LocalDate[] {from.minusDays(days), from.minusDays(1)};
    }

    @Override
    @Transactional(readOnly = true)
    public List<MonthFigures> months(int count, List<UUID> branchIds) {
        LocalDate today = today();
        LocalDate first = today.withDayOfMonth(1).minusMonths(Math.clamp(count, 1, MOST_MONTHS) - 1L);
        Map<LocalDate, long[]> found = none(branchIds) ? Map.of() : queries.periods("month", first, today, branchIds);
        List<MonthFigures> out = new ArrayList<>();
        for (LocalDate m = first; !m.isAfter(today); m = m.plusMonths(1)) {
            LocalDate last = m.with(TemporalAdjusters.lastDayOfMonth());
            out.add(new MonthFigures(
                    m,
                    last.isAfter(today) ? today : last,
                    figures(found.getOrDefault(m, new long[PerformanceQueries.PARTS]))));
        }
        return out;
    }

    private static Figures figures(long[] a) {
        return new Figures(
                a[PerformanceQueries.INTEREST],
                a[PerformanceQueries.FEES],
                a[PerformanceQueries.PENALTIES],
                a[PerformanceQueries.RECOVERED],
                a[PerformanceQueries.WRITTEN_OFF],
                a[PerformanceQueries.EXPENSES],
                a[PerformanceQueries.COLLECTED],
                a[PerformanceQueries.DISBURSED],
                a[PerformanceQueries.DISBURSED_LOANS]);
    }

    @Override
    @Transactional(readOnly = true)
    public PeriodFacts facts(LocalDate from, LocalDate to, List<UUID> branchIds) {
        LocalDate[] w = window(from, to, branchIds);
        if (w[0].isAfter(w[1])) {
            throw ApiException.rule("invalid_range", "The range starts on or before its end.");
        }
        LocalDate[] b = before(w[0], w[1]);
        LocalDate today = today();
        List<ExpenseKind> kinds = new ArrayList<>();
        List<Officer> officers = new ArrayList<>();
        Long arrearsEnd = null;
        Long arrearsBeforeEnd = null;
        long arrearsNow = 0;
        long arrearsLoans = 0;
        if (!none(branchIds)) {
            for (Object[] k : queries.expenseKinds(w[0], w[1], branchIds)) {
                kinds.add(new ExpenseKind((String) k[0], (String) k[1], (Long) k[2]));
            }
            List<Position> live = positions.live(live(branchIds));
            Map<UUID, long[]> byOfficer = new HashMap<>();
            for (Position p : live) {
                long[] o = byOfficer.computeIfAbsent(p.officerUserId(), k -> new long[2]);
                o[0] += p.arrearsMinor();
                o[1]++;
                if (p.arrearsMinor() > 0) {
                    arrearsNow += p.arrearsMinor();
                    arrearsLoans++;
                }
            }
            arrearsEnd = w[1].equals(today) ? Long.valueOf(arrearsNow) : lateOn(w[1], branchIds);
            arrearsBeforeEnd = lateOn(b[1], branchIds);
            Map<UUID, Long> now = queries.collectedByOfficer(w[0], w[1], branchIds);
            Map<UUID, Long> then = queries.collectedByOfficer(b[0], b[1], branchIds);
            Set<UUID> ours = staff.platformStaff();
            Predicate<Map.Entry<UUID, long[]>> enough =
                    e -> e.getKey() != null && e.getValue()[1] >= MIN_LOANS && !ours.contains(e.getKey());
            byOfficer.entrySet().stream()
                    .filter(enough)
                    .map(e -> new Officer(
                            e.getKey(),
                            now.getOrDefault(e.getKey(), 0L),
                            then.getOrDefault(e.getKey(), 0L),
                            e.getValue()[0],
                            e.getValue()[1]))
                    .sorted(Comparator.comparingLong(Officer::collectedMinor)
                            .reversed()
                            .thenComparing(o -> o.officerId().toString()))
                    .forEach(officers::add);
        }
        return new PeriodFacts(
                w[0],
                w[1],
                b[0],
                b[1],
                currency(),
                figures(sum(w[0], w[1], branchIds)),
                figures(sum(b[0], b[1], branchIds)),
                kinds,
                arrearsEnd,
                arrearsBeforeEnd,
                arrearsNow,
                arrearsLoans,
                officers);
    }
}
