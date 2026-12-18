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
    private static final String NOT_DATA = " action NOT LIKE 'core.auth.%'"
            + " AND entity_type NOT IN ('core.report_run', 'core.document', 'core.documents', 'core.push_subscription',"
            + " 'core.feedback', 'core.data_export_settings', 'core.ai', 'core.help')";

    /**
     * Whether anything in the business changed since this workbook was asked for (ADR-188): one row of the business's audit
     * log written at or after the run's own request row ({@code core.reports.run}), apart from {@link #NOT_DATA}. Every write
     * of the business is audited in its own transaction (chapter 6 section 6.5); both times are the database's, so the
     * comparison never mixes clocks. The log is read through RLS and its {@code (tenant_id, created_at DESC)} index, from the
     * request on only, so the check costs a short index range however large the business. A change made after the request
     * and before the snapshot makes the file out of date too: it may only cost a rebuild, never a stale file.
     */
    boolean changedSince(RunStore.Run run) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM audit_log"
                        + " WHERE created_at >= coalesce((SELECT min(r.created_at) FROM audit_log r"
                        + " WHERE r.entity_type = 'core.report_run' AND r.entity_id = ? AND r.action = 'core.reports.run'), ?)"
                        + " AND" + NOT_DATA + ")")
                .params(run.id(), Timestamp.from(run.createdAt()))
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
     * unless {@code fresh} asks for a new one anyway (ADR-188): both answer 200 with the run, no new job.
     */
    @Transactional
    Requested request(String idempotencyKey, boolean fresh) {
        UUID requester = CurrentPrincipal.require().userId();
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            return reuseOrQueue(requester, fresh);
        }
        AtomicBoolean created = new AtomicBoolean();
        Idempotency.Outcome<ReportsApi.RunView> outcome = idempotency.once(
                idempotencyKey,
                "POST",
                "/api/v1/data-export/runs",
                Map.of("fresh", fresh),
                ReportsApi.RunView.class,
                () -> {
                    Requested made = reuseOrQueue(requester, fresh);
                    created.set(made.created());
                    return made.run();
                });
        return new Requested(outcome.body(), created.get() && !outcome.replayed());
    }

    private Requested reuseOrQueue(UUID requester, boolean fresh) {
        if (!fresh) {
            java.util.Optional<RunStore.Run> file = lastFile(requester);
            if (file.isPresent() && !changedSince(file.get())) {
                return new Requested(runs.view(file.get()), false);
            }
        }
        return queue(requester);
    }

    @Override
    @Transactional
    public UUID requestFullCopy(UUID requester) {
        return queue(requester).run().id();
    }

    private Requested queue(UUID requester) {
        ReportDefinition.Prepared prepared = report.prepare(Map.of());
        return runs.insert(report, "xlsx", prepared, requester, true);
    }

    /**
     * Turns the weekly email on or off; audited with before and after. Only the Owner may (ADR-074 decision 2): the email is
     * theirs, so another administrator sees the switch but cannot change it (403 {@code owner_only}).
     */
    @Transactional
    DataExportApi.Status setWeeklyEmail(boolean on) {
        Principal principal = CurrentPrincipal.require();
        if (!isOwner(principal.userId())) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "owner_only",
                    "Only the owner",
                    "Only the owner of the business can switch the weekly email on or off.");
        }
        boolean before = weeklyEmail();
        if (before != on) {
            jdbc.sql("""
                            INSERT INTO data_export_settings (id, tenant_id, weekly_email, updated_by)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?)
                            ON CONFLICT (tenant_id)
                            DO UPDATE SET weekly_email = EXCLUDED.weekly_email, updated_by = EXCLUDED.updated_by,
                                          updated_at = now()
                            """).params(UUID.randomUUID(), on, principal.userId()).update();
            audit.record(new AuditLog.Entry(
                    AUDIT_SETTINGS,
                    "core.data_export_settings",
                    tenant.profile().id(),
                    null,
                    Map.of("weekly_email", before),
                    Map.of("weekly_email", on)));
        }
        return status();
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
