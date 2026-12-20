package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.PlatformHost;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The evening report's link (issue #1307, ADR-204): a short address in the evening WhatsApp message that opens the same report
 * in the app, where it can be exported. The address carries only a random token, after a {@code #} so it is never sent to a
 * server in a request line or kept in a log: no figures, no date, no business data. The token alone opens nothing: the app
 * asks a signed-in person with profit access in every shop (the owner and the administrators, as the report page itself) to
 * open it, and only then says which day it names. The database keeps the token's SHA-256, never the token; a link stops
 * working after {@code bms.retail.evening-report.link-days} (seven by default).
 */
@Component
class EveningLinks {

    static final String PATH = "/staff/retail/evening-report#link=";
    /** 32 random bytes as base64url: 43 characters. */
    static final Pattern TOKEN = Pattern.compile("^[A-Za-z0-9_-]{43}$");

    private static final SecureRandom RANDOM = new SecureRandom();

    private final JdbcClient jdbc;
    private final PlatformHost hosts;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    private final Duration life;

    EveningLinks(
            JdbcClient jdbc,
            PlatformHost hosts,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            @Value("${bms.retail.evening-report.link-days:7}") int days) {
        this.jdbc = jdbc;
        this.hosts = hosts;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
        this.life = Duration.ofDays(Math.max(1, days));
    }

    int days() {
        return (int) life.toDays();
    }

    /**
     * A new link to the report of {@code day}, as the message shows it; stored by its hash. Links that expired more than a
     * month ago are deleted on the way.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    String make(LocalDate day) {
        byte[] random = new byte[32];
        RANDOM.nextBytes(random);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(random);
        Instant now = clock.now();
        jdbc.sql("""
                        DELETE FROM retail_evening_links
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND expires_at < ?
                        """).param(Timestamp.from(now.minus(Duration.ofDays(30)))).update();
        jdbc.sql("""
                        INSERT INTO retail_evening_links (id, tenant_id, business_date, token_hash, expires_at, created_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?)
                        """)
                .params(
                        UUID.randomUUID(),
                        Date.valueOf(day),
                        hash(token),
                        Timestamp.from(now.plus(life)),
                        Timestamp.from(now))
                .update();
        return hosts.tenantOrigin(tenant.profile().slug()) + PATH + token;
    }

    /** The day a link opens. 404 for a token this business never made, 410 for one that has expired. */
    @Transactional
    LocalDate open(String token) {
        if (token == null || !TOKEN.matcher(token).matches()) {
            throw unknown();
        }
        record Row(UUID id, LocalDate day, Instant expires) {}
        Row row = jdbc.sql("""
                        SELECT id, business_date, expires_at FROM retail_evening_links
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND token_hash = ?
                        """)
                .param(hash(token))
                .query((rs, n) -> new Row(
                        rs.getObject(1, UUID.class),
                        rs.getDate(2).toLocalDate(),
                        rs.getTimestamp(3).toInstant()))
                .optional()
                .orElseThrow(EveningLinks::unknown);
        Instant now = clock.now();
        if (!now.isBefore(row.expires())) {
            throw new ApiException(
                    HttpStatus.GONE,
                    "evening_link_expired",
                    "This link has expired",
                    "Pick the day on the Evening report page instead.");
        }
        jdbc.sql("UPDATE retail_evening_links SET opened_at = ? WHERE id = ?")
                .params(Timestamp.from(now), row.id())
                .update();
        audit.record(AuditLog.Entry.created(
                "retail.evening_report.link_opened",
                "retail.evening",
                row.id(),
                null,
                Map.of("date", row.day().toString())));
        return row.day();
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
