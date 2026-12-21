package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.notifications.EmailAttachments;
import com.rincoltech.bms.core.notifications.NumberKeys;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.notifications.WhatsAppReplies;
import com.rincoltech.bms.core.reporting.ScreenExportJobs;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The owner replies "excel" or "pdf" to the evening WhatsApp message and gets that day's file (issue #1331, slice 3e-4 of
 * #1317, ADR-205). The reply comes through the WhatsApp relay with the number it came from, and nothing else is trusted:
 *
 * <ul>
 *   <li><b>Which business and day.</b> Only a business whose evening report is on, that the operator has opened, and whose
 *       list holds the number; the day is that business's last evening message, if it went out within the message's life of
 *       {@link #MESSAGE_LIFE}. A number on no list, or with no recent message, is not known here, and the relay answers it
 *       with nothing.
 *   <li><b>The file.</b> The Evening report's own Export of the copy sent ({@link EveningReportExport#forReply}), queued for
 *       the Owner, whose access the message itself carries: the report engine makes it, audits it for the Owner by the
 *       system and stores the button's parameters, with no number among them. Its own audit row names the day, the format
 *       and the run, never the number.
 *   <li><b>Back on WhatsApp.</b> When the run is ready, before the sender's next poll, one WhatsApp row carries the file to
 *       the number, found again on the list by its hash; a number taken off the list meanwhile gets nothing. A run that
 *       fails, or takes longer than {@link #WAIT}, gets one short line instead.
 *   <li><b>Only four words.</b> "excel", "xlsx", "xls" or "pdf", in any case and trimmed; anything else, a text to us
 *       included, gets nothing, before any lookup.
 *   <li><b>Limits.</b> At most {@link #PER_DAY} files a number in a day, after which the reply gets nothing; the relay's own
 *       limits per number and in all come first. A file larger than the limit gets the one line too.
 * </ul>
 */
@Service
class EveningReplies implements WhatsAppReplies {

    private static final Logger log = LoggerFactory.getLogger(EveningReplies.class);

    static final String TEMPLATE = "retail.evening_reply";
    static final String XLSX_KIND = "retail_evening_reply_xlsx";
    static final String PDF_KIND = "retail_evening_reply_pdf";

    /** As long as the evening message's own row lives (EveningReportService queues it for 36 hours). */
    static final Duration MESSAGE_LIFE = Duration.ofHours(36);

    /** How long a file may take to be made before the owner is told it could not be. */
    static final Duration WAIT = Duration.ofMinutes(30);

    /** How long the file's WhatsApp row waits for the sender. */
    static final Duration ROW_LIFE = Duration.ofHours(24);

    static final int PER_DAY = 10;

    static final String ASKED = "retail.evening_report.reply_asked";
    static final String SENT = "retail.evening_report.reply_queued";
    static final String NOT_SENT = "retail.evening_report.reply_not_sent";

    private final JdbcClient jdbc;
    private final TenantJobs tenantJobs;
    private final EveningSettingsService settings;
    private final EveningReportExport export;
    private final ScreenExportJobs exports;
    private final Outbox outbox;
    private final AuditLog audit;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final TransactionTemplate writing;
    private final long maxBytes;
    private final NumberKeys numberKeys;

    EveningReplies(
            JdbcClient jdbc,
            TenantJobs tenantJobs,
            EveningSettingsService settings,
            EveningReportExport export,
            ScreenExportJobs exports,
            Outbox outbox,
            AuditLog audit,
            CurrentTenant tenant,
            BusinessClock clock,
            PlatformTransactionManager transactions,
            NumberKeys numberKeys,
            @Value("${bms.retail.evening-report.reply-max-bytes:16777216}") long maxBytes) {
        this.numberKeys = numberKeys;
        this.jdbc = jdbc;
        this.tenantJobs = tenantJobs;
        this.settings = settings;
        this.export = export;
        this.exports = exports;
        this.outbox = outbox;
        this.audit = audit;
        this.tenant = tenant;
        this.clock = clock;
        this.writing = new TransactionTemplate(transactions);
        this.maxBytes = maxBytes;
    }

    /** {@code xlsx} for "excel", "xlsx" or "xls", {@code pdf} for "pdf", in any case and trimmed; anything else null. */
    static String format(String text) {
        String word = text == null ? "" : text.strip().toLowerCase(Locale.ENGLISH);
        return switch (word) {
            case "excel", "xlsx", "xls" -> "xlsx";
            case "pdf" -> "pdf";
            default -> null;
        };
    }

    private record Match(UUID tenantId, LocalDate day) {}

    @Override
    public Optional<Answer> answer(String from, String text) {
        // Only the four words are answered; anything else is chat with us and gets no automatic line. Checked before
        // any
        // lookup, so chat costs no query and says nothing about whether the number is on a list (review of #1332).
        String format = format(text);
        if (format == null) {
            return Optional.empty();
        }
        List<Match> matches = jdbc.sql("SELECT tenant_id, business_date FROM retail_evening_reply_days(?, ?)")
                .params(from, Timestamp.from(clock.now().minus(MESSAGE_LIFE)))
                .query((rs, n) -> new Match(
                        rs.getObject("tenant_id", UUID.class),
                        rs.getDate("business_date").toLocalDate()))
                .list();
        Optional<Match> match =
                matches.stream().filter(m -> settings.allowed(m.tenantId())).findFirst();
        if (match.isEmpty()) {
            return Optional.empty();
        }
        String key = numberKeys.of(from);
        String line = tenantJobs.callAs(
                match.get().tenantId(),
                () -> writing.execute(s -> ask(match.get().day(), format, key)));
        return Optional.of(new Answer(line));
    }

    /** Queues the file of {@code day} for the number with this hash, bound to its business; the line to send back. */
    private String ask(LocalDate day, String format, String key) {
        rekey();
        // One request of a number at a time in its business (issue #1344, review of #1343): the count against the daily
        // limit
        // and the check for a file already being made are read and acted on under this lock, so two replies at once can
        // neither pass the limit together nor both queue the same file. Held until the transaction ends.
        jdbc.sql(
                        "SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant_id') || ':evening-reply:' || ?, 0))")
                .param(key)
                .query((rs, n) -> 0)
                .list();
        Instant now = clock.now();
        long today = jdbc.sql("""
                        SELECT count(*) FROM retail_evening_replies
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND number_key = ? AND created_at > ?
                        """)
                .params(key, Timestamp.from(now.minus(Duration.ofDays(1))))
                .query(Long.class)
                .single();
        if (today >= PER_DAY) {
            return null;
        }
        boolean waiting = jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM retail_evening_replies
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND number_key = ?
                           AND business_date = ? AND format = ? AND status = 'waiting')
                        """)
                .params(key, Date.valueOf(day), format)
                .query(Boolean.class)
                .single();
        if (waiting) {
            return making(format, day);
        }
        Optional<UUID> owner = jdbc.sql("""
                        SELECT id FROM users
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND is_owner AND status = 'active'
                        """).query(UUID.class).optional();
        if (owner.isEmpty()) {
            log.warn("evening report reply not queued: the business has no active Owner");
            return null;
        }
        UUID run = exports.queue(EveningReportExport.KEY, format, export.forReply(day), owner.get());
        UUID id = UUID.randomUUID();
        jdbc.sql("""
                        INSERT INTO retail_evening_replies (id, tenant_id, business_date, format, number_key, run_id,
                            created_at, keyed)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, true)
                        """)
                .params(id, Date.valueOf(day), format, key, run, Timestamp.from(now))
                .update();
        audit.record(AuditLog.Entry.created(
                ASKED,
                "retail.evening",
                id,
                null,
                Map.of("date", day.toString(), "format", format, "run_id", run.toString())));
        return making(format, day);
    }

    private static String words(String format) {
        return "pdf".equals(format) ? "PDF" : "Excel";
    }

    static String making(String format, LocalDate day) {
        return "Making the " + words(format) + " file of your evening report for " + ScreenExports.day(day)
                + ". It will come here in a few minutes.";
    }

    @Override
    public void deliverReady() {
        List<UUID> tenants = jdbc.sql("SELECT retail_evening_replies_waiting()")
                .query(UUID.class)
                .list();
        for (UUID tenantId : tenants) {
            try {
                tenantJobs.callAs(tenantId, () -> writing.execute(s -> deliver(settings.allowed(tenantId))));
            } catch (RuntimeException e) {
                log.error(
                        "evening report replies not delivered tenant={} error={}",
                        tenantId,
                        e.getClass().getSimpleName());
            }
        }
    }

    private record Waiting(UUID id, LocalDate day, String format, String key, UUID run, Instant createdAt) {}

    /** The bound business's files still being made: each sent when ready, or closed. Returns how many were closed. */
    private int deliver(boolean open) {
        rekey();
        List<Waiting> rows = jdbc.sql("""
                        SELECT id, business_date, format, number_key, run_id, created_at FROM retail_evening_replies
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND status = 'waiting'
                         ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED
                        """)
                .query((rs, n) -> new Waiting(
                        rs.getObject("id", UUID.class),
                        rs.getDate("business_date").toLocalDate(),
                        rs.getString("format"),
                        rs.getString("number_key"),
                        rs.getObject("run_id", UUID.class),
                        rs.getTimestamp("created_at").toInstant()))
                .list();
        if (rows.isEmpty()) {
            return 0;
        }
        EveningSettingsService.Row row = settings.read();
        Instant now = clock.now();
        int closed = 0;
        for (Waiting w : rows) {
            Optional<String> phone = open && row.enabled() ? phone(row, w.key()) : Optional.empty();
            if (phone.isEmpty()) {
                close(w, "dropped", "number_not_listed");
                closed++;
                continue;
            }
            String state = exports.state(w.run()).orElse("gone");
            if ("ready".equals(state) && exports.fits(w.run(), maxBytes)) {
                Map<String, String> params = new LinkedHashMap<>();
                params.put(
                        "text",
                        "The " + words(w.format()) + " file of your evening report for " + ScreenExports.day(w.day())
                                + ".");
                params.put(EmailAttachments.PARAM, ("pdf".equals(w.format()) ? PDF_KIND : XLSX_KIND) + ":" + w.id());
                enqueue(phone.get(), w, params);
                close(w, "queued", null);
                closed++;
            } else if (("queued".equals(state) || "running".equals(state))
                    && w.createdAt().isAfter(now.minus(WAIT))) {
                continue;
            } else {
                // A ready file over the size limit would reach the owner as a caption with no file: the line instead.
                String reason = "ready".equals(state)
                        ? "too_large"
                        : "queued".equals(state) || "running".equals(state) ? "timed_out" : "run_" + state;
                Map<String, String> params = new LinkedHashMap<>();
                String file =
                        "The " + words(w.format()) + " file of your evening report for " + ScreenExports.day(w.day());
                // Too big for WhatsApp: asking again would not help, so the owner is sent to the app (D14).
                params.put(
                        "text",
                        "too_large".equals(reason)
                                ? file + " is too big for WhatsApp. Open Evening report in BMS to export it."
                                : file + " could not be made. Reply " + ("pdf".equals(w.format()) ? "pdf" : "excel")
                                        + " to try again.");
                enqueue(phone.get(), w, params);
                close(w, "failed", reason);
                closed++;
            }
        }
        return closed;
    }

    private Optional<String> phone(EveningSettingsService.Row row, String key) {
        return row.phones().stream().filter(p -> numberKeys.of(p).equals(key)).findFirst();
    }

    /** {@link #rekey()} in its own transaction, for the evening job's pass over every business (bound by the caller). */
    int rekeyBound() {
        Integer n = writing.execute(s -> rekey());
        return n == null ? 0 : n;
    }

    /**
     * Re-keys the bound business's reply rows written before issue #1333 (V186: {@code keyed} false), in the caller's
     * transaction: a row whose number is still on the evening list gets that number's keyed hash, found by the old unkeyed
     * one; any other row gets the keyed hash of a value no number has, so it matches nothing, as it already did, and no
     * unkeyed hash is left. Cheap when there is none (a partial index). Returns how many rows it re-keyed.
     *
     * <p>It waits for a row another transaction is re-keying rather than skipping it (issue #1344, review of #1343): a reader
     * that skipped it would read the row under its old key, counting one request too few against the daily limit, missing a
     * file already being made, or answering a download with nothing. The rows are locked in id order, so two re-keys never
     * wait on each other in a circle; a re-key takes milliseconds.
     */
    int rekey() {
        List<String[]> rows = jdbc.sql("""
                        SELECT id, number_key FROM retail_evening_replies
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND NOT keyed
                         ORDER BY id
                         FOR UPDATE
                        """)
                .query((rs, n) -> new String[] {rs.getString("id"), rs.getString("number_key")})
                .list();
        if (rows.isEmpty()) {
            return 0;
        }
        Map<String, String> byLegacy = new LinkedHashMap<>();
        for (String phone : settings.read().phones()) {
            byLegacy.putIfAbsent(NumberKeys.legacy(phone), phone);
        }
        for (String[] r : rows) {
            String phone = byLegacy.get(r[1]);
            String key = phone != null ? numberKeys.of(phone) : numberKeys.of("retired:" + r[0]);
            jdbc.sql("UPDATE retail_evening_replies SET number_key = ?, keyed = true"
                            + " WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = ?")
                    .params(key, UUID.fromString(r[0]))
                    .update();
        }
        log.info("evening report replies re-keyed rows={}", rows.size());
        return rows.size();
    }

    private void enqueue(String phone, Waiting w, Map<String, String> params) {
        outbox.enqueue(new Outbox.Message(
                Outbox.WHATSAPP,
                phone,
                TEMPLATE,
                params,
                "retail.evening_reply:" + tenant.profile().id() + ":" + w.id(),
                null,
                clock.now().plus(ROW_LIFE)));
    }

    private void close(Waiting w, String status, String reason) {
        jdbc.sql("""
                        UPDATE retail_evening_replies SET status = ?, reason = ?, finished_at = ?
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = ?
                        """)
                .params(status, reason, Timestamp.from(clock.now()), w.id())
                .update();
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("date", w.day().toString());
        after.put("format", w.format());
        after.put("run_id", w.run().toString());
        after.put("status", status);
        if (reason != null) {
            after.put("reason", reason);
        }
        audit.record(AuditLog.Entry.created(
                "queued".equals(status) ? SENT : NOT_SENT, "retail.evening", w.id(), null, after));
    }

    /**
     * The file of a reply's WhatsApp row, for the relay's download: only a row sent to the outbox, while the business is
     * still open for the evening report and the number still on its list, and only the format it was asked in.
     */
    Optional<ScreenExportJobs.File> file(UUID tenantId, String id, String format) {
        UUID replyId;
        try {
            replyId = UUID.fromString(id);
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
        if (!settings.allowed(tenantId)) {
            return Optional.empty();
        }
        return tenantJobs.callAs(tenantId, () -> {
            Optional<UUID> run = writing.execute(s -> {
                rekey();
                Optional<String[]> reply = jdbc.sql("""
                                SELECT run_id, number_key FROM retail_evening_replies
                                 WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = ? AND format = ?
                                   AND status = 'queued'
                                """)
                        .params(replyId, format)
                        .query((rs, n) -> new String[] {rs.getString("run_id"), rs.getString("number_key")})
                        .optional();
                EveningSettingsService.Row row = settings.read();
                return reply.filter(r -> row.enabled() && phone(row, r[1]).isPresent())
                        .map(r -> UUID.fromString(r[0]));
            });
            return run.flatMap(r -> exports.file(r, maxBytes));
        });
    }
}
