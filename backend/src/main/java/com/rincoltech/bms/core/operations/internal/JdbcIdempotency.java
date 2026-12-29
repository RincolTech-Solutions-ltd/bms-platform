package com.rincoltech.bms.core.operations.internal;

import com.rincoltech.bms.core.identity.DataKeys;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Chapter 7 section 7.8 on {@code idempotency_keys}. Every request with a key first takes a transaction lock on the
 * business and the key, whoever sends it, so a concurrent request with the same key waits for the first to commit or
 * roll back; {@code lock_timeout} bounds that wait at 5 seconds (409 {@code idempotency_in_progress}). Under the lock it
 * reads the key's row in this business: the caller's own row is replayed or refused as before; a row of anyone else is
 * refused with 422 {@code idempotency_key_other_user} and its stored answer is never read into the response (issue #852,
 * ADR-026 decision 5).
 *
 * <p>The request is kept only as a keyed hash (issue #1310): HMAC-SHA-256 under a key derived from the data key for this
 * purpose ({@link DataKeys#blindIndex}). A body can hold a search or a form with a phone number or a national ID in it,
 * and a plain SHA-256 of it could be turned back into the number by trying every one; without the data key the stored hash
 * says nothing. A row stored before the change keeps its plain SHA-256 until it expires (7 days) and still matches its
 * retry, as does a row hashed under a retired data key.
 */
@Service
class JdbcIdempotency implements Idempotency {

    /** The purpose label of the request hash under the data key. */
    static final String PURPOSE = "idempotency-request.v1";

    private final JdbcClient jdbc;
    private final ObjectMapper mapper;
    private final DataKeys keys;

    JdbcIdempotency(JdbcClient jdbc, ObjectMapper mapper, DataKeys keys) {
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.keys = keys;
    }

    private record Stored(String requestHash, String body) {}

    /**
     * The transaction lock of one key in the bound business. A test that holds a key in progress takes the same lock
     * (HeldIdempotencyKey).
     */
    static final String LOCK_SQL =
            "SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.tenant_id') || ':idempotency:' || ?, 0))";

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public <T> Outcome<T> once(
            String key, String method, String path, Object request, Class<T> responseType, Supplier<T> work) {
        return run(CurrentPrincipal.require().userId(), key, method, path, request, responseType, null, work);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public <T> Outcome<T> onceAsJob(
            String job, String key, String method, String path, Object request, Class<T> type, Supplier<T> work) {
        return run(Idempotency.jobPrincipal(job), key, method, path, request, type, null, work);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public <T> Outcome<T> onceForGood(
            String key, String method, String path, Object request, Class<T> type, Kept<T> kept, Supplier<T> work) {
        return run(CurrentPrincipal.require().userId(), key, method, path, request, type, kept, work);
    }

    /** A row of recorded_entries: who sent the key, to which route, what it said ({@link SentFacts}) and what it became. */
    private record Recorded(UUID principal, String route, String sent, Entry entry) {}

    /**
     * What a key became, for good (ADR-249). Read and written only under the lock of the key ({@link #LOCK_SQL}), so the
     * insert after the work never meets another one and adds no wait to the lock order of ADR-120 decision 8.
     */
    private Optional<Recorded> recorded(String key) {
        return jdbc.sql("""
                        SELECT principal_id, method || ' ' || path AS route, sent::text AS sent, record_id,
                               detail::text AS detail
                          FROM recorded_entries
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND key = ?
                        """)
                .param(key)
                .query((rs, n) -> new Recorded(
                        rs.getObject("principal_id", UUID.class),
                        rs.getString("route"),
                        rs.getString("sent"),
                        new Entry(rs.getObject("record_id", UUID.class), rs.getString("detail"))))
                .optional();
    }

    private void keep(UUID principal, String key, String method, String path, JsonNode sent, Entry entry) {
        jdbc.sql("""
                        INSERT INTO recorded_entries (tenant_id, key, principal_id, method, path, sent, record_id, detail)
                        VALUES (current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, CAST(? AS jsonb), ?, CAST(? AS jsonb))
                        """)
                .params(key, principal, method, path, mapper.writeValueAsString(sent), entry.recordId(), entry.detail())
                .update();
    }

    private static ApiException otherUser() {
        // Neither the other person's answer nor whether their request matched this one is told.
        return ApiException.rule(
                Idempotency.OTHER_USER,
                "Someone else in this business already used this Idempotency-Key. Nothing was saved; send the"
                        + " request again with a new key.");
    }

    private static ApiException keyReused() {
        return ApiException.rule(Idempotency.KEY_REUSED, "This Idempotency-Key was used for a different request.");
    }

    // JUSTIFICATION-A3: issue #1740 adds what a key became for good to the one protocol method; its steps stay in order
    // here.
    private <T> Outcome<T> run(
            UUID principal,
            String key,
            String method,
            String path,
            Object request,
            Class<T> type,
            Kept<T> kept,
            Supplier<T> work) {
        if (key == null || key.isBlank()) {
            throw ApiException.rule(
                    "idempotency_key_missing",
                    "Send an Idempotency-Key header (8 to 100 characters) with this request.");
        }
        if (key.length() < 8 || key.length() > 100) {
            throw ApiException.validation(
                    List.of(new FieldProblem("Idempotency-Key", "invalid", "The key must be 8 to 100 characters.")));
        }
        String sent = mapper.writeValueAsString(request);
        String canonical = method + " " + path + "\n" + sent;
        String hash = requestHash(keys, canonical);
        jdbc.sql("SET LOCAL lock_timeout = '5s'").update();
        int inserted;
        try {
            // Whoever sends the key: a second person's request waits for the first one's answer like a retry does.
            jdbc.sql(LOCK_SQL).param(key).query(rs -> {});
            // The caller's own row first; a business may hold one key under two people from before issue #852, and each
            // of them still replays their own.
            Boolean mine = jdbc.sql("""
                            SELECT principal_id = ? AS mine FROM idempotency_keys
                             WHERE tenant_id = current_setting('app.tenant_id')::uuid AND key = ?
                             ORDER BY (principal_id = ?) DESC LIMIT 1
                            """)
                    .params(principal, key, principal)
                    .query(Boolean.class)
                    .optional()
                    .orElse(null);
            if (Boolean.FALSE.equals(mine)) {
                throw otherUser();
            }
            Recorded before = mine == null && kept != null ? recorded(key).orElse(null) : null;
            if (before != null) {
                // The stored answer was purged: the record itself answers, and nothing is written (ADR-249).
                // Compared is what was sent, never the record, which may have been changed or voided since.
                if (!before.principal().equals(principal)) {
                    throw otherUser();
                }
                if (!before.route().equals(method + " " + path)
                        || !SentFacts.same(mapper.readTree(before.sent()), mapper.readTree(sent))) {
                    throw keyReused();
                }
                return new Outcome<>(kept.now().apply(before.entry()), true);
            }
            inserted = jdbc.sql("""
                            INSERT INTO idempotency_keys (tenant_id, principal_id, key, method, path, request_hash, status)
                            VALUES (current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, 'in_progress')
                            ON CONFLICT (tenant_id, principal_id, key) DO NOTHING
                            """).params(principal, key, method, path, hash).update();
        } catch (DataAccessException e) {
            if (lockTimeout(e)) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        Idempotency.IN_PROGRESS,
                        "Request in progress",
                        "A request with this Idempotency-Key is still being processed; retry shortly.");
            }
            throw e;
        }
        if (inserted == 0) {
            Stored stored = jdbc.sql("""
                            SELECT request_hash, response_body::text AS body FROM idempotency_keys
                             WHERE tenant_id = current_setting('app.tenant_id')::uuid AND principal_id = ? AND key = ?
                            """)
                    .params(principal, key)
                    .query((rs, n) -> new Stored(rs.getString(1), rs.getString(2)))
                    .single();
            if (!sameRequest(keys, stored.requestHash(), canonical)) {
                throw keyReused();
            }
            return new Outcome<>(mapper.readValue(stored.body(), type), true);
        }
        T body = work.get();
        jdbc.sql("""
                        UPDATE idempotency_keys SET status = 'completed', response_status = 201,
                               response_body = CAST(? AS jsonb)
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND principal_id = ? AND key = ?
                        """).params(mapper.writeValueAsString(body), principal, key).update();
        if (kept != null) {
            keep(
                    principal,
                    key,
                    method,
                    path,
                    SentFacts.of(mapper.readTree(sent)),
                    kept.of().apply(body));
        }
        return new Outcome<>(body, false);
    }

    private static boolean lockTimeout(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof java.sql.SQLException sql && "55P03".equals(sql.getSQLState())) {
                return true;
            }
        }
        return false;
    }

    /** The stored form of a request: its keyed hash under the current data key, 64 hex digits. */
    static String requestHash(DataKeys keys, String canonical) {
        return keys.blindIndex(PURPOSE, canonical);
    }

    /**
     * Whether a stored hash is of this request: under the current data key or a retired one still configured, or, for a row
     * stored before issue #1310 and not yet expired, the plain SHA-256 it was kept as then.
     */
    static boolean sameRequest(DataKeys keys, String stored, String canonical) {
        String held = stored == null ? "" : stored.strip();
        return keys.blindIndexes(PURPOSE, canonical).contains(held) || held.equals(sha256(canonical));
    }

    /** The plain SHA-256 that rows stored before issue #1310 hold; only compared, never written. */
    static String sha256(String s) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
