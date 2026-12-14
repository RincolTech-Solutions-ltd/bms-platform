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
    public UUID create(Prepared login, String fullName) {
        if (!tenant.profile().demo()) {
            throw new IllegalStateException("the demo login is made only in the demo business");
        }
        String email = login.email();
        UUID id = UUID.randomUUID();
        Timestamp now = Timestamp.from(clock.now());
        jdbc.sql("""
                        INSERT INTO users (id, tenant_id, kind, full_name, email, status)
                        VALUES (?, current_setting('app.tenant_id')::uuid, 'staff', ?, ?, 'active')
                        """).params(id, fullName, email).update();
        jdbc.sql("""
                        INSERT INTO user_credentials (user_id, tenant_id, password_hash, password_changed_at, updated_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?)
                        """).params(id, login.passwordHash(), now, now).update();
        jdbc.sql("""
                        INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, branch_id, granted_by)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, NULL, ?)
                        """).params(UUID.randomUUID(), id, ROLE, id).update();
        return id;
    }
}
