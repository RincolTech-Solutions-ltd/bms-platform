package com.rincoltech.bms.core.identity.internal;

import com.rincoltech.bms.core.identity.DemoLogins;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import java.sql.Timestamp;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** {@link DemoLogins}: the demo login, written as an accepted invitation would leave it, with the demo role. */
@Service
class DemoLoginService implements DemoLogins {

    private final JdbcClient jdbc;
    private final CurrentTenant tenant;
    private final Passwords passwords;
    private final BusinessClock clock;

    DemoLoginService(JdbcClient jdbc, CurrentTenant tenant, Passwords passwords, BusinessClock clock) {
        this.jdbc = jdbc;
        this.tenant = tenant;
        this.passwords = passwords;
        this.clock = clock;
    }

    @Override
    @Transactional(propagation = Propagation.NEVER)
    public Prepared prepare(String email, String password) {
        try {
            passwords.checkStrength(password, email);
        } catch (ApiException e) {
            throw new IllegalArgumentException("BMS_DEMO_LOGIN_PASSWORD is too weak: " + e.getMessage(), e);
        }
        return new Prepared(email, passwords.hash(password));
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public UUID ensure(Prepared login, String fullName) {
        if (!tenant.profile().demo()) {
            throw new IllegalStateException("the demo login is made only in the demo business");
        }
        Timestamp now = Timestamp.from(clock.now());
        UUID id = jdbc.sql("SELECT id FROM users WHERE kind = 'staff' AND lower(email) = lower(?)")
                .param(login.email())
                .query(UUID.class)
                .optional()
                .orElse(null);
        if (id == null) {
            id = UUID.randomUUID();
            jdbc.sql("""
                            INSERT INTO users (id, tenant_id, kind, full_name, email, status)
                            VALUES (?, current_setting('app.tenant_id')::uuid, 'staff', ?, ?, 'active')
                            """).params(id, fullName, login.email()).update();
        } else {
            // Everything a visitor can change on the shared login goes back to its seeded state (#1106 decision 3): its
            // tour
            // progress and other preferences, and both lock counters.
            jdbc.sql("""
                            UPDATE users SET full_name = ?, status = 'active', failed_login_count = 0, locked_until = NULL,
                                   mfa_enabled = false, preferences = '{}'::jsonb, step_up_failed_count = 0,
                                   step_up_locked_until = NULL, contact_changed_at = NULL, second_factor_changed_at = NULL,
                                   last_login_at = NULL, updated_at = ?
                             WHERE id = ?
                            """).params(fullName, now, id).update();
        }
        jdbc.sql(
                        "UPDATE users SET status = 'deactivated', updated_at = ? WHERE id <> ? AND kind = 'staff' AND status <> 'deactivated'")
                .params(now, id)
                .update();
        // The wipe cleared the credentials and the role assignments: both are written again here.
        jdbc.sql("""
                        INSERT INTO user_credentials (user_id, tenant_id, password_hash, password_changed_at, updated_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?)
                        ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash,
                               password_changed_at = EXCLUDED.password_changed_at, updated_at = EXCLUDED.updated_at,
                               totp_secret_enc = NULL, totp_pending_secret_enc = NULL, totp_last_step = NULL
                        """).params(id, login.passwordHash(), now, now).update();
        jdbc.sql("""
                        INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, branch_id, granted_by)
                        SELECT ?, current_setting('app.tenant_id')::uuid, ?, ?, NULL, ?
                         WHERE NOT EXISTS (SELECT 1 FROM user_role_assignments
                                            WHERE user_id = ? AND role_key = ? AND revoked_at IS NULL)
                        """).params(UUID.randomUUID(), id, ROLE, id, id, ROLE).update();
        return id;
    }
}
