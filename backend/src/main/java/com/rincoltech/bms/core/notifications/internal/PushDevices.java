package com.rincoltech.bms.core.notifications.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.notifications.NotificationDevices;
import com.rincoltech.bms.core.notifications.internal.PushApi.Config;
import com.rincoltech.bms.core.notifications.internal.PushApi.Device;
import com.rincoltech.bms.core.notifications.internal.PushApi.DeviceList;
import com.rincoltech.bms.core.notifications.internal.PushApi.SubscribeRequest;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.sql.Timestamp;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The caller's own push devices (ADR-050): register one, list them, remove one. Every operation is for the signed-in person
 * and nobody else's: the user is the principal, never a parameter, and row-level security keeps a tenant's devices from
 * every other tenant. An endpoint is the device, so it is unique in the tenant: subscribing from a device another person
 * used moves it to the caller. A person keeps at most {@value #MAX_DEVICES} devices; the least recently used goes first.
 *
 * <p>Where notifications ended is remembered in {@code push_device_endings} (decision 12c, issue #1792), since the browser there still
 * holds its subscription and the app registers it again, quietly, as it opens. After a sign-out on the device that is what is wanted.
 * A device that was removed, or whose person was signed out everywhere, stays off until {@code tapped} says that a person turned it on.
 */
@Service
class PushDevices implements NotificationDevices {

    static final int MAX_DEVICES = 10;

    /**
     * True of a row {@code s} of {@code push_subscriptions} whose device must stay off. A release before issue #1792, running beside
     * this one, can add such a row; it is never sent to and never listed.
     */
    static final String STAYS_OFF = "EXISTS (SELECT 1 FROM push_device_endings e WHERE e.tenant_id = s.tenant_id"
            + " AND e.endpoint_hash = s.endpoint_hash AND e.stays_off)";

    private final JdbcClient jdbc;
    private final VapidKeys keys;
    private final PushEndpoints endpoints;
    private final BusinessClock clock;
    private final AuditLog audit;

    PushDevices(JdbcClient jdbc, VapidKeys keys, PushEndpoints endpoints, BusinessClock clock, AuditLog audit) {
        this.jdbc = jdbc;
        this.keys = keys;
        this.endpoints = endpoints;
        this.clock = clock;
        this.audit = audit;
    }

    Config config() {
        return new Config(keys.available(), keys.available() ? keys.publicKeyText() : null);
    }

    /**
     * Registers the device for the caller. {@code tapped}: a person turned notifications on there just now. Without it this is the
     * app opening, and 409 {@code push_device_off} answers a device that must stay off. An app from before issue #1792 never says
     * that it was tapped, so there such a device stays off until the app has updated itself.
     */
    @Transactional
    Device subscribe(SubscribeRequest request, boolean tapped, String userAgent) {
        if (!keys.available()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "push_not_available",
                    "Notifications are not switched on",
                    "This server does not send notifications yet.");
        }
        validate(request);
        UUID user = lockCaller();
        UUID id = UUID.randomUUID();
        String ua = userAgent == null ? null : cut(userAgent, 300);
        String hash = hash(request.endpoint());
        UUID before = ownerOf(hash);
        Device device = jdbc.sql("""
                        INSERT INTO push_subscriptions (id, tenant_id, user_id, endpoint, endpoint_hash, p256dh, auth,
                                                        user_agent, created_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT (tenant_id, endpoint_hash) DO UPDATE
                            SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
                                user_agent = excluded.user_agent,
                                created_at = CASE WHEN push_subscriptions.user_id <> excluded.user_id
                                                  THEN excluded.created_at ELSE push_subscriptions.created_at END,
                                last_used_at = CASE WHEN push_subscriptions.user_id <> excluded.user_id
                                                    THEN NULL ELSE push_subscriptions.last_used_at END
                        RETURNING id, user_agent, created_at, last_used_at
                        """)
                .params(
                        id,
                        user,
                        request.endpoint(),
                        hash,
                        request.keys().p256dh(),
                        request.keys().auth(),
                        ua,
                        Timestamp.from(clock.now()))
                .query((rs, n) -> device(rs))
                .single();
        // Asked only now: the insert waited for a removal of the same device that was under way, whoever's it was.
        jdbc.sql("DELETE FROM push_device_endings WHERE endpoint_hash = ? AND (NOT stays_off OR ?)")
                .params(hash, tapped)
                .update();
        if (!tapped && staysOff(hash)) {
            // The transaction ends with nothing kept of the insert.
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "push_device_off",
                    "Notifications are off on this device",
                    "Notifications were stopped on this device. Open Notifications on it to turn them on.");
        }
        // The oldest devices beyond the limit go, so a person who reinstalls often does not collect dead rows.
        jdbc.sql("""
                        DELETE FROM push_subscriptions
                         WHERE id IN (SELECT id FROM push_subscriptions WHERE user_id = ?
                                       ORDER BY greatest(created_at, coalesce(last_used_at, created_at)) DESC OFFSET ?)
                        """).params(user, MAX_DEVICES).update();
        // Audited when the device is new or changes owner, not on every quiet refresh at page load.
        if (before == null || !before.equals(user)) {
            audit.record(AuditLog.Entry.created(
                    "core.push.subscribed",
                    "core.push_subscription",
                    device.id(),
                    null,
                    Map.of("device", device.label())));
        }
        return device;
    }

    @Transactional(readOnly = true)
    DeviceList mine() {
        UUID user = CurrentPrincipal.require().userId();
        List<Device> items = jdbc.sql(
                        "SELECT s.id, s.user_agent, s.created_at, s.last_used_at FROM push_subscriptions s"
                                + " WHERE s.user_id = ? AND NOT " + STAYS_OFF + " ORDER BY s.created_at DESC")
                .param(user)
                .query((rs, n) -> device(rs))
                .list();
        return new DeviceList(items);
    }

    /**
     * Ends notifications on the device with this endpoint; nothing to remove is not a failure (the aim is already met). The endpoint
     * is known to its own browser only, so whoever names it is on that device, and the row goes also when it is still the person's who
     * used the device before (issue #1792). The sign-out of the device calls this, so the next sign-in there may register it again.
     */
    @Transactional
    void unsubscribe(String endpoint) {
        lockCaller();
        String hash = hash(endpoint);
        // The person before the device, as everything that ends their sessions does, or the two could wait for each
        // other. Read again
        // when the device was not theirs any more once their row was free.
        for (UUID owner = ownerOf(hash); owner != null; owner = ownerOf(hash)) {
            lock(owner);
            if (end("endpoint_hash = ? AND user_id = ?", List.of(hash, owner), false)
                    .isPresent()) {
                audit.record(AuditLog.Entry.created(
                        "core.push.unsubscribed", "core.push_subscription", owner, null, Map.of("devices", 1)));
                return;
            }
        }
    }

    /** Removes one of the caller's devices, perhaps from another one: it stays off until a person turns it on there. */
    @Transactional
    void remove(UUID deviceId) {
        UUID user = lockCaller();
        if (end("id = ? AND user_id = ?", List.of(deviceId, user), true).isEmpty()) {
            throw ApiException.notFound();
        }
        audit.record(AuditLog.Entry.created(
                "core.push.unsubscribed", "core.push_subscription", deviceId, null, Map.of("devices", 1)));
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void stopAll(UUID userId, String cause) {
        int devices = endRows("user_id = ?", List.of(userId), true).size();
        // A device they signed out of earlier too, or signing in there again would turn it on.
        jdbc.sql("UPDATE push_device_endings SET stays_off = true WHERE user_id = ? AND NOT stays_off")
                .param(userId)
                .update();
        if (devices > 0) {
            audit.record(AuditLog.Entry.created(
                    "core.push.unsubscribed",
                    "core.push_subscription",
                    userId,
                    null,
                    Map.of("devices", devices, "cause", cause)));
        }
    }

    /**
     * The caller, whose row is held for the rest of the transaction. Everything that ends all of a person's sessions takes that row FOR
     * UPDATE first, so a request that was on its way then waits here, finds its session ended and leaves no device behind.
     */
    private UUID lockCaller() {
        Principal caller = CurrentPrincipal.require();
        lock(caller.userId());
        boolean ended = caller.sessionId() != null
                && jdbc.sql("SELECT count(*) FROM auth_sessions WHERE id = ? AND revoked_at IS NOT NULL")
                                .param(caller.sessionId())
                                .query(Integer.class)
                                .single()
                        > 0;
        if (ended) {
            throw new ApiException(
                    HttpStatus.UNAUTHORIZED,
                    "session_revoked",
                    "Session revoked",
                    "The session has ended; sign in again.");
        }
        return caller.userId();
    }

    private void lock(UUID person) {
        jdbc.sql("SELECT id FROM users WHERE id = ? FOR KEY SHARE")
                .param(person)
                .query(UUID.class)
                .optional();
    }

    /** Whose device this is now, or null when it is nobody's. */
    private UUID ownerOf(String hash) {
        return jdbc.sql("SELECT user_id FROM push_subscriptions WHERE endpoint_hash = ?")
                .param(hash)
                .query(UUID.class)
                .optional()
                .orElse(null);
    }

    private boolean staysOff(String hash) {
        return jdbc.sql("SELECT count(*) FROM push_device_endings WHERE endpoint_hash = ? AND stays_off")
                        .param(hash)
                        .query(Integer.class)
                        .single()
                > 0;
    }

    /** {@link #endRows} for one device: whose it was, or empty when there was none. */
    private Optional<UUID> end(String which, List<Object> params, boolean staysOff) {
        return endRows(which, params, staysOff).stream().findFirst();
    }

    /** Deletes the devices and remembers each ending; one that must stay off already goes on doing so. Returns their people. */
    private List<UUID> endRows(String which, List<Object> params, boolean staysOff) {
        return jdbc.sql("WITH gone AS (DELETE FROM push_subscriptions WHERE " + which
                        + " RETURNING tenant_id, endpoint_hash, user_id)"
                        + " INSERT INTO push_device_endings AS e (tenant_id, endpoint_hash, user_id, stays_off, ended_at)"
                        + " SELECT tenant_id, endpoint_hash, user_id, CAST(? AS boolean),"
                        + " CAST(? AS timestamptz) FROM gone"
                        + " ON CONFLICT (tenant_id, endpoint_hash) DO UPDATE SET user_id = excluded.user_id,"
                        + " stays_off = e.stays_off OR excluded.stays_off, ended_at = excluded.ended_at"
                        + " RETURNING e.user_id")
                .params(params)
                .param(staysOff)
                .param(Timestamp.from(clock.now()))
                .query(UUID.class)
                .list();
    }

    private void validate(SubscribeRequest request) {
        if (!endpoints.allowed(request.endpoint())) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "endpoint", "invalid", "This is not the address of a push service this server can use.")));
        }
        try {
            // The browser sends unpadded base64url; padding would pass the decoder but fail the table's check (a 500).
            if (request.keys().auth().indexOf('=') >= 0
                    || request.keys().p256dh().indexOf('=') >= 0) {
                throw new IllegalArgumentException();
            }
            if (WebPushCrypto.decode(request.keys().auth()).length != 16) {
                throw new IllegalArgumentException();
            }
            WebPushCrypto.publicKey(WebPushCrypto.decode(request.keys().p256dh()));
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "keys", "invalid", "The subscription keys are not valid. Turn notifications off and on again.")));
        }
    }

    private static Device device(java.sql.ResultSet rs) throws java.sql.SQLException {
        Timestamp used = rs.getTimestamp("last_used_at");
        return new Device(
                rs.getObject("id", UUID.class),
                label(rs.getString("user_agent")),
                rs.getTimestamp("created_at").toInstant(),
                used == null ? null : used.toInstant());
    }

    /** "Chrome on Android": enough for a person to tell their devices apart, from the browser's own description. */
    static String label(String userAgent) {
        if (userAgent == null || userAgent.isBlank()) {
            return "Unknown device";
        }
        String ua = userAgent;
        String os = ua.contains("Android")
                ? "Android"
                : ua.contains("iPhone") || ua.contains("iPad")
                        ? "iPhone or iPad"
                        : ua.contains("Windows")
                                ? "Windows"
                                : ua.contains("Mac OS X") ? "Mac" : ua.contains("Linux") ? "Linux" : "a device";
        String browser = ua.contains("Edg/")
                ? "Edge"
                : ua.contains("Firefox/")
                        ? "Firefox"
                        : ua.contains("Chrome/") ? "Chrome" : ua.contains("Safari/") ? "Safari" : "Browser";
        return browser + " on " + os;
    }

    static String hash(String endpoint) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(endpoint.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("no SHA-256", e);
        }
    }

    private static String cut(String text, int max) {
        return text.length() <= max ? text : text.substring(0, max);
    }
}
