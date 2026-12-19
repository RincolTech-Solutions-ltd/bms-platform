package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.reporting.DataExportSection;
import com.rincoltech.bms.core.reporting.DataExportSheets;
import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.TenantModules;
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
        return List.of();
    }

    @Override
    public Set<String> formats() {
        return Set.of("xlsx");
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        // A period given with the parameters is kept (ADR-202); none is all time, as before the periods.
        return prepare(DataExportPeriod.of(params == null ? Map.of() : params));
    }

    /** A copy of the period for the person asking (issue #1272, ADR-202). */
    Prepared prepare(DataExportPeriod period) {
        Principal principal = CurrentPrincipal.get().orElse(null);
        List<String> costs = sections.stream()
                .filter(s -> s.costPermission() != null && seesEverywhere(principal, s.costPermission()))
                .map(DataExportSection::module)
                .distinct()
                .toList();
        return new Prepared(
                Map.of(DataExportPeriod.PARAM, period.code),
                Map.of(COSTS, costs),
                clock.today(tenant.profile().timezone()));
    }

    /**
     * The weekly copy for the email, from the first of the month to the day it is made, and from the first of last month
     * while the week before began in it, so the last days of each month are in a copy (ADR-202): the same workbook without
     * the columns of personal data, and with the cost and profit columns only when the Owner asked for them ({@code costs},
     * ADR-191).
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
                Map.of(COPY, WEEKLY, DataExportPeriod.PARAM, DataExportPeriod.THIS_MONTH.code),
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
        DataExportPeriod period = DataExportPeriod.of(prepared.params());
        LocalDate from = from(prepared);
        out.note(periodNote(period, from, prepared.asOf()));
        Sheets sheets =
                new Sheets(out, tenant.profile().timezone(), splitRows, personal, from, period.to(prepared.asOf()));
        readMe(out, periodNote(period, from, prepared.asOf()));
        for (DataExportSection section : sections) {
            if (modules.isEnabled(section.module())) {
                sheets.costs(costs.contains(section.module()));
                sheets.compact(section.dropEmptyColumns());
                section.writeSummary(sheets);
            }
        }
        sheets.compact(true);
        branches(sheets);
        staff(sheets);
        for (DataExportSection section : sections) {
            if (modules.isEnabled(section.module())) {
                sheets.costs(costs.contains(section.module()));
                sheets.compact(section.dropEmptyColumns());
                section.write(sheets);
            }
        }
    }

    /** What the copy's period covers, in one line for Read me and the notes (ADR-202). */
    static String periodNote(DataExportPeriod period, LocalDate from, LocalDate today) {
        String lists = " Lists, stock and what is owed are as they are today.";
        if (from == null) {
            return "All time: every dated row up to " + DAY.format(today) + "." + lists;
        }
        String words =
                from.equals(period.from(today)) ? period.words : "Month to date, with last month in its first week";
        return words + ": rows dated " + DAY.format(from) + " to " + DAY.format(period.to(today)) + "." + lists;
    }

    /**
     * The first day of a run's dated rows: its period's, or for the weekly emailed copy the first of last month while
     * the Monday of the week before fell in it, so no day falls between two copies (ADR-202 decision 9).
     */
    static LocalDate from(Prepared run) {
        return isWeekly(run.params())
                ? DataExportPeriod.weeklyFrom(run.asOf())
                : DataExportPeriod.of(run.params()).from(run.asOf());
    }

    private static final java.time.format.DateTimeFormatter DAY =
            java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy", java.util.Locale.ENGLISH);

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
                "A copy of the business's data: first the sheets that bring it together, then one sheet per table."
                        + " Every heading has a filter button. Dated sheets have"
                        + " Year and Month columns for pivot tables. A table too long for one sheet continues on a sheet"
                        + " per year.",
                null);
        t.row("Period", period, null);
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
        private final LocalDate from;
        private final LocalDate to;
        private boolean costs;
        private boolean compact = true;

        Sheets(ReportOutput out, ZoneId zone, int split) {
            this(out, zone, split, true);
        }

        /** @param personal false for the emailed copy: the columns named personal are left out */
        Sheets(ReportOutput out, ZoneId zone, int split, boolean personal) {
            this(out, zone, split, personal, null, null);
        }

        /** @param from the first day of the dated rows, or null for every day; @param to the last one, read with from */
        Sheets(ReportOutput out, ZoneId zone, int split, boolean personal, LocalDate from, LocalDate to) {
            this.from = from;
            this.to = to;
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
        public LocalDate from() {
            return from;
        }

        @Override
        public LocalDate to() {
            return to;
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
            return new Rows() {
                @Override
                public void row(Object... cells) {
                    s.write(null, cells);
                }

                @Override
                public void total(Object... cells) {
                    s.total(cells);
                }
            };
        }

        @Override
        public DatedRows dated(
                String key,
                String title,
                List<Column> columns,
                long rowCount,
                Set<String> personalColumns,
                Set<String> costColumns) {
            // A copy of days of one year needs no sheet per year (ADR-202).
            boolean oneYear = from != null && from.getYear() == to.getYear();
            DatedRows all = dated(key, title, columns, rowCount > split && !oneYear, personalColumns, costColumns);
            return from == null
                    ? all
                    : (date, cells) -> {
                        Objects.requireNonNull(date, "a dated row needs its date");
                        if (!date.isBefore(from) && !date.isAfter(to)) {
                            all.row(date, cells);
                        }
                    };
        }

        @Override
        public DatedRows register(
                String key, String title, List<Column> columns, long rowCount, Set<String> personalColumns) {
            return dated(key, title, columns, rowCount > split, personalColumns, Set.of());
        }

        private DatedRows dated(
                String key,
                String title,
                List<Column> columns,
                boolean byYear,
                Set<String> personalColumns,
                Set<String> costColumns) {
            // Year and Month after the first date column, for pivots (ADR-192); none when the table has no date column.
            int at = -1;
            for (int i = 0; i < columns.size(); i++) {
                if (columns.get(i).kind() == Kind.DATE) {
                    at = i + 1;
                    break;
                }
            }
            int insert = at;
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

            void total(Object[] cells) {
                current.total(kept(cells));
            }

            private Object[] kept(Object[] cells) {
                if (kept == null) {
                    return cells;
                }
                Object[] left = new Object[kept.length];
                for (int i = 0; i < kept.length; i++) {
                    left[i] = cells[kept[i]];
                }
                return left;
            }

            void write(LocalDate date, Object[] cells) {
                Integer y = byYear ? date.getYear() : null;
                if (current == null || !Objects.equals(y, year) || inPart >= split) {
                    open(y);
                }
                current.row(kept(cells));
                inPart++;
            }
        }
    }
}
