package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.reporting.DataExportSection;
import com.rincoltech.bms.core.reporting.DataExportSheets;
import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.TenantModules;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import javax.sql.DataSource;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.stereotype.Component;

/**
 * "Download my data" (issue #334 step 1, ADR-074): the whole business as one workbook, a sheet per table, made by the report
 * run framework like any other report (queued, one snapshot, kept 30 days, tenant scoped). The core writes the Branches
 * sheet; each vertical the business has on adds its own sheets through a {@link DataExportSection}. It has no parameters and
 * no branch scope: it is read by an administrator for the whole business, so a file made for one stays theirs to fetch for
 * as long as they hold the permission. Read only: making it changes nothing.
 */
@Component
class DataExportReport implements ReportDefinition {

    static final String KEY = "core.data_export";
    static final String PERMISSION = "core.data_export.run";

    /**
     * The stored parameter that marks the weekly copy made to be emailed, which leaves out the columns of personal data
     * (ADR-074 decision 6). It is set by the weekly job only, never by a request, which takes no parameters.
     */
    static final String COPY = "copy";

    static final String WEEKLY = "weekly";

    /**
     * The stored scope that lists the modules whose cost and profit columns the copy carries (ADR-191): those whose
     * {@link DataExportSection#costPermission} the requester held in every branch when they asked, or, for the weekly copy,
     * every such module when the Owner ticked "Include cost and profit in the weekly copy". Absent or empty: none.
     */
    static final String COSTS = "costs";

    /**
     * The stored parameter that names the period the copy holds (issue #1272, ADR-202): {@link #THIS_MONTH} (the default on
     * the card and the weekly copy, month to date), {@link #LAST_MONTH}, {@link #THIS_YEAR} or {@link #ALL_TIME} (the copy
     * made when the Owner closes the business). A run made before the choice existed has none and held All time.
     */
    static final String PERIOD = "period";

    static final String THIS_MONTH = "this_month";
    static final String LAST_MONTH = "last_month";
    static final String THIS_YEAR = "this_year";
    static final String ALL_TIME = "all_time";

    static final List<String> PERIODS = List.of(THIS_MONTH, LAST_MONTH, THIS_YEAR, ALL_TIME);

    /** Rows fetched from the server at a time by the reads of the workbook. */
    static final int FETCH = 2000;

    private final List<DataExportSection> sections;
    private final TenantModules modules;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final JdbcTemplate streaming;
    private final int splitRows;
    private final Duration timeout;

    DataExportReport(
            List<DataExportSection> sections,
            TenantModules modules,
            CurrentTenant tenant,
            BusinessClock clock,
            DataSource dataSource,
            ReportsProperties limits,
            @Value("${bms.data-export.split-rows:1000000}") int splitRows,
            @Value("${bms.data-export.timeout:PT30M}") Duration timeout) {
        this.sections = sections.stream()
                .sorted(Comparator.comparingInt(DataExportSection::order))
                .toList();
        this.modules = modules;
        this.tenant = tenant;
        this.clock = clock;
        // Rows come from the server in blocks of FETCH in the run's transaction, so no table is held whole (ADR-038).
        this.streaming = new JdbcTemplate(dataSource);
        this.streaming.setFetchSize(FETCH);
        // A sheet never passes the row cap of a run, whatever the split is set to.
        this.splitRows = Math.max(1, Math.min(splitRows, limits.tableRowCap));
        this.timeout = timeout;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String title() {
        return "Business data";
    }

    @Override
    public String description() {
        return "Every table of the business in one workbook, a sheet each: a copy to keep, like the old spreadsheet.";
    }

    @Override
    public String module() {
        return "core";
    }

    @Override
    public String permission() {
        return PERMISSION;
    }

    @Override
    public boolean everyBusiness() {
        return true;
    }

    /** The whole business takes longer than one report: 30 minutes, against the runner's 10. */
    @Override
    public Duration timeout() {
        return timeout;
    }

    @Override
    public List<Param> params() {
        return List.of(new Param(
                PERIOD,
                "enum",
                false,
                "The days the copy holds: this month (the default), last month, this year or all time. Stock sheets"
                        + " show today.",
                PERIODS));
    }

    /**
     * The period a request names, checked: absent or blank is {@link #THIS_MONTH}; a value that is not one of {@link
     * #PERIODS} is refused (422 {@code invalid_period}).
     */
    static String period(Object asked) {
        String period = asked == null ? "" : String.valueOf(asked).trim();
        if (period.isEmpty()) {
            return THIS_MONTH;
        }
        if (!PERIODS.contains(period)) {
            throw new ApiException(
                    HttpStatus.UNPROCESSABLE_CONTENT,
                    "invalid_period",
                    "Choose a period",
                    "Choose this month, last month, this year or all time.");
        }
        return period;
    }

    /** The period a stored run holds: one made before the choice existed held All time. */
    static String periodOf(Map<String, Object> params) {
        Object period = params.get(PERIOD);
        return period == null ? ALL_TIME : String.valueOf(period);
    }

    /**
     * The first and last day of a period on the business's {@code today} (ADR-202): the first is null for All time; the last
     * is today, or the last day of last month for Last month.
     */
    static LocalDate[] range(String period, LocalDate today) {
        return switch (period) {
            case LAST_MONTH -> {
                LocalDate first = today.withDayOfMonth(1).minusMonths(1);
                yield new LocalDate[] {first, first.withDayOfMonth(first.lengthOfMonth())};
            }
            case THIS_YEAR -> new LocalDate[] {today.withDayOfYear(1), today};
            case ALL_TIME -> new LocalDate[] {null, today};
            default -> new LocalDate[] {today.withDayOfMonth(1), today};
        };
    }

    /** The period in words for the Read me: "This month, 1 Oct 2026 to 8 Oct 2026", "All time, up to 8 Oct 2026". */
    static String periodWords(String period, LocalDate today) {
        LocalDate[] r = range(period, today);
        String name = switch (period) {
            case LAST_MONTH -> "Last month";
            case THIS_YEAR -> "This year";
            case ALL_TIME -> "All time";
            default -> "This month";
        };
        return r[0] == null
                ? name + ", up to " + ReportFormats.date(r[1])
                : name + ", " + ReportFormats.date(r[0]) + " to " + ReportFormats.date(r[1]);
    }

    @Override
    public Set<String> formats() {
        return Set.of("xlsx");
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.get().orElse(null);
        List<String> costs = sections.stream()
                .filter(s -> s.costPermission() != null && seesEverywhere(principal, s.costPermission()))
                .map(DataExportSection::module)
                .distinct()
                .toList();
        return new Prepared(
                Map.of(PERIOD, period(params.get(PERIOD))),
                Map.of(COSTS, costs),
                clock.today(tenant.profile().timezone()));
    }

    /**
     * The weekly copy for the email: the same workbook without the columns of personal data, and with the cost and profit
     * columns only when the Owner asked for them ({@code costs}, ADR-191). It holds this month to date (ADR-202).
     */
    Prepared weekly(boolean costs) {
        List<String> modules = costs
                ? sections.stream()
                        .filter(s -> s.costPermission() != null)
                        .map(DataExportSection::module)
                        .distinct()
                        .toList()
                : List.of();
        return new Prepared(
                Map.of(COPY, WEEKLY, PERIOD, THIS_MONTH),
                Map.of(COSTS, modules),
                clock.today(tenant.profile().timezone()));
    }

    /**
     * A copy made with cost and profit is fetched only by someone who still sees buying prices in every branch (ADR-191);
     * the weekly copy is the Owner's choice and is not checked again.
     */
    @Override
    public boolean stillAllowed(Prepared run) {
        List<String> costs = costModules(run.scope());
        if (costs.isEmpty() || isWeekly(run.params())) {
            return true;
        }
        Principal principal = CurrentPrincipal.get().orElse(null);
        return sections.stream()
                .filter(s -> costs.contains(s.module()) && s.costPermission() != null)
                .allMatch(s -> seesEverywhere(principal, s.costPermission()));
    }

    /**
     * A copy with cost and profit is a different file from one without: a run queued before the requester could see buying
     * prices is not handed back to them once they can, nor the other way round (ADR-191).
     */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        List<String> costs = costModules(run.scope());
        return costs.isEmpty() ? Map.of() : Map.of(COSTS, costs);
    }

    /** True when the person holds the permission in every branch of the business, as the app's profit figures ask. */
    private static boolean seesEverywhere(Principal principal, String permission) {
        return principal != null
                && principal.scopeOf(permission).map(Principal.BranchScope::all).orElse(false);
    }

    /** The modules a stored scope gives cost and profit columns to. */
    static List<String> costModules(Map<String, Object> scope) {
        return scope.get(COSTS) instanceof Collection<?> c
                ? c.stream().map(String::valueOf).toList()
                : List.of();
    }

    /** True for a run made with {@link #weekly}. */
    static boolean isWeekly(Map<String, Object> params) {
        return WEEKLY.equals(params.get(COPY));
    }

    /**
     * The workbook's note on cost and profit (ADR-191): left out, or why this copy has them. The weekly copy has them because
     * the Owner ticked the box, not because of who reads it.
     */
    static String costNote(boolean leftOut, boolean weekly) {
        if (leftOut) {
            return "Cost and profit are left out of this copy: they are only for people who may see"
                    + " buying prices, and in the weekly email only when the Owner asks for them.";
        }
        return weekly
                ? "Cost and profit are included: the Owner asked for them in the weekly copy."
                : "Cost and profit are included: this copy was made for someone who may see buying prices.";
    }

    @Override
    public String describeScope(Prepared run) {
        return "Every branch of the business";
    }

    @Override
    public void query(Prepared prepared, ReportOutput out) {
        out.note("A copy of the business's data, every branch. Making it changed nothing.");
        out.note("Dates and times are in the business's time zone; amounts are whole numbers in its currency.");
        boolean personal = !isWeekly(prepared.params());
        if (!personal) {
            out.note("This is the weekly copy sent by email: contact details and ID numbers are only in the copy you"
                    + " download after signing in.");
        }
        List<String> costs = costModules(prepared.scope());
        boolean anyCosts = sections.stream().anyMatch(s -> s.costPermission() != null && modules.isEnabled(s.module()));
        if (anyCosts) {
            out.note(costNote(costs.isEmpty(), !personal));
        }
        String period = periodOf(prepared.params());
        LocalDate[] range = range(period, prepared.asOf());
        out.note("Period: " + periodWords(period, prepared.asOf()) + ". Stock sheets show today.");
        Sheets sheets = new Sheets(out, tenant.profile().timezone(), splitRows, personal);
        sheets.period(range[0], range[1]);
        readMe(out, periodWords(period, prepared.asOf()));
        // The combined sheets come straight after Read me, before every detail sheet (ADR-202). Every column is kept,
        // so each shop has its block even where it is empty.
        for (DataExportSection section : sections) {
            if (modules.isEnabled(section.module())) {
                sheets.costs(costs.contains(section.module()));
                sheets.compact(false);
                sheets.filter(section.followsPeriod());
                section.writeSummary(sheets);
            }
        }
        sheets.costs(false);
        sheets.compact(true);
        sheets.filter(false);
        branches(sheets);
        staff(sheets);
        for (DataExportSection section : sections) {
            if (modules.isEnabled(section.module())) {
                sheets.costs(costs.contains(section.module()));
                sheets.compact(section.dropEmptyColumns());
                sheets.filter(section.followsPeriod());
                section.write(sheets);
            }
        }
    }

    /**
     * The first sheet, Read me (ADR-192): how the file is laid out, then a line for each sheet of the core and of every
     * section the business has on, with what it holds and the columns that link it to the others. Written whole, never cut
     * or narrowed.
     */
    private void readMe(ReportOutput out, String period) {
        ReportOutput.Table t = out.table(
                "read_me",
                "Read me",
                List.of(
                        new Column("sheet", "Sheet", Kind.TEXT),
                        new Column("holds", "What it holds", Kind.TEXT),
                        new Column("keys", "Key columns", Kind.TEXT)));
        t.row(
                "This file",
                "A copy of the business's data, one sheet per table. Every heading has a filter button. Dated sheets have"
                        + " Year and Month columns for pivot tables. A table too long for one sheet continues on a sheet"
                        + " per year.",
                null);
        t.row(
                "Dates and times",
                "In the business's time zone. Amounts are whole numbers in its currency. A time is blank when it is not"
                        + " known, for example on history imported from an old system that kept only the day.",
                null);
        t.row(
                "Empty sheets and columns",
                "A sheet with only its headings means the business has none of that yet. A column that is empty on every"
                        + " row is left out.",
                null);
        t.row(
                "Period",
                period + ". The combined sheets and every dated sheet of the shop hold these days; stock sheets show"
                        + " today. Choose another period on the Download card.",
                null);
        for (DataExportSection section : sections) {
            if (modules.isEnabled(section.module())) {
                for (DataExportSection.ReadMe line : section.summaryReadMe()) {
                    t.row(line.sheet(), line.holds(), line.keys());
                }
            }
        }
        t.row("Branches", "Every branch or shop of the business.", "Name");
        t.row(
                "Staff",
                "Who is who: name, roles, the branches they work in, and whether active. No contact details.",
                "Name");
        for (DataExportSection section : sections) {
            if (modules.isEnabled(section.module())) {
                for (DataExportSection.ReadMe line : section.readMe()) {
                    t.row(line.sheet(), line.holds(), line.keys());
                }
            }
        }
    }

    private void branches(Sheets sheets) {
        DataExportSheets.Rows rows = sheets.table(
                "branches",
                "Branches",
                List.of(
                        new Column("code", "Code", Kind.TEXT),
                        new Column("name", "Name", Kind.TEXT),
                        new Column("location", "Location", Kind.TEXT),
                        new Column("head_office", "Head office", Kind.TEXT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("added_on", "Added to BMS on", Kind.DATE)));
        streaming.query("""
                SELECT code, name, location, is_head_office, status, created_at
                  FROM branches ORDER BY is_head_office DESC, code, id
                """, (RowCallbackHandler) rs -> rows.row(
                rs.getString("code"),
                rs.getString("name"),
                rs.getString("location"),
                rs.getBoolean("is_head_office") ? "Yes" : "No",
                "active".equals(rs.getString("status")) ? "Open" : "Closed",
                sheets.date(rs.getTimestamp("created_at"))));
    }

    /**
     * Who is who (ADR-191): the business's staff by name with their roles, the branches the roles apply in and whether the
     * account is active, so a "Sold by" or "Recorded by" can be read. No email, phone or sign-in detail, in any copy.
     *
     * <p>The business's own staff only: the tenant is named in the query as well as by row-level security, so the sheet
     * stays the business's own even if a policy were ever loosened. {@code roles} is the platform's fixed catalogue of role
     * names, with no {@code tenant_id} (V2), so it is joined by its key; the assignments are matched on the user's tenant.
     */
    private void staff(Sheets sheets) {
        DataExportSheets.Rows rows = sheets.table(
                "staff",
                "Staff",
                List.of(
                        new Column("name", "Name", Kind.TEXT),
                        new Column("roles", "Roles", Kind.TEXT),
                        new Column("branches", "Branches", Kind.TEXT),
                        new Column("owner", "Owner", Kind.TEXT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("added_on", "Added on", Kind.DATE)));
        streaming.query("""
            SELECT u.full_name, u.status, u.is_owner, u.created_at,
                   (SELECT string_agg(DISTINCT coalesce(r.name, a.role_key), ', ')
                      FROM user_role_assignments a
                      LEFT JOIN roles r ON r.key = a.role_key
                     WHERE a.tenant_id = u.tenant_id AND a.user_id = u.id AND a.revoked_at IS NULL) AS roles,
                   (SELECT CASE WHEN bool_or(a.branch_id IS NULL) THEN 'Every branch'
                                ELSE string_agg(DISTINCT b.name, ', ') END
                      FROM user_role_assignments a
                      LEFT JOIN branches b ON b.tenant_id = a.tenant_id AND b.id = a.branch_id
                     WHERE a.tenant_id = u.tenant_id AND a.user_id = u.id AND a.revoked_at IS NULL) AS branches
              FROM users u
             WHERE u.tenant_id = current_setting('app.tenant_id')::uuid AND u.kind = 'staff'
             ORDER BY u.full_name, u.id
            """, (RowCallbackHandler) rs -> rows.row(
                rs.getString("full_name"),
                rs.getString("roles"),
                rs.getString("branches"),
                rs.getBoolean("is_owner") ? "Yes" : "No",
                "active".equals(rs.getString("status")) ? "Active" : "Not active",
                sheets.date(rs.getTimestamp("created_at"))));
    }

    /**
     * The sheets of one run: each table opened on the output as it is needed, a table past {@code split} rows cut into
     * more. A dated table longer than the split gets a sheet per year; any sheet that reaches the split continues in a
     * numbered part, so no sheet passes the run's row cap.
     */
    static final class Sheets implements DataExportSheets {

        private final ReportOutput out;
        private final ZoneId zone;
        private final int split;
        private final boolean personal;
        private boolean costs;
        private boolean compact = true;
        private LocalDate from;
        private LocalDate to;
        /** Whether the section writing now keeps only the dated rows of the period (ADR-202). */
        private boolean filter;

        Sheets(ReportOutput out, ZoneId zone, int split) {
            this(out, zone, split, true);
        }

        /** @param personal false for the emailed copy: the columns named personal are left out */
        Sheets(ReportOutput out, ZoneId zone, int split, boolean personal) {
            this.out = out;
            this.zone = zone;
            this.split = split;
            this.personal = personal;
        }

        @Override
        public ZoneId zone() {
            return zone;
        }

        @Override
        public LocalDate date(Timestamp at) {
            return at == null ? null : LocalDate.ofInstant(at.toInstant(), zone);
        }

        @Override
        public LocalTime time(Timestamp at) {
            return at == null
                    ? null
                    : at.toInstant().atZone(zone).toLocalTime().truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        }

        @Override
        public boolean costs() {
            return costs;
        }

        @Override
        public LocalDate from() {
            return from;
        }

        @Override
        public LocalDate to() {
            return to;
        }

        /** The period of the copy: {@code from} null for All time (ADR-202). */
        void period(LocalDate from, LocalDate to) {
            this.from = from;
            this.to = to;
        }

        /** Whether the tables about to be written keep only the dated rows of the period (ADR-202). */
        void filter(boolean on) {
            this.filter = on;
        }

        /** True when a dated row falls outside the period; All time has none outside. */
        boolean outside(LocalDate date) {
            return from != null && (date.isBefore(from) || (to != null && date.isAfter(to)));
        }

        /** Whether the tables about to be written leave out the columns empty on every row (ADR-192). */
        void compact(boolean on) {
            this.compact = on;
        }

        /** Whether the section about to write may keep its cost and profit columns (ADR-191). */
        void costs(boolean on) {
            this.costs = on;
        }

        @Override
        public void checkpoint() {
            out.checkpoint();
        }

        @Override
        public Rows table(
                String key, String title, List<Column> columns, Set<String> personalColumns, Set<String> costColumns) {
            Splitter s = new Splitter(key, title, columns, personalColumns, costColumns, false);
            s.open(null);
            return cells -> s.write(null, cells);
        }

        @Override
        public DatedRows dated(
                String key,
                String title,
                List<Column> columns,
                long rowCount,
                Set<String> personalColumns,
                Set<String> costColumns) {
            boolean byYear = rowCount > split;
            // Year and Month after the first date column, for pivots (ADR-192); none when the table has no date column.
            int at = -1;
            for (int i = 0; i < columns.size(); i++) {
                if (columns.get(i).kind() == Kind.DATE) {
                    at = i + 1;
                    break;
                }
            }
            int insert = at;
            boolean filtered = filter;
            List<Column> wide = columns;
            if (insert > 0) {
                List<Column> c = new java.util.ArrayList<>(columns);
                c.add(insert, new Column("year", "Year", Kind.COUNT));
                c.add(insert + 1, new Column("month", "Month", Kind.COUNT));
                wide = List.copyOf(c);
            }
            Splitter s = new Splitter(key, title, wide, personalColumns, costColumns, byYear);
            if (!byYear) {
                s.open(null);
            }
            return (date, cells) -> {
                Objects.requireNonNull(date, "a dated row needs its date");
                if (filtered && outside(date)) {
                    return;
                }
                if (insert <= 0) {
                    s.write(date, cells);
                    return;
                }
                Object[] row = new Object[cells.length + 2];
                System.arraycopy(cells, 0, row, 0, insert);
                row[insert] = date.getYear();
                row[insert + 1] = date.getMonthValue();
                System.arraycopy(cells, insert, row, insert + 2, cells.length - insert);
                s.write(date, row);
            };
        }

        private final class Splitter {

            private final String key;
            private final String title;
            private final List<Column> columns;
            /** The positions of the cells written, or null for all of them. */
            private final int[] kept;

            private final boolean byYear;
            private ReportOutput.Table current;
            private Integer year;
            private int part;
            private long inPart;

            Splitter(
                    String key,
                    String title,
                    List<Column> columns,
                    Set<String> personalColumns,
                    Set<String> costColumns,
                    boolean byYear) {
                this.key = key;
                this.title = title;
                Set<String> dropped = new java.util.HashSet<>();
                if (!personal) {
                    dropped.addAll(personalColumns);
                }
                if (!costs) {
                    dropped.addAll(costColumns);
                }
                if (dropped.isEmpty()) {
                    this.columns = columns;
                    this.kept = null;
                } else {
                    this.kept = java.util.stream.IntStream.range(0, columns.size())
                            .filter(i -> !dropped.contains(columns.get(i).key()))
                            .toArray();
                    this.columns =
                            java.util.Arrays.stream(kept).mapToObj(columns::get).toList();
                }
                this.byYear = byYear;
            }

            void open(Integer y) {
                if (!Objects.equals(y, year)) {
                    part = 0;
                }
                year = y;
                part++;
                inPart = 0;
                String keySuffix = (y == null ? "" : "_" + y) + (part > 1 ? "_" + part : "");
                String titleSuffix = (y == null ? "" : " " + y) + (part > 1 ? " (" + part + ")" : "");
                current = compact
                        ? out.compactTable(key + keySuffix, title + titleSuffix, columns)
                        : out.table(key + keySuffix, title + titleSuffix, columns);
            }

            void write(LocalDate date, Object[] cells) {
                Integer y = byYear ? date.getYear() : null;
                if (current == null || !Objects.equals(y, year) || inPart >= split) {
                    open(y);
                }
                if (kept == null) {
                    current.row(cells);
                } else {
                    Object[] left = new Object[kept.length];
                    for (int i = 0; i < kept.length; i++) {
                        left[i] = cells[kept[i]];
                    }
                    current.row(left);
                }
                inPart++;
            }
        }
    }
}
