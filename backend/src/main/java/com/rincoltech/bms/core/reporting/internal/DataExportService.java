package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.reporting.DataExports;
import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.internal.RunService.Requested;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The "Download my data" card of Business set-up (issue #334 step 1, ADR-074): its status (the weekly email switch, when the
 * business's data was last exported and emailed, the caller's newest workbook), the request for a workbook, and the switch.
 * The routes need {@code core.data_export.run} and nothing else: not the reports switch, not a module. The file itself is
 * fetched like any report file, through {@code POST /documents/{id}/download-url}, by the person it was made for.
 */
@Service
class DataExportService implements DataExports {

    static final String AUDIT_SETTINGS = "core.data_export.settings_changed";

    /** The estimate before any workbook of the business has finished (ADR-188). */
    static final long DEFAULT_ESTIMATE_SECONDS = 30;

    private final RunService runs;
    private final RunStore store;
    private final DataExportReport report;
    private final Idempotency idempotency;
    private final AuditLog audit;
    private final JdbcClient jdbc;
    private final CurrentTenant tenant;

    DataExportService(
            RunService runs,
            RunStore store,
            DataExportReport report,
            Idempotency idempotency,
            AuditLog audit,
            JdbcClient jdbc,
            CurrentTenant tenant) {
        this.runs = runs;
        this.store = store;
        this.report = report;
        this.idempotency = idempotency;
        this.audit = audit;
        this.jdbc = jdbc;
        this.tenant = tenant;
    }

    @Transactional(readOnly = true)
    DataExportApi.Status status() {
        Principal principal = CurrentPrincipal.require();
        java.util.Optional<RunStore.Run> lastFile = lastFile(principal.userId());
        Instant emailed = jdbc.sql("""
                        SELECT finished_at FROM data_export_weekly WHERE status = 'emailed'
                         ORDER BY finished_at DESC LIMIT 1
                        """)
                .query((rs, n) -> instant(rs.getTimestamp("finished_at")))
                .optional()
                .orElse(null);
        return new DataExportApi.Status(
                weeklyEmail(),
                weeklyCosts(),
                isOwner(principal.userId()),
                store.lastReadyAt(DataExportReport.KEY),
                emailed,
                store.latestOf(principal.userId(), DataExportReport.KEY)
                        .map(runs::view)
                        .orElse(null),
                lastWeekly(),
                lastFile.map(runs::view).orElse(null),
                lastFile.map(run -> !changedSince(run)).orElse(null),
                estimateSeconds(store.lastBuildSeconds(DataExportReport.KEY).orElse(null)));
    }

    /**
     * Audit actions and subjects that change nothing the workbook holds: signing in and out, report runs (the export's own
     * request and finish), stored files and their links, devices, feedback, the weekly email switch (ADR-188).
     */
    private static final String NOT_DATA = " a.action NOT LIKE 'core.auth.%' AND a.entity_type NOT"
            + " IN ('core.report_run', 'core.document', 'core.documents', 'core.push_subscription',"
            + " 'core.feedback', 'core.data_export_settings', 'core.ai', 'core.help')";

    /** How far before its request the change check looks for a write the run's snapshot did not see (ADR-188). */
    static final String LONGEST_WRITE = "1 day";

    /**
     * How many data audit rows of the business, apart from {@link #NOT_DATA}, are dated from {@link #LONGEST_WRITE} before
     * a run's request on, as the reading transaction sees them (ADR-188). Parameters: the run's id, its request time (used
     * when its request audit row is missing), {@link #LONGEST_WRITE}. The window is taken from the request's own audit row,
     * so the runner and the check, which both see that row, count over the same rows.
     */
    static final String DATA_AUDIT_ROWS = "SELECT count(*) FROM audit_log a WHERE a.created_at >= coalesce((SELECT"
            + " min(r.created_at) FROM audit_log r WHERE r.entity_type = 'core.report_run' AND r.entity_id = ? AND"
            + " r.action = 'core.reports.run'), ?) - CAST(? AS interval) AND" + NOT_DATA;

    /**
     * Whether this workbook can no longer stand for a new one (ADR-188 decisions 5 and 6, as amended): it is dated an
     * earlier day than the business's today, or the business holds a change it does not.
     *
     * <p>An earlier day is enough, because sheets such as the lending arrears (days overdue) and what each credit buyer owes
     * by age change with the date alone; {@code prepare()} dates a new workbook with the business's today, in its time zone.
     *
     * <p>A change it does not hold is a data audit row that its snapshot did not see. The runner counts
     * {@link #DATA_AUDIT_ROWS} inside the run's own snapshot transaction; the business holds a change the file lacks exactly
     * when the same count is higher now. Every write of the business is audited in its own transaction (chapter 6 section
     * 6.5), so the audit row and the data it records commit together, and {@code audit_log} is append-only, so the count
     * only grows. A write still open at the snapshot, at the top level or inside a savepoint, a PL/pgSQL {@code EXCEPTION}
     * block or a JDBC {@code autosave}, is invisible to it and counted once it commits. A transaction of another business,
     * or one that writes no audit row, changes neither count: comparing {@code xmin} against the snapshot's oldest open
     * transaction called every file of every business changed while any transaction in the database was open. Its time is
     * no guide on its own: {@code created_at} is when the writing transaction <em>started</em>, so the window opens
     * {@link #LONGEST_WRITE} before the request, through RLS and the {@code (tenant_id, created_at DESC)} index; no audited
     * write stays open that long (the connection's idle and statement limits, import batches of minutes). A run made before
     * the snapshot and its count were kept counts as changed: it may cost a rebuild, never a stale file.
     */
    boolean changedSince(RunStore.Run run) {
        if (!run.asOf().equals(report.prepare(Map.of()).asOf())) {
            return true;
        }
        return jdbc.sql("SELECT coalesce((SELECT (" + DATA_AUDIT_ROWS + ") > x.snapshot_audit_rows FROM report_runs x"
                        + " WHERE x.id = ? AND x.snapshot_ids IS NOT NULL AND x.snapshot_audit_rows IS NOT NULL),"
                        + " true)")
                .params(run.id(), Timestamp.from(run.createdAt()), LONGEST_WRITE, run.id())
                .query(Boolean.class)
                .single();
    }

    /** The caller's newest ready workbook still kept and not expired (ADR-188). */
    private java.util.Optional<RunStore.Run> lastFile(UUID requester) {
        return store.latestReadyOf(requester, DataExportReport.KEY)
                .filter(run -> !runs.view(run).expired());
    }

    /** ADR-188: the card's "about N seconds", from the last build, kept between 5 and 600; 30 when none has finished. */
    static long estimateSeconds(Long lastBuild) {
        return lastBuild == null ? DEFAULT_ESTIMATE_SECONDS : Math.clamp(lastBuild, 5L, 600L);
    }

    /** The newest week that has ended, emailed, failed or skipped, so the card says what happened (ADR-187). */
    private DataExportApi.WeeklyResult lastWeekly() {
        return jdbc.sql("""
                        SELECT week_of, status, reason, attached, finished_at FROM data_export_weekly
                         WHERE finished_at IS NOT NULL
                         ORDER BY week_of DESC, finished_at DESC LIMIT 1
                        """)
                .query((rs, n) -> new DataExportApi.WeeklyResult(
                        rs.getObject("week_of", LocalDate.class),
                        rs.getString("status"),
                        rs.getString("reason"),
                        rs.getObject("attached", Boolean.class),
                        instant(rs.getTimestamp("finished_at"))))
                .optional()
                .orElse(null);
    }

    /**
     * Queues a workbook for the caller. An identical one of theirs still queued or running is returned instead (the second
     * tap joins the build), and so is their last ready file while nothing in the business changed since it was asked for,
     * unless {@code fresh} asks for a new one anyway (ADR-188): both answer 200 with the run, no new job. {@code period}
     * is the days the copy holds (ADR-202, this month when absent); a file of another period is never handed back.
     */
    @Transactional
    Requested request(String idempotencyKey, boolean fresh, String period) {
        UUID requester = CurrentPrincipal.require().userId();
        String chosen = DataExportReport.period(period);
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            return reuseOrQueue(requester, fresh, chosen);
        }
        AtomicBoolean created = new AtomicBoolean();
        Idempotency.Outcome<ReportsApi.RunView> outcome = idempotency.once(
                idempotencyKey,
                "POST",
                "/api/v1/data-export/runs",
                Map.of("fresh", fresh, "period", chosen),
                ReportsApi.RunView.class,
                () -> {
                    Requested made = reuseOrQueue(requester, fresh, chosen);
                    created.set(made.created());
                    return made.run();
                });
        return new Requested(outcome.body(), created.get() && !outcome.replayed());
    }

    private Requested reuseOrQueue(UUID requester, boolean fresh, String period) {
        if (!fresh) {
            // A build of the caller's still queued or running (a Make a fresh one from another tab) is joined before an
            // older file is handed back (ADR-188 decision 7), under the per-requester lock RunService.insert takes
            // again.
            store.lockRequester(requester);
            // The hash and the reuse both carry the cost scope (ADR-191): a file made without cost and profit is never
            // handed to someone who now sees them, nor the other way round.
            ReportDefinition.Prepared prepared = report.prepare(Map.of(DataExportReport.PERIOD, period));
            Map<String, Object> costs = report.dedupeScope(prepared);
            java.util.Optional<RunStore.Run> open =
                    store.findOpenByHash(requester, RunService.hash(DataExportReport.KEY, "xlsx", prepared, costs));
            if (open.isPresent()) {
                return new Requested(runs.view(open.get()), false);
            }
            // The last file is handed back only when it holds the same period (ADR-202).
            java.util.Optional<RunStore.Run> file = lastFile(requester)
                    .filter(run -> DataExportReport.periodOf(run.params()).equals(period));
            if (file.isPresent() && sameCosts(file.get(), costs) && !changedSince(file.get())) {
                return new Requested(runs.view(file.get()), false);
            }
        }
        return queue(requester, period);
    }

    /** The copy made when the Owner closes the business holds every day (ADR-202): All time. */
    @Override
    @Transactional
    public UUID requestFullCopy(UUID requester) {
        return queue(requester, DataExportReport.ALL_TIME).run().id();
    }

    /** Whether a file was made with the same cost and profit columns as a new request would carry (ADR-191). */
    private boolean sameCosts(RunStore.Run file, Map<String, Object> costs) {
        return report.dedupeScope(new ReportDefinition.Prepared(file.params(), file.scope(), file.asOf()))
                .equals(costs);
    }

    private Requested queue(UUID requester, String period) {
        ReportDefinition.Prepared prepared = report.prepare(Map.of(DataExportReport.PERIOD, period));
        return runs.insert(report, "xlsx", prepared, requester, true);
    }

    /**
     * Turns the weekly email on or off, and with {@code costs} (null: unchanged) whether it includes cost and profit
     * (ADR-191); audited with before and after. Only the Owner may (ADR-074 decision 2): the email is theirs, so another
     * administrator sees the switches but cannot change them (403 {@code owner_only}).
     */
    @Transactional
    DataExportApi.Status setWeeklyEmail(boolean on, Boolean costs) {
        Principal principal = CurrentPrincipal.require();
        if (!isOwner(principal.userId())) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "owner_only",
                    "Only the owner",
                    "Only the owner of the business can switch the weekly email on or off.");
        }
        boolean before = weeklyEmail();
        boolean costsBefore = weeklyCosts();
        boolean costsAfter = costs == null ? costsBefore : costs;
        if (before != on || costsBefore != costsAfter) {
            jdbc.sql("""
                INSERT INTO data_export_settings (id, tenant_id, weekly_email, weekly_costs, updated_by)
                VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?)
                ON CONFLICT (tenant_id)
                DO UPDATE SET weekly_email = EXCLUDED.weekly_email, weekly_costs = EXCLUDED.weekly_costs,
                              updated_by = EXCLUDED.updated_by, updated_at = now()
                """)
                    .params(UUID.randomUUID(), on, costsAfter, principal.userId())
                    .update();
            audit.record(new AuditLog.Entry(
                    AUDIT_SETTINGS,
                    "core.data_export_settings",
                    tenant.profile().id(),
                    null,
                    Map.of("weekly_email", before, "weekly_costs", costsBefore),
                    Map.of("weekly_email", on, "weekly_costs", costsAfter)));
        }
        return status();
    }

    /** Whether the weekly copy includes cost and profit: off until the Owner ticks it (ADR-191). */
    boolean weeklyCosts() {
        return jdbc.sql("SELECT weekly_costs FROM data_export_settings")
                .query(Boolean.class)
                .optional()
                .orElse(false);
    }

    /** The switch: on until the Owner turns it off. */
    boolean weeklyEmail() {
        return jdbc.sql("SELECT weekly_email FROM data_export_settings")
                .query(Boolean.class)
                .optional()
                .orElse(true);
    }

    private boolean isOwner(UUID userId) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM users WHERE id = ? AND is_owner AND status = 'active')")
                .param(userId)
                .query(Boolean.class)
                .single();
    }

    private static Instant instant(Timestamp t) {
        return t == null ? null : t.toInstant();
    }
}
