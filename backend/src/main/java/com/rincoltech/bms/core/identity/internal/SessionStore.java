package com.rincoltech.bms.core.identity.internal;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;

/**
 * Server-side sessions (FR-IAM-07, FR-IAM-08; chapter 6 tables {@code auth_sessions} and
 * {@code platform_sessions}). One row per refresh token; a rotation marks the row rotated and
 * inserts the next one in the same family. Only hashes of refresh tokens are stored.
 *
 * <p>{@code first_used_at} is set by the first request made with the row's access token ({@link #markUsed}), and
 * {@code replaced_by} names the row a rotation gave out in its place. Together they tell a rotation whose reply was lost from
 * a stolen token (issue #1489, ADR-014): a successor nobody has used can be given out again.
 */
final class SessionStore {

    /** The {@code revoked_reason} of a successor given out in a reply that was lost, and replaced by another (issue #1489). */
    static final String REPLY_LOST = "reply_lost";

    record Row(
            UUID id,
            UUID userId,
            UUID familyId,
            Instant expiresAt,
            Instant idleExpiresAt,
            Instant rotatedAt,
            UUID replacedBy,
            int lostReplies,
            Instant revokedAt,
            String revokedReason) {}

    private final JdbcClient jdbc;
    private final String table;
    private final String userColumn;
    private final boolean tenantOwned;

    private SessionStore(JdbcClient jdbc, String table, String userColumn, boolean tenantOwned) {
        this.jdbc = jdbc;
        this.table = table;
        this.userColumn = userColumn;
        this.tenantOwned = tenantOwned;
    }

    static SessionStore staff(JdbcClient jdbc) {
        return new SessionStore(jdbc, "auth_sessions", "user_id", true);
    }

    static SessionStore platform(JdbcClient jdbc) {
        return new SessionStore(jdbc, "platform_sessions", "platform_user_id", false);
    }

    void insert(
            UUID id,
            UUID userId,
            UUID familyId,
            String refreshTokenHash,
            Instant expiresAt,
            Instant idleExpiresAt,
            String ip,
            String userAgent) {
        String tenantColumn = tenantOwned ? "tenant_id, " : "";
        String tenantValue = tenantOwned ? "current_setting('app.tenant_id')::uuid, " : "";
        jdbc.sql("INSERT INTO " + table + " (id, " + tenantColumn + userColumn
                        + ", family_id, refresh_token_hash, expires_at, idle_expires_at, ip, user_agent)"
                        + " VALUES (?, " + tenantValue + "?, ?, ?, ?, ?, CAST(? AS inet), ?)")
                .params(
                        id,
                        userId,
                        familyId,
                        refreshTokenHash,
                        Timestamp.from(expiresAt),
                        Timestamp.from(idleExpiresAt),
                        ip,
                        kept(userAgent))
                .update();
    }

    Optional<Row> byRefreshHash(String refreshTokenHash) {
        return jdbc.sql(select() + " WHERE refresh_token_hash = ?")
                .param(refreshTokenHash)
                .query(this::map)
                .optional();
    }

    Optional<Row> byRefreshHashForUpdate(String refreshTokenHash) {
        return jdbc.sql(select() + " WHERE refresh_token_hash = ? FOR UPDATE")
                .param(refreshTokenHash)
                .query(this::map)
                .optional();
    }

    Optional<Row> byId(UUID id) {
        return jdbc.sql(select() + " WHERE id = ?").param(id).query(this::map).optional();
    }

    /** The row was exchanged for {@code successor}. */
    void markRotated(UUID id, UUID successor, Instant at) {
        jdbc.sql("UPDATE " + table + " SET rotated_at = ?, replaced_by = ? WHERE id = ?")
                .params(Timestamp.from(at), successor, id)
                .update();
    }

    /** The row's successor was lost with its reply and {@code successor} stands in its place, counted; {@code rotated_at} stays. */
    void replaceSuccessor(UUID id, UUID successor) {
        jdbc.sql("UPDATE " + table + " SET replaced_by = ?, lost_replies = lost_replies + 1 WHERE id = ?")
                .params(successor, id)
                .update();
    }

    /**
     * Records the first use of a session's access token. False when the session has been revoked. Requests sent together may
     * all come here: the first writes, the others wait for it, find the value set and write nothing. One conditional statement
     * against {@link #retireUnused}: whichever commits first, the other finds the row changed, so a successor is never both used
     * and replaced.
     */
    boolean markUsed(UUID id, Instant at) {
        int written = jdbc.sql("UPDATE " + table
                        + " SET first_used_at = ? WHERE id = ? AND first_used_at IS NULL AND revoked_at IS NULL")
                .params(Timestamp.from(at), id)
                .update();
        return written > 0 || byId(id).filter(row -> row.revokedAt() == null).isPresent();
    }

    /** The user agent as a row keeps it. */
    private static String kept(String userAgent) {
        return userAgent == null ? null : userAgent.substring(0, Math.min(userAgent.length(), 300));
    }

    /**
     * A successor nobody used, revoked: its idle expiry, and whether the request that got it came from another address or
     * another browser than the one asking now. Only the yes or no leaves the database, never the address or the browser.
     */
    record Retired(Instant idleExpiresAt, boolean addressChanged, boolean browserChanged) {}

    /**
     * Revokes a successor nobody has used, neither its refresh token nor its access token, and returns its idle expiry for the
     * one that takes its place. Empty, with nothing changed, when it was used or revoked.
     */
    Optional<Retired> retireUnused(UUID id, Instant at, String ip, String userAgent) {
        return jdbc.sql("UPDATE " + table + " SET revoked_at = ?, revoked_reason = ? WHERE id = ?"
                        + " AND first_used_at IS NULL AND rotated_at IS NULL AND revoked_at IS NULL"
                        + " RETURNING idle_expires_at, ip IS DISTINCT FROM CAST(? AS inet) AS address_changed,"
                        + " user_agent IS DISTINCT FROM CAST(? AS text) AS browser_changed")
                .params(Timestamp.from(at), REPLY_LOST, id, ip, kept(userAgent))
                .query((rs, n) -> new Retired(
                        instant(rs.getTimestamp("idle_expires_at")),
                        rs.getBoolean("address_changed"),
                        rs.getBoolean("browser_changed")))
                .optional();
    }

    int revokeFamily(UUID familyId, String reason, Instant at) {
        return jdbc.sql("UPDATE " + table
                        + " SET revoked_at = ?, revoked_reason = ? WHERE family_id = ? AND revoked_at IS NULL")
                .params(Timestamp.from(at), reason, familyId)
                .update();
    }

    int revokeAllOf(UUID userId, String reason, Instant at) {
        return jdbc.sql("UPDATE " + table + " SET revoked_at = ?, revoked_reason = ? WHERE " + userColumn
                        + " = ? AND revoked_at IS NULL")
                .params(Timestamp.from(at), reason, userId)
                .update();
    }

    private String select() {
        return "SELECT id, " + userColumn + " AS user_id, family_id, expires_at, idle_expires_at, rotated_at,"
                + " replaced_by, lost_replies, revoked_at, revoked_reason FROM " + table;
    }

    private Row map(ResultSet rs, int n) throws SQLException {
        return new Row(
                rs.getObject("id", UUID.class),
                rs.getObject("user_id", UUID.class),
                rs.getObject("family_id", UUID.class),
                instant(rs.getTimestamp("expires_at")),
                instant(rs.getTimestamp("idle_expires_at")),
                instant(rs.getTimestamp("rotated_at")),
                rs.getObject("replaced_by", UUID.class),
                rs.getInt("lost_replies"),
                instant(rs.getTimestamp("revoked_at")),
                rs.getString("revoked_reason"));
    }

    static Instant instant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
