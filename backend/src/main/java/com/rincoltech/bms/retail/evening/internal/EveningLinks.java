package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.identity.DataKeys;
import com.rincoltech.bms.core.notifications.NumberKeys;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.PlatformHost;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The evening report's link (issue #1307, ADR-204): a short address in the evening WhatsApp message that opens the same report
 * in the app, where it can be exported. The address carries only a random token, after a {@code #} so it is never sent to a
 * server in a request line or kept in a log: no figures, no date, no business data. The token alone opens nothing: the app
 * asks a signed-in person with profit access in every shop (the owner and the administrators, as the report page itself) to
 * open it, and only then says which day it names. The database keeps the token's SHA-256, never the token; a link stops
 * working after {@code bms.retail.evening-report.link-days} (seven by default).
 *
 * <p>Issue #1314: one link per number and day, so the audit of an opening says which number's message it was (by the
 * number's key, never the number). The token is HMAC-SHA-256 of the business, the day and the number under a key derived
 * from the data key, so a send tried again for the same day gives the same token and the same row, never a second live
 * link. A token that is not this business's, or has expired, is audited as refused, and a person refused
 * {@link #REFUSALS} times in {@link #REFUSAL_WINDOW} is answered 429 until the window passes.
 */
@Component
class EveningLinks {

    static final String PATH = "/staff/retail/evening-report#link=";
    /** 32 random bytes as base64url: 43 characters. */
    static final Pattern TOKEN = Pattern.compile("^[A-Za-z0-9_-]{43}$");

    /** The purpose label of the token under the data key. */
    static final String PURPOSE = "retail.evening-link.v1";

    /** Refused opens of one person, in {@link #REFUSAL_WINDOW}, after which the answer is 429. */
    static final int REFUSALS = 10;

    static final Duration REFUSAL_WINDOW = Duration.ofMinutes(15);

    static final String REFUSED = "retail.evening_report.link_refused";

    private final JdbcClient jdbc;
    private final PlatformHost hosts;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    private final DataKeys keys;
    private final NumberKeys numberKeys;
    private final TransactionTemplate alone;
    private final Duration life;

    EveningLinks(
            JdbcClient jdbc,
            PlatformHost hosts,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            DataKeys keys,
            NumberKeys numberKeys,
            PlatformTransactionManager transactions,
            @Value("${bms.retail.evening-report.link-days:7}") int days) {
        this.jdbc = jdbc;
        this.hosts = hosts;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
        this.keys = keys;
        this.numberKeys = numberKeys;
        this.alone = new TransactionTemplate(transactions);
        this.alone.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.life = Duration.ofDays(Math.max(1, days));
    }

    int days() {
        return (int) life.toDays();
    }

    /**
     * The link of each number to the report of {@code day}, as the messages show them, by number; stored by the token's
     * hash and the number's key. Made again for the same day (a send tried again), each number gets the same token and
     * keeps its one row. Links that expired more than a month ago are deleted on the way.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    Map<String, String> make(LocalDate day, List<String> phones) {
        Instant now = clock.now();
        jdbc.sql("""
                        DELETE FROM retail_evening_links
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND expires_at < ?
                        """).param(Timestamp.from(now.minus(Duration.ofDays(30)))).update();
        String origin = hosts.tenantOrigin(tenant.profile().slug());
        Map<String, String> out = new LinkedHashMap<>();
        for (String phone : phones) {
            String token = token(day, phone);
            // One live token per number and day (issue #1314). The same token again changes nothing; a different one
            // (the
            // data key was rotated since) replaces it, and the earlier one stops working.
            jdbc.sql("""
                            INSERT INTO retail_evening_links (id, tenant_id, business_date, number_key, token_hash,
                                expires_at, created_at)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?)
                            ON CONFLICT (tenant_id, business_date, number_key) WHERE number_key IS NOT NULL
                            DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at,
                                          created_at = EXCLUDED.created_at, opened_at = NULL
                             WHERE retail_evening_links.token_hash <> EXCLUDED.token_hash
                            """)
                    .params(
                            UUID.randomUUID(),
                            Date.valueOf(day),
                            numberKeys.of(phone),
                            hash(token),
                            Timestamp.from(now.plus(life)),
                            Timestamp.from(now))
                    .update();
            out.put(phone, origin + PATH + token);
        }
        return out;
    }

    /** The token of one number's link to one day of the bound business: 43 base64url characters. */
    String token(LocalDate day, String phone) {
        byte[] digest = HexFormat.of()
                .parseHex(keys.blindIndex(PURPOSE, tenant.profile().id() + "|" + day + "|" + phone));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
    }

    /**
     * The day a link opens. 404 for a token this business never made, 410 for one that has expired; both audited as
     * refused in their own transaction, and 429 for a person refused {@link #REFUSALS} times in {@link #REFUSAL_WINDOW}
     * (issue #1314).
     */
    @Transactional
    LocalDate open(String token) {
        Long refused = jdbc.sql("""
                        SELECT count(*) FROM audit_log
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND actor_user_id = ? AND action = ?
                           AND created_at > now() - make_interval(secs => ?)
                        """)
                .params(CurrentPrincipal.require().userId(), REFUSED, REFUSAL_WINDOW.toSeconds())
                .query(Long.class)
                .single();
        if (refused >= REFUSALS) {
            throw new ApiException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "evening_link_too_many",
                    "Too many links that do not open",
                    "Wait a few minutes, or pick the day on the Evening report page instead.");
        }
        if (token == null || !TOKEN.matcher(token).matches()) {
            throw refused("unknown", null, unknown());
        }
        record Row(UUID id, LocalDate day, Instant expires, String numberKey) {}
        Row row = jdbc.sql("""
                        SELECT id, business_date, expires_at, number_key FROM retail_evening_links
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND token_hash = ?
                        """)
                .param(hash(token))
                .query((rs, n) -> new Row(
                        rs.getObject(1, UUID.class),
                        rs.getDate(2).toLocalDate(),
                        rs.getTimestamp(3).toInstant(),
                        rs.getString(4)))
                .optional()
                .orElseThrow(() -> refused("unknown", null, unknown()));
        Instant now = clock.now();
        if (!now.isBefore(row.expires())) {
            throw refused(
                    "expired",
                    row.day(),
                    new ApiException(
                            HttpStatus.GONE,
                            "evening_link_expired",
                            "This link has expired",
                            "Pick the day on the Evening report page instead."));
        }
        jdbc.sql("UPDATE retail_evening_links SET opened_at = ? WHERE id = ?")
                .params(Timestamp.from(now), row.id())
                .update();
        // Which number's message was opened, by the number's key (issue #1314); none on a link made before.
        Map<String, Object> opened = new LinkedHashMap<>();
        opened.put("date", row.day().toString());
        if (row.numberKey() != null) {
            opened.put("number_key", row.numberKey());
        }
        audit.record(
                AuditLog.Entry.created("retail.evening_report.link_opened", "retail.evening", row.id(), null, opened));
        return row.day();
    }

    /**
     * Audits a refused open in its own transaction, so the refusal is kept although the request fails, and returns the
     * answer to throw. Never the token: only why, and the day of an expired link.
     */
    private ApiException refused(String reason, LocalDate day, ApiException answer) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("reason", reason);
        if (day != null) {
            data.put("date", day.toString());
        }
        alone.executeWithoutResult(
                status -> audit.record(AuditLog.Entry.created(REFUSED, "retail.evening", null, null, data)));
        return answer;
    }

    private static ApiException unknown() {
        return new ApiException(
                HttpStatus.NOT_FOUND,
                "evening_link_unknown",
                "This link does not open a report",
                "It may be for another business. Pick the day on the Evening report page instead.");
    }

    static String hash(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
