package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.notifications.EmailAttachments;
import com.rincoltech.bms.core.notifications.EmailRefusals;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.reporting.internal.RunService.Requested;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.Letterheads;
import com.rincoltech.bms.core.tenancy.PlatformHost;
import com.rincoltech.bms.kernel.BusinessClock;
import java.sql.Timestamp;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.time.temporal.TemporalAdjusters;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The weekly copy of the business's data (issue #334 step 1, ADR-074), the job {@code core.reporting.data-export-weekly}
 * every 15 minutes. For each active business, and each whose subscription ended less than 90 days ago (ADR-074 decision 7),
 * in two short transactions of its own:
 *
 * <ol>
 *   <li><b>Queue.</b> From 02:00 on Monday in the business's time zone, while the weekly email is on, the week's workbook is
 *       queued as an ordinary run of {@code core.data_export} requested for the Owner (ADR-062), made without the columns of
 *       personal data because it is made to be emailed (decision 6), and the week's row of
 *       {@code data_export_weekly} is written. The row is unique per business and week, so a second tick, a second instance
 *       or a restart queues nothing more. With no active Owner who has an email address the week is recorded as skipped.
 *   <li><b>Email.</b> A week whose run is ready is written to the outbox for the Owner, once (the row's id is the outbox
 *       key), and the week is {@code queued}; it becomes {@code emailed} only when the outbox records the email sent, or
 *       {@code failed} when the outbox gives it up, so the card shows what happened. The workbook is attached when it
 *       is at most {@code bms.data-export.attach-max-bytes}, else the email links to Business set-up, where the
 *       signed-in Owner downloads the full copy. An Owner's address the platform's configuration already refuses (off
 *       the staging allow-list, ADR-187) ends the week at once as failed with that code, and nothing is written to the
 *       outbox. A week the outbox gave up ends as failed with the outbox's own code ({@code smtp_timeout},
 *       {@code recipient_suppressed}, {@code smtp_rejected_550} and the like), {@code email_failed} only when the
 *       outbox names none; each failure is logged with the business, the week and the code. A run that failed or was
 *       cancelled ends the week as failed with its code, and the Owner gets a short email saying this week's copy could
 *       not be made and that they can download one from Business set-up. A week the Owner switched the email off for
 *       after it was queued, and before its email was written, ends as skipped ({@code switched_off}) and sends
 *       nothing.
 * </ol>
 *
 * The runs themselves are made by the report runner like any other (one at a time per business, read only).
 */
@Component
class DataExportWeekly {

    private static final Logger log = LoggerFactory.getLogger(DataExportWeekly.class);

    static final String ATTACHED = "core.data_export_weekly";
    static final String LINKED = "core.data_export_weekly_link";
    static final String NOT_MADE = "core.data_export_weekly_failed";

    /** The first moment of the week, in the business's time zone, at which the week's copy is made. */
    static final LocalTime FROM = LocalTime.of(2, 0);

    /** The reason of a week whose email failed when the outbox gives no code of its own. */
    static final String EMAIL_FAILED = "email_failed";

    /** A reason as {@code data_export_weekly.reason} accepts it (V91). */
    private static final String REASON = "^[a-z][a-z0-9_]{2,60}$";

    /** The prefix the outbox puts before a sender's own failure code (OutboxDispatcher.safeError). */
    private static final String SEND_FAILURE = "SendFailure: ";

    private final JdbcClient jdbc;
    private final TenantJobs tenantJobs;
    private final RunService runs;
    private final DataExportReport report;
    private final DataExportService exports;
    private final Outbox outbox;
    private final CurrentTenant tenant;
    private final Letterheads letterheads;
    private final PlatformHost hosts;
    private final BusinessClock clock;
    private final TransactionTemplate tx;
    private final long attachMaxBytes;
    private final ObjectProvider<EmailRefusals> refusals;

    DataExportWeekly(
            JdbcClient jdbc,
            TenantJobs tenantJobs,
            RunService runs,
            DataExportReport report,
            DataExportService exports,
            Outbox outbox,
            CurrentTenant tenant,
            Letterheads letterheads,
            PlatformHost hosts,
            BusinessClock clock,
            PlatformTransactionManager transactions,
            @Value("${bms.data-export.attach-max-bytes:5242880}") long attachMaxBytes,
            ObjectProvider<EmailRefusals> refusals) {
        this.jdbc = jdbc;
        this.tenantJobs = tenantJobs;
        this.runs = runs;
        this.report = report;
        this.exports = exports;
        this.outbox = outbox;
        this.tenant = tenant;
        this.letterheads = letterheads;
        this.hosts = hosts;
        this.clock = clock;
        this.tx = new TransactionTemplate(transactions);
        this.attachMaxBytes = attachMaxBytes;
        this.refusals = refusals;
    }

    /** One pass over every business the email goes to; returns how many emails it queued. */
    int tick() {
        int emailed = 0;
        int failures = 0;
        // Every active business, and one whose subscription ended less than 90 days ago (decision 7).
        for (UUID tenantId : jdbc.sql("SELECT app_data_export_weekly_tenants(?)")
                .param(Timestamp.from(clock.now()))
                .query(UUID.class)
                .list()) {
            try {
                emailed += tenantJobs.callAs(tenantId, () -> {
                    tx.executeWithoutResult(this::queueWeek);
                    Integer sent = tx.execute(s -> deliver());
                    return sent == null ? 0 : sent;
                });
            } catch (RuntimeException e) {
                failures++;
                log.error("weekly data export failed for tenant {}: {}", tenantId, RunExecutor.describe(e));
            }
        }
        if (failures > 0) {
            throw new IllegalStateException("weekly data export failed for " + failures + " tenant(s)");
        }
        return emailed;
    }

    /** The Monday that starts the business week holding {@code at}. */
    static LocalDate weekOf(ZonedDateTime at) {
        return at.toLocalDate().with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
    }

    private record Owner(UUID id, String name, String email) {}

    private Optional<Owner> owner(UUID only) {
        return jdbc.sql("""
                        SELECT id, full_name, email FROM users
                         WHERE is_owner AND status = 'active' AND email IS NOT NULL AND (CAST(? AS uuid) IS NULL OR id = ?)
                         ORDER BY id LIMIT 1
                        """)
                .params(only, only)
                .query((rs, n) ->
                        new Owner(rs.getObject("id", UUID.class), rs.getString("full_name"), rs.getString("email")))
                .optional();
    }

    private void queueWeek(TransactionStatus status) {
        if (!exports.weeklyEmail()) {
            return;
        }
        ZonedDateTime now = clock.now().atZone(tenant.profile().timezone());
        if (now.getDayOfWeek() == DayOfWeek.MONDAY && now.toLocalTime().isBefore(FROM)) {
            return;
        }
        LocalDate week = weekOf(now);
        boolean done = jdbc.sql("SELECT EXISTS (SELECT 1 FROM data_export_weekly WHERE week_of = ?)")
                .param(week)
                .query(Boolean.class)
                .single();
        if (done) {
            return;
        }
        Optional<Owner> owner = owner(null);
        if (owner.isEmpty()) {
            jdbc.sql("""
                            INSERT INTO data_export_weekly (id, tenant_id, week_of, status, reason, finished_at)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, 'skipped', 'no_owner_email', ?)
                            ON CONFLICT (tenant_id, week_of) DO NOTHING
                            """)
                    .params(UUID.randomUUID(), week, Timestamp.from(clock.now()))
                    .update();
            return;
        }
        // The copy made to be emailed: without the columns of personal data (ADR-074 decision 6).
        Requested run = runs.insert(
                report,
                "xlsx",
                report.weekly(exports.weeklyCosts()),
                owner.get().id(),
                false);
        int written = jdbc.sql("""
                        INSERT INTO data_export_weekly (id, tenant_id, week_of, run_id, recipient_user_id, status)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, 'preparing')
                        ON CONFLICT (tenant_id, week_of) DO NOTHING
                        """)
                .params(UUID.randomUUID(), week, run.run().id(), owner.get().id())
                .update();
        if (written == 0) {
            // Another tick queued this week first: the run queued here goes with this transaction.
            status.setRollbackOnly();
        }
    }

    private record Week(
            UUID id,
            String status,
            UUID runId,
            UUID recipient,
            String runStatus,
            Long sizeBytes,
            LocalDate asOf,
            Instant expiresAt,
            String error) {}

    private int deliver() {
        List<Week> open = jdbc.sql("""
                        SELECT w.id, w.status AS week_status, w.run_id, w.recipient_user_id, r.status, r.size_bytes, r.as_of,
                               r.expires_at, r.error
                          FROM data_export_weekly w JOIN report_runs r ON r.id = w.run_id
                         WHERE w.status IN ('preparing', 'queued')
                         ORDER BY w.week_of
                           FOR UPDATE OF w SKIP LOCKED
                        """)
                .query((rs, n) -> new Week(
                        rs.getObject("id", UUID.class),
                        rs.getString("week_status"),
                        rs.getObject("run_id", UUID.class),
                        rs.getObject("recipient_user_id", UUID.class),
                        rs.getString("status"),
                        rs.getObject("size_bytes", Long.class),
                        rs.getObject("as_of", LocalDate.class),
                        rs.getTimestamp("expires_at") == null
                                ? null
                                : rs.getTimestamp("expires_at").toInstant(),
                        rs.getString("error")))
                .list();
        int emailed = 0;
        for (Week w : open) {
            if (w.status().equals("queued")) {
                outcome(w);
                continue;
            }
            if (!exports.weeklyEmail()) {
                // Switched off after the week was queued: no email at all. The run stays an ordinary one of its 30
                // days.
                close(w.id(), "skipped", null, "switched_off");
                continue;
            }
            switch (w.runStatus()) {
                case "ready" -> {
                    if (email(w)) {
                        emailed++;
                    }
                }
                case "failed" -> notMade(w, w.error());
                case "cancelled" -> notMade(w, "cancelled");
                default -> {
                    // Still queued or running: the next tick looks again.
                }
            }
        }
        return emailed;
    }

    private boolean email(Week w) {
        Optional<Owner> owner = owner(w.recipient());
        if (owner.isEmpty()) {
            close(w.id(), "failed", null, "no_owner_email");
            return false;
        }
        EmailRefusals policy = refusals.getIfAvailable();
        String refused =
                policy == null ? null : policy.configuredRefusal(owner.get().email());
        if (refused != null) {
            // Known before any send (ADR-187): the week ends now with the real reason, not a tick later.
            String reason = reasonOf(refused);
            close(w.id(), "failed", null, reason);
            logFailure(w, reason);
            return false;
        }
        boolean attach = w.sizeBytes() != null && w.sizeBytes() <= attachMaxBytes;
        Map<String, String> params = new HashMap<>();
        params.put("owner_name", owner.get().name());
        params.put("business_name", businessName());
        params.put("as_of", ReportFormats.date(w.asOf()));
        params.put("link", hosts.tenantOrigin(tenant.profile().slug()) + "/staff/setup");
        if (attach) {
            params.put(EmailAttachments.PARAM, DataExportAttachments.KIND + ":" + w.runId());
        }
        outbox.enqueue(new Outbox.Message(
                Outbox.EMAIL,
                owner.get().email(),
                attach ? ATTACHED : LINKED,
                params,
                "core.data_export_weekly:" + w.id(),
                null,
                // An attached file cannot be read after its expiry, so the row is not sent after it either; a linked
                // email names no file and does not expire. A ready run always has an expiry (V49), but none is assumed.
                attach ? w.expiresAt() : null));
        jdbc.sql("UPDATE data_export_weekly SET status = 'queued', attached = ? WHERE id = ?")
                .params(attach, w.id())
                .update();
        return true;
    }

    /**
     * A week whose email is in the outbox ends as the outbox says: emailed once it was sent (a sent row is purged after its
     * days, so no row is a sent one), failed with the outbox's own code when the outbox gave it up (ADR-187); still
     * pending, the next tick looks again.
     */
    private void outcome(Week w) {
        // No row when the outbox has none for the week.
        Optional<String[]> row = jdbc.sql("SELECT status, last_error FROM app_data_export_weekly_email_outcome(?)")
                .param(w.id())
                .query((rs, n) -> new String[] {rs.getString("status"), rs.getString("last_error")})
                .optional();
        String sent = row.map(r -> r[0]).orElse(null);
        if (sent == null || sent.equals("sent")) {
            jdbc.sql("UPDATE data_export_weekly SET status = 'emailed', finished_at = ? WHERE id = ?")
                    .params(Timestamp.from(clock.now()), w.id())
                    .update();
        } else if (sent.equals("failed")) {
            String reason = reasonOf(row.get()[1]);
            jdbc.sql("UPDATE data_export_weekly SET status = 'failed', reason = ?, finished_at = ? WHERE id = ?")
                    .params(reason, Timestamp.from(clock.now()), w.id())
                    .update();
            logFailure(w, reason);
        }
    }

    /**
     * The week's reason for an email that failed (ADR-187): the outbox's code ({@code not_on_staging_allowlist},
     * {@code recipient_suppressed}, {@code expired}) or a sender's ({@code SendFailure: smtp_timeout} gives
     * {@code smtp_timeout}); {@link #EMAIL_FAILED} when there is none, or when what is there is not a code (an
     * exception's class name), so the column only ever holds a code.
     */
    static String reasonOf(String outboxError) {
        if (outboxError == null) {
            return EMAIL_FAILED;
        }
        String code = outboxError.startsWith(SEND_FAILURE) ? outboxError.substring(SEND_FAILURE.length()) : outboxError;
        return code.strip().matches(REASON) ? code.strip() : EMAIL_FAILED;
    }

    /** One line per failed week: the business, the week and the code, never the address (ADR-187). */
    private void logFailure(Week w, String reason) {
        log.warn(
                "weekly data export email not sent: tenant={} week={} reason={}",
                tenant.profile().id(),
                w.id(),
                reason);
    }

    /**
     * A week whose run failed (a timeout among the reasons) or was cancelled ends as failed with its code, and the Owner is
     * told in a short email, once (the week's own outbox key), that this week's copy could not be made and where to download
     * one.
     */
    private void notMade(Week w, String reason) {
        close(w.id(), "failed", null, reason == null ? "run_failed" : reason);
        Optional<Owner> owner = owner(w.recipient());
        if (owner.isEmpty()) {
            return;
        }
        Map<String, String> params = new HashMap<>();
        params.put("owner_name", owner.get().name());
        params.put("business_name", businessName());
        params.put("link", hosts.tenantOrigin(tenant.profile().slug()) + "/staff/setup");
        outbox.enqueue(new Outbox.Message(
                Outbox.EMAIL, owner.get().email(), NOT_MADE, params, "core.data_export_weekly:" + w.id(), null, null));
    }

    private void close(UUID id, String status, Boolean attached, String reason) {
        jdbc.sql("UPDATE data_export_weekly SET status = ?, attached = ?, reason = ?, finished_at = ? WHERE id = ?")
                .params(status, attached, reason, Timestamp.from(clock.now()), id)
                .update();
    }

    private String businessName() {
        String display = letterheads.current().displayName();
        return display == null || display.isBlank() ? tenant.profile().name() : display;
    }
}
