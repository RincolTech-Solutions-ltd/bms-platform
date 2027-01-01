package com.rincoltech.bms.core.agency.internal;

import static com.rincoltech.bms.core.agency.internal.AgencyController.COUNT;
import static com.rincoltech.bms.core.agency.internal.AgencyController.READ_ALL;

import com.rincoltech.bms.core.agency.internal.AgencyApi.Count;
import com.rincoltech.bms.core.agency.internal.AgencyApi.CountRequest;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Day;
import com.rincoltech.bms.core.agency.internal.AgencyApi.DayList;
import com.rincoltech.bms.core.agency.internal.AgencyApi.DayRow;
import com.rincoltech.bms.core.agency.internal.AgencyApi.FloatAmount;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Hint;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Line;
import com.rincoltech.bms.core.agency.internal.AgencyApi.LineList;
import com.rincoltech.bms.core.agency.internal.AgencyApi.LinePatch;
import com.rincoltech.bms.core.agency.internal.AgencyApi.LineRequest;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Movement;
import com.rincoltech.bms.core.agency.internal.AgencyApi.MovementRequest;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Sums;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Totals;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The lines, the day of a branch's counter and its counts and movements (ADR-260). The day row is locked for every write, so two
 * people counting at once make one count and the other is told (409 already_counted). Counts are append only: a count put right is
 * a new revision. Nothing here posts to the ledger or the cash book (ADR-260 decision 6).
 */
@Service
class AgencyService {

    static final String COUNTS_PATH = "/api/v1/agency/counts";
    static final String MOVEMENTS_PATH = "/api/v1/agency/movements";
    static final Set<String> IN = Set.of("own_money", "from_bank", "commission", "other");
    static final Set<String> OUT = Set.of("to_owner", "to_bank", "expense", "other");

    private final JdbcClient jdbc;
    private final AuditLog audit;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final Idempotency idempotency;

    AgencyService(
            JdbcClient jdbc,
            AuditLog audit,
            Branches branches,
            CurrentTenant tenant,
            BusinessClock clock,
            Idempotency idempotency) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
        this.idempotency = idempotency;
    }

    // ---- Lines -----------------------------------------------------------------------------------

    @Transactional(readOnly = true)
    LineList lines() {
        return new LineList(jdbc.sql("SELECT id, name, active FROM agency_lines ORDER BY active DESC, position, name")
                .query((rs, n) ->
                        new Line(rs.getObject("id", UUID.class), rs.getString("name"), rs.getBoolean("active"), null))
                .list());
    }

    @Transactional
    Line addLine(LineRequest r) {
        String name = r.name().strip();
        requireFreeName(name, null);
        UUID id = UUID.randomUUID();
        Principal me = CurrentPrincipal.require();
        try {
            jdbc.sql("""
                            INSERT INTO agency_lines (id, tenant_id, name, position, created_by, created_at)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?,
                                    (SELECT coalesce(max(position), 0) + 1 FROM agency_lines), ?, ?)
                            """)
                    .params(id, name, me.userId(), Timestamp.from(clock.now()))
                    .update();
        } catch (DuplicateKeyException e) {
            throw duplicate();
        }
        audit.record(AuditLog.Entry.created("core.agency.line_added", "agency.line", id, null, Map.of("name", name)));
        return new Line(id, name, true, null);
    }

    @Transactional
    Line patchLine(UUID id, LinePatch p) {
        Line before = jdbc.sql("SELECT id, name, active FROM agency_lines WHERE id = ? FOR UPDATE")
                .param(id)
                .query((rs, n) ->
                        new Line(rs.getObject("id", UUID.class), rs.getString("name"), rs.getBoolean("active"), null))
                .optional()
                .orElseThrow(ApiException::notFound);
        String name = p.name() == null ? before.name() : p.name().strip();
        boolean active = p.active() == null ? before.active() : p.active();
        if (name.isEmpty()) {
            throw ApiException.validation(
                    List.of(new FieldProblem("name", "blank", "Type the name of the bank or network.")));
        }
        if (active && (!name.equalsIgnoreCase(before.name()) || !before.active())) {
            requireFreeName(name, id);
        }
        Instant now = clock.now();
        try {
            jdbc.sql("""
                            UPDATE agency_lines SET name = ?, active = ?,
                                   stopped_by = CASE WHEN ? THEN NULL ELSE coalesce(stopped_by, ?) END,
                                   stopped_at = CASE WHEN ? THEN NULL ELSE coalesce(stopped_at, ?) END,
                                   version = version + 1
                             WHERE id = ?
                            """)
                    .params(name, active, active, CurrentPrincipal.require().userId(), active, Timestamp.from(now), id)
                    .update();
        } catch (DuplicateKeyException e) {
            throw duplicate();
        }
        // What every branch last counted on it, added up: each branch holds its own float.
        Long lastFloat = jdbc.sql("""
                        SELECT sum(last.amount_minor)::bigint
                          FROM (SELECT DISTINCT ON (d.branch_id) f.amount_minor
                                  FROM agency_count_floats f
                                  JOIN agency_counts c ON c.id = f.count_id
                                  JOIN agency_days d ON d.id = c.day_id
                                 WHERE f.line_id = ?
                                 ORDER BY d.branch_id, d.business_date DESC, (c.kind = 'evening') DESC, c.revision DESC) last
                        HAVING count(*) > 0
                        """).param(id).query(Long.class).optional().orElse(null);
        audit.record(new AuditLog.Entry(
                active == before.active()
                        ? "core.agency.line_renamed"
                        : active ? "core.agency.line_started" : "core.agency.line_stopped",
                "agency.line",
                id,
                null,
                Map.of("name", before.name(), "active", before.active()),
                Map.of("name", name, "active", active)));
        return new Line(id, name, active, active ? null : lastFloat);
    }

    private void requireFreeName(String name, UUID except) {
        boolean taken = jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM agency_lines
                                        WHERE active AND lower(btrim(name)) = lower(btrim(?)) AND id IS DISTINCT FROM ?)
                        """).params(name, except).query(Boolean.class).single();
        if (taken) {
            throw duplicate();
        }
    }

    private static ApiException duplicate() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "duplicate_line",
                "Already on the list",
                "A bank or network in use already has that name.");
    }

    // ---- Today -----------------------------------------------------------------------------------

    @Transactional(readOnly = true)
    Day today(UUID branchId, LocalDate asked) {
        requireBranch(COUNT, branchId);
        LocalDate today = clock.today(tenant.profile().timezone());
        LocalDate date = asked == null ? today : asked;
        if (!date.equals(today) && !date.equals(today.minusDays(1))) {
            throw notOpen();
        }
        return view(branchId, date, findDay(branchId, date, false), today);
    }

    // ---- Counts ----------------------------------------------------------------------------------

    @Transactional
    Outcome<Day> count(String key, CountRequest r) {
        return idempotency.once(key, "POST", COUNTS_PATH, r, Day.class, () -> doCount(r));
    }

    private Day doCount(CountRequest r) {
        requireBranch(COUNT, r.branchId());
        Principal me = CurrentPrincipal.require();
        BusinessClock.Reading now = clock.read(tenant.profile().timezone());
        LocalDate today = now.today();
        LocalDate date = r.businessDate();
        boolean morning = "morning".equals(r.kind());
        boolean first = r.revision() == 0;
        if (first) {
            boolean open = date.equals(today) || (!morning && date.equals(today.minusDays(1)));
            if (!open) {
                throw notOpen();
            }
        } else if (date.isAfter(today)) {
            throw notOpen();
        }
        DayRecord day = first && morning
                ? ensureDay(r.branchId(), date, me.userId(), now.at())
                : findDay(r.branchId(), date, true);
        if (day == null) {
            throw morning ? notOpen() : morningMissing();
        }
        CountRecord current = currentCount(day.id(), r.kind());
        if (first && current != null) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "already_counted",
                    "Already counted",
                    "Somebody counted this " + r.kind() + " already. Open the page again to see the count.");
        }
        if (!first) {
            if (current == null || current.revision() != r.revision()) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "count_changed",
                        "The count changed",
                        "Somebody put this count right while you typed. Open the page again to see it.");
            }
            if (!mayCorrect(current, r.branchId(), today)) {
                throw new ApiException(
                        HttpStatus.FORBIDDEN,
                        "not_yours_to_correct",
                        "Not yours to put right",
                        "Only the one who counted may put it right, on the day they counted. After that the owner can.");
            }
        }
        CountRecord morningCount = morning ? current : currentCount(day.id(), "morning");
        if (!morning && morningCount == null) {
            throw morningMissing();
        }
        Set<UUID> expected = linesToCount(morning ? current : morningCount);
        requireFloats(r.floats(), expected);
        UUID countId = UUID.randomUUID();
        int revision = current == null ? 1 : current.revision() + 1;
        jdbc.sql("""
                        INSERT INTO agency_counts (id, tenant_id, day_id, kind, revision, cash_minor, counted_by, counted_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?)
                        """)
                .params(countId, day.id(), r.kind(), revision, r.cashMinor(), me.userId(), Timestamp.from(now.at()))
                .update();
        long total = r.cashMinor();
        for (FloatAmount f : r.floats()) {
            jdbc.sql("""
                            INSERT INTO agency_count_floats (tenant_id, count_id, line_id, amount_minor)
                            VALUES (current_setting('app.tenant_id')::uuid, ?, ?, ?)
                            """).params(countId, f.lineId(), f.amountMinor()).update();
            total = Math.addExact(total, f.amountMinor());
        }
        if (!morning && day.closedAt() == null) {
            jdbc.sql("UPDATE agency_days SET closed_by = ?, closed_at = ? WHERE id = ?")
                    .params(me.userId(), Timestamp.from(now.at()), day.id())
                    .update();
        }
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("kind", r.kind());
        after.put("revision", revision);
        after.put("business_date", date.toString());
        after.put("total_minor", total);
        audit.record(new AuditLog.Entry(
                first ? "core.agency.counted" : "core.agency.count_put_right",
                "agency.day",
                day.id(),
                r.branchId(),
                current == null ? Map.of() : Map.of("revision", current.revision(), "total_minor", current.total()),
                after));
        return view(r.branchId(), date, findDay(r.branchId(), date, false), today);
    }

    /** Every line in use, and the lines of the morning count stopped since (so the evening counts what the morning counted). */
    private Set<UUID> linesToCount(CountRecord morning) {
        Set<UUID> lines = new LinkedHashSet<>(jdbc.sql("SELECT id FROM agency_lines WHERE active")
                .query(UUID.class)
                .list());
        if (morning != null) {
            lines.addAll(morning.floats().keySet());
        }
        return lines;
    }

    private static void requireFloats(List<FloatAmount> floats, Set<UUID> expected) {
        if (expected.isEmpty()) {
            throw ApiException.rule("no_lines", "Add a bank or mobile money network first.");
        }
        Set<UUID> sent = new HashSet<>();
        for (FloatAmount f : floats) {
            if (!sent.add(f.lineId())) {
                throw floatsWrong();
            }
        }
        if (!sent.equals(expected)) {
            throw floatsWrong();
        }
    }

    private static ApiException floatsWrong() {
        return ApiException.validation(List.of(new FieldProblem(
                "floats",
                "do_not_match",
                "The banks and networks have changed. Reload the page, then type the float of each one.")));
    }

    /**
     * The owner may put any count right; the one who counted may, on the day they made it (FR-AGB-05). That is the day of the
     * count, not the business day: yesterday's evening counted at 00:30 may be put right until the next midnight.
     */
    private boolean mayCorrect(CountRecord current, UUID branchId, LocalDate today) {
        Principal me = CurrentPrincipal.require();
        if (me.may(READ_ALL, branchId)) {
            return true;
        }
        return current.countedBy().equals(me.userId())
                && current.countedAt()
                        .atZone(tenant.profile().timezone())
                        .toLocalDate()
                        .equals(today);
    }

    // ---- Movements -------------------------------------------------------------------------------

    @Transactional
    Outcome<Day> move(String key, MovementRequest r) {
        return idempotency.once(key, "POST", MOVEMENTS_PATH, r, Day.class, () -> doMove(r));
    }

    private Day doMove(MovementRequest r) {
        requireBranch(COUNT, r.branchId());
        Principal me = CurrentPrincipal.require();
        boolean owner = me.may(READ_ALL, r.branchId());
        BusinessClock.Reading now = clock.read(tenant.profile().timezone());
        LocalDate today = now.today();
        LocalDate date = r.businessDate();
        if (!("in".equals(r.direction()) ? IN : OUT).contains(r.purpose())) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "purpose", "not_for_direction", "Choose where the money came from, or what it was for.")));
        }
        DayRecord day;
        if (date.equals(today)) {
            day = ensureDay(r.branchId(), date, me.userId(), now.at());
        } else if (date.equals(today.minusDays(1)) || (owner && date.isBefore(today))) {
            day = findDay(r.branchId(), date, true);
        } else {
            throw notOpen();
        }
        if (day == null) {
            throw notOpen();
        }
        if (day.closedAt() != null && !owner) {
            throw ApiException.rule(
                    "day_closed",
                    "This day is counted and closed. Ask the owner to add the money, or put the evening count right.");
        }
        UUID id = UUID.randomUUID();
        String note = r.note() == null || r.note().isBlank() ? null : r.note().strip();
        jdbc.sql("""
                        INSERT INTO agency_movements (id, tenant_id, day_id, direction, amount_minor, purpose, note, made_by, made_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, ?)
                        """)
                .params(
                        id,
                        day.id(),
                        r.direction(),
                        r.amountMinor(),
                        r.purpose(),
                        note,
                        me.userId(),
                        Timestamp.from(now.at()))
                .update();
        audit.record(AuditLog.Entry.created(
                "core.agency.money_" + r.direction(),
                "agency.movement",
                id,
                r.branchId(),
                Map.of("day_id", day.id(), "amount_minor", r.amountMinor(), "purpose", r.purpose())));
        return view(r.branchId(), date, findDay(r.branchId(), date, false), today);
    }

    // ---- History ---------------------------------------------------------------------------------

    @Transactional(readOnly = true)
    DayList days(String month, UUID branchId) {
        YearMonth ym;
        try {
            ym = YearMonth.parse(month);
        } catch (DateTimeParseException e) {
            throw ApiException.validation(List.of(new FieldProblem("month", "invalid", "A month is written 2026-12.")));
        }
        Principal me = CurrentPrincipal.require();
        List<UUID> filter = me.branchFilter(COUNT, branchId == null ? List.of() : List.of(branchId));
        LocalDate today = clock.today(tenant.profile().timezone());
        String currency = tenant.profile().currency();
        boolean sees = me.hasPermission(READ_ALL);
        FiguresCover covers = branches.cover(filter).people(sees ? FiguresCover.EVERYONE : FiguresCover.OWN);
        if (filter != null && filter.isEmpty()) {
            return new DayList(currency, List.of(), new Totals(0, 0, 0, 0), covers);
        }
        String sql = CURRENT + """
                SELECT d.id, d.branch_id, b.name AS branch_name, d.business_date, d.closed_at,
                       uo.full_name AS opened_name, uc.full_name AS closed_name, m.total AS morning, e.total AS evening,
                       coalesce((SELECT sum(x.amount_minor) FROM agency_movements x WHERE x.day_id = d.id AND x.direction = 'in'), 0) AS put_in,
                       coalesce((SELECT sum(x.amount_minor) FROM agency_movements x WHERE x.day_id = d.id AND x.direction = 'out'), 0) AS taken_out,
                       coalesce((SELECT sum(x.amount_minor) FROM agency_movements x WHERE x.day_id = d.id AND x.purpose = 'commission'), 0) AS commission,
                       (d.opened_by = :me
                        OR EXISTS (SELECT 1 FROM agency_counts c WHERE c.day_id = d.id AND c.counted_by = :me)
                        OR EXISTS (SELECT 1 FROM agency_movements x WHERE x.day_id = d.id AND x.made_by = :me)) AS mine
                  FROM agency_days d
                  JOIN branches b ON b.id = d.branch_id
                  LEFT JOIN users uo ON uo.id = d.opened_by
                  LEFT JOIN users uc ON uc.id = d.closed_by
                  LEFT JOIN current_counts m ON m.day_id = d.id AND m.kind = 'morning'
                  LEFT JOIN current_counts e ON e.day_id = d.id AND e.kind = 'evening'
                 WHERE d.business_date BETWEEN :from AND :to
                """ + (filter == null ? "" : " AND d.branch_id IN (:branches)")
                + " ORDER BY d.business_date DESC, b.name";
        var statement = jdbc.sql(sql)
                .param("me", me.userId())
                .param("from", ym.atDay(1))
                .param("to", ym.atEndOfMonth());
        if (filter != null) {
            statement = statement.param("branches", filter);
        }
        List<DayRow> rows = new ArrayList<>();
        long shortSum = 0;
        long overSum = 0;
        long commission = 0;
        int notClosed = 0;
        for (Map<String, Object> row : statement.query().listOfRows()) {
            UUID branch = (UUID) row.get("branch_id");
            if (!me.may(READ_ALL, branch) && !Boolean.TRUE.equals(row.get("mine"))) {
                continue;
            }
            DaySums sums = DaySums.of(
                    asLongOrNull(row.get("morning")),
                    asLong(row.get("put_in")),
                    asLong(row.get("taken_out")),
                    asLongOrNull(row.get("evening")));
            LocalDate date = ((java.sql.Date) row.get("business_date")).toLocalDate();
            boolean closed = row.get("closed_at") != null;
            if (!closed && date.isBefore(today)) {
                notClosed++;
            }
            if (sums.difference() != null) {
                shortSum += Math.max(0, -sums.difference());
                overSum += Math.max(0, sums.difference());
            }
            commission += asLong(row.get("commission"));
            rows.add(new DayRow(
                    (UUID) row.get("id"),
                    branch,
                    (String) row.get("branch_name"),
                    date,
                    closed ? "closed" : "open",
                    sums.difference(),
                    sums.result(),
                    (String) row.get("opened_name"),
                    (String) row.get("closed_name")));
        }
        return new DayList(currency, rows, new Totals(shortSum, overSum, commission, notClosed), covers);
    }

    @Transactional(readOnly = true)
    Day day(UUID id) {
        DayRecord day = jdbc.sql(DAY + " WHERE id = ?")
                .param(id)
                .query(AgencyService::dayRecord)
                .optional()
                .orElseThrow(ApiException::notFound);
        Principal me = CurrentPrincipal.require();
        if (!me.may(COUNT, day.branchId())) {
            throw ApiException.notFound();
        }
        if (!me.may(READ_ALL, day.branchId()) && !involved(day.id(), me.userId())) {
            throw ApiException.notFound();
        }
        return view(
                day.branchId(),
                day.businessDate(),
                day,
                clock.today(tenant.profile().timezone()));
    }

    private boolean involved(UUID dayId, UUID user) {
        return jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM agency_days d WHERE d.id = :day AND d.opened_by = :me)
                            OR EXISTS (SELECT 1 FROM agency_counts c WHERE c.day_id = :day AND c.counted_by = :me)
                            OR EXISTS (SELECT 1 FROM agency_movements x WHERE x.day_id = :day AND x.made_by = :me)
                        """)
                .param("day", dayId)
                .param("me", user)
                .query(Boolean.class)
                .single();
    }

    // ---- The day and its view --------------------------------------------------------------------

    /** The current revision of each count of the month asked, with its total: the first part of the history query. */
    private static final String CURRENT = """
            WITH current_counts AS (
                SELECT DISTINCT ON (c.day_id, c.kind) c.day_id, c.kind,
                       c.cash_minor + coalesce((SELECT sum(f.amount_minor) FROM agency_count_floats f WHERE f.count_id = c.id), 0) AS total
                  FROM agency_counts c
                  JOIN agency_days cd ON cd.id = c.day_id AND cd.business_date BETWEEN :from AND :to
                 ORDER BY c.day_id, c.kind, c.revision DESC)
            """;

    private static final String DAY = "SELECT id, branch_id, business_date, currency, closed_at FROM agency_days";

    record DayRecord(UUID id, UUID branchId, LocalDate businessDate, String currency, Instant closedAt) {}

    record CountRecord(
            UUID id,
            int revision,
            long cash,
            Map<UUID, Long> floats,
            long total,
            UUID countedBy,
            String countedByName,
            Instant countedAt) {}

    private static DayRecord dayRecord(ResultSet rs, int n) throws SQLException {
        Timestamp closed = rs.getTimestamp("closed_at");
        return new DayRecord(
                rs.getObject("id", UUID.class),
                rs.getObject("branch_id", UUID.class),
                rs.getObject("business_date", LocalDate.class),
                rs.getString("currency"),
                closed == null ? null : closed.toInstant());
    }

    private DayRecord findDay(UUID branchId, LocalDate date, boolean lock) {
        return jdbc.sql(DAY + " WHERE branch_id = ? AND business_date = ?" + (lock ? " FOR UPDATE" : ""))
                .params(branchId, date)
                .query(AgencyService::dayRecord)
                .optional()
                .orElse(null);
    }

    /** The day of the branch, made if there is none, and locked: whoever comes second waits here, then sees the first one's work. */
    private DayRecord ensureDay(UUID branchId, LocalDate date, UUID user, Instant at) {
        jdbc.sql("""
                        INSERT INTO agency_days (id, tenant_id, branch_id, business_date, currency, opened_by, opened_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?)
                        ON CONFLICT (tenant_id, branch_id, business_date) DO NOTHING
                        """)
                .params(UUID.randomUUID(), branchId, date, tenant.profile().currency(), user, Timestamp.from(at))
                .update();
        return findDay(branchId, date, true);
    }

    private List<CountRecord> counts(UUID dayId, String kind) {
        Map<UUID, Map<UUID, Long>> floats = new LinkedHashMap<>();
        jdbc.sql("""
                        SELECT f.count_id, f.line_id, f.amount_minor FROM agency_count_floats f
                          JOIN agency_counts c ON c.id = f.count_id
                         WHERE c.day_id = ? AND c.kind = ?
                        """).params(dayId, kind).query(rs -> {
            floats.computeIfAbsent(rs.getObject("count_id", UUID.class), k -> new LinkedHashMap<>())
                    .put(rs.getObject("line_id", UUID.class), rs.getLong("amount_minor"));
        });
        return jdbc.sql("""
                        SELECT c.id, c.revision, c.cash_minor, c.counted_by, u.full_name, c.counted_at
                          FROM agency_counts c LEFT JOIN users u ON u.id = c.counted_by
                         WHERE c.day_id = ? AND c.kind = ?
                         ORDER BY c.revision DESC
                        """)
                .params(dayId, kind)
                .query((rs, n) -> {
                    UUID id = rs.getObject("id", UUID.class);
                    Map<UUID, Long> of = floats.getOrDefault(id, Map.of());
                    long cash = rs.getLong("cash_minor");
                    long total = cash;
                    for (long amount : of.values()) {
                        total = Math.addExact(total, amount);
                    }
                    return new CountRecord(
                            id,
                            rs.getInt("revision"),
                            cash,
                            of,
                            total,
                            rs.getObject("counted_by", UUID.class),
                            rs.getString("full_name"),
                            rs.getTimestamp("counted_at").toInstant());
                })
                .list();
    }

    private CountRecord currentCount(UUID dayId, String kind) {
        List<CountRecord> all = counts(dayId, kind);
        return all.isEmpty() ? null : all.get(0);
    }

    private Day view(UUID branchId, LocalDate date, DayRecord day, LocalDate today) {
        Map<UUID, Line> allLines = new LinkedHashMap<>();
        for (Line l : lines().items()) {
            allLines.put(l.id(), l);
        }
        List<CountRecord> mornings = day == null ? List.of() : counts(day.id(), "morning");
        List<CountRecord> evenings = day == null ? List.of() : counts(day.id(), "evening");
        CountRecord morning = mornings.isEmpty() ? null : mornings.get(0);
        CountRecord evening = evenings.isEmpty() ? null : evenings.get(0);
        List<Line> toCount = new ArrayList<>();
        for (Line l : allLines.values()) {
            if (l.active() || (morning != null && morning.floats().containsKey(l.id()))) {
                toCount.add(l);
            }
        }
        List<Movement> movements = day == null ? List.of() : movements(day.id());
        long in = 0;
        long out = 0;
        for (Movement m : movements) {
            if ("in".equals(m.direction())) {
                in = Math.addExact(in, m.amountMinor());
            } else {
                out = Math.addExact(out, m.amountMinor());
            }
        }
        DaySums sums =
                DaySums.of(morning == null ? null : morning.total(), in, out, evening == null ? null : evening.total());
        Hint hint = hint(branchId, date, allLines);
        Long differs = hint != null && morning != null && hint.totalMinor() != morning.total()
                ? morning.total() - hint.totalMinor()
                : null;
        LocalDate openYesterday = null;
        if (date.equals(today) && (day == null || morning == null)) {
            DayRecord yesterday = findDay(branchId, today.minusDays(1), false);
            if (yesterday != null && yesterday.closedAt() == null && currentCount(yesterday.id(), "morning") != null) {
                openYesterday = yesterday.businessDate();
            }
        }
        String state = day == null || (morning == null && evening == null && movements.isEmpty())
                ? "not_started"
                : day.closedAt() != null ? "closed" : "open";
        return new Day(
                day == null ? null : day.id(),
                branchId,
                date,
                day == null ? tenant.profile().currency() : day.currency(),
                state,
                toCount,
                hint,
                differs,
                count(mornings, allLines),
                count(evenings, allLines),
                movements,
                new Sums(
                        sums.start(),
                        sums.putIn(),
                        sums.takenOut(),
                        sums.expected(),
                        sums.counted(),
                        sums.difference(),
                        sums.result()),
                openYesterday,
                morning != null && mayCorrect(morning, branchId, today),
                evening != null && mayCorrect(evening, branchId, today));
    }

    private static Count count(List<CountRecord> revisions, Map<UUID, Line> lines) {
        if (revisions.isEmpty()) {
            return null;
        }
        List<Count> earlier = new ArrayList<>();
        for (CountRecord r : revisions.subList(1, revisions.size())) {
            earlier.add(toCount(r, lines, List.of()));
        }
        return toCount(revisions.get(0), lines, earlier);
    }

    private static Count toCount(CountRecord r, Map<UUID, Line> lines, List<Count> earlier) {
        return new Count(
                r.revision(),
                r.cash(),
                floats(r.floats(), lines),
                r.total(),
                r.countedBy(),
                r.countedByName(),
                r.countedAt(),
                earlier);
    }

    private static List<FloatAmount> floats(Map<UUID, Long> floats, Map<UUID, Line> lines) {
        List<FloatAmount> out = new ArrayList<>();
        for (Line l : lines.values()) {
            if (floats.containsKey(l.id())) {
                out.add(new FloatAmount(l.id(), l.name(), floats.get(l.id())));
            }
        }
        return out;
    }

    /** The branch's last evening count before this day, as the morning's hint. */
    private Hint hint(UUID branchId, LocalDate date, Map<UUID, Line> lines) {
        DayRecord last = jdbc.sql(DAY + """
                         WHERE branch_id = ? AND business_date < ?
                           AND EXISTS (SELECT 1 FROM agency_counts c WHERE c.day_id = agency_days.id AND c.kind = 'evening')
                         ORDER BY business_date DESC LIMIT 1
                        """)
                .params(branchId, date)
                .query(AgencyService::dayRecord)
                .optional()
                .orElse(null);
        if (last == null) {
            return null;
        }
        CountRecord evening = Objects.requireNonNull(currentCount(last.id(), "evening"));
        return new Hint(last.businessDate(), evening.cash(), floats(evening.floats(), lines), evening.total());
    }

    private List<Movement> movements(UUID dayId) {
        return jdbc.sql("""
                        SELECT x.id, x.direction, x.amount_minor, x.purpose, x.note, x.made_by, u.full_name, x.made_at
                          FROM agency_movements x LEFT JOIN users u ON u.id = x.made_by
                         WHERE x.day_id = ? ORDER BY x.made_at, x.id
                        """)
                .param(dayId)
                .query((rs, n) -> new Movement(
                        rs.getObject("id", UUID.class),
                        rs.getString("direction"),
                        rs.getLong("amount_minor"),
                        rs.getString("purpose"),
                        rs.getString("note"),
                        rs.getObject("made_by", UUID.class),
                        rs.getString("full_name"),
                        rs.getTimestamp("made_at").toInstant()))
                .list();
    }

    // ---- Rules -----------------------------------------------------------------------------------

    private void requireBranch(String permission, UUID branchId) {
        if (!CurrentPrincipal.require().may(permission, branchId)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN, "permission_denied", "Permission denied", "You do not count at this branch.");
        }
        if (branches.findActive(branchId).isEmpty()) {
            throw ApiException.notFound();
        }
    }

    private static ApiException notOpen() {
        return ApiException.rule(
                "day_not_open", "Only today can be counted, and yesterday's evening while that day is still open.");
    }

    private static ApiException morningMissing() {
        return ApiException.rule("morning_not_counted", "Count the morning first: the evening is checked against it.");
    }

    private static long asLong(Object value) {
        return value == null ? 0 : ((Number) value).longValue();
    }

    private static Long asLongOrNull(Object value) {
        return value == null ? null : ((Number) value).longValue();
    }
}
