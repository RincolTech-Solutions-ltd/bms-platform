-- V168: the demo business that clients share with prospects, reset every night (issue #1106, ADR-163). The next free number
-- after V167 on main; no open pull request claims a migration.
--
-- 1. tenants.is_demo marks the one fabricated business whose data the nightly reset may wipe. Only bms_owner sets it, from
--    deploy/sql/create-demo-tenant.sql on the host: the application role holds SELECT on tenants and nothing more, so no
--    request of any business can make itself (or another) a demo business.
-- 2. The role demo_shop: what a shop owner does day to day (sell, buy stock, the stock and money pages), without staff
--    management, settings, branches, payment set-up, notification wording, imports, data export or billing. PermissionMatrixIT
--    compares it with the DS column of the matrix in chapter 8 section 8.3.2.
-- 3. bms_erasing (V102) also lets a demo reset through: the guards of every business table already call it for a removal or
--    a purge, so the reset passes them the same narrow way, for the demo business only, inside its own definer function.
-- 4. app_demo_reset_wipe(): in a transaction bound to the demo business, deletes every row the business has except its
--    platform records, the platform's AI ledgers and the demo login's users row, then puts back the rows a new retail business
--    starts with (its settings row, the head office and the retail chart of accounts). The seed (retail.demo) then writes Demo
--    Shop through the application's own code.
-- 5. demo_outbox_quiet: a row queued for the demo business is dropped by the database too, whatever path writes
--    it, so the demo sends nothing even if a later sender skips JdbcOutbox.
--
-- Expand only, safe on a populated database: one new column with a constant default (no rewrite in PostgreSQL 16), one new
-- role with its grants, one replaced function with the same signature, two new functions and one new trigger that only drops
-- the demo business's outbox rows. Nothing is backfilled.
--
-- Locks, said plainly. ALTER TABLE ADD COLUMN with a constant default takes ACCESS EXCLUSIVE on tenants for a moment, with
-- no rewrite. The inserts lock only roles and role_permissions rows. CREATE OR REPLACE FUNCTION takes no table lock. CREATE
-- TRIGGER takes SHARE ROW EXCLUSIVE on notification_outbox for a moment: senders wait, reads go on.
-- lock_timeout is five seconds as in V102.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------
-- 1. The demo flag.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE tenants ADD COLUMN is_demo boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------------------------
-- 2. The demo role. The retail permissions of the tenant administrator, less the two that change how the business is set
--    up (branch roles, the advisor's settings), and the core permissions that only read.
-- ---------------------------------------------------------------------------------------------

INSERT INTO roles (key, name, kind, mfa_required) VALUES ('demo_shop', 'Demo shop', 'staff', false);

INSERT INTO role_permissions (role_key, permission_key)
SELECT 'demo_shop', rp.permission_key
  FROM role_permissions rp
 WHERE rp.role_key = 'tenant_admin'
   AND ((rp.permission_key LIKE 'retail.%'
         AND rp.permission_key NOT IN ('retail.branch_role.manage', 'retail.advisor.configure'))
        OR rp.permission_key IN ('core.approvals.read', 'core.audit.read', 'core.branches.read', 'core.ledger.read',
                                 'core.reports.audit', 'core.reports.financial', 'core.settings.read',
                                 'core.users.read'));

-- ---------------------------------------------------------------------------------------------
-- 3. The guards' bypass (V102 section 5), with one more way through: a demo reset, marked for this business by
--    app_demo_reset_wipe, of a business flagged is_demo. Everything else is as V102 wrote it.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bms_erasing(p_row jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
    IF current_user <> 'bms_owner' OR p_row IS NULL THEN
        RETURN false;
    END IF;
    IF coalesce(current_setting('bms.erasing_tenant', true), '') = '' OR p_row ->> 'tenant_id' IS NULL
       OR p_row ->> 'tenant_id' <> current_setting('bms.erasing_tenant', true) THEN
        RETURN false;
    END IF;
    IF coalesce(current_setting('bms.demo_resetting', true), '') = p_row ->> 'tenant_id' THEN
        RETURN EXISTS (SELECT 1 FROM tenants t WHERE t.id = (p_row ->> 'tenant_id')::uuid AND t.is_demo);
    END IF;
    RETURN EXISTS (SELECT 1 FROM tenant_closures k
                    WHERE k.tenant_id = (p_row ->> 'tenant_id')::uuid AND k.status IN ('removing', 'purging'));
END
$$;
REVOKE ALL ON FUNCTION bms_erasing(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bms_erasing(jsonb) TO bms_app;

-- ---------------------------------------------------------------------------------------------
-- 4. The wipe. Bound to the business by the caller's transaction (TenantJobs), never by an argument, and refused for any
--    business not flagged is_demo, so it can never reach a client's data. bms_owner bypasses row-level security, so every
--    statement names the business. Tables are read from the catalogue and deleted in passes, as the purge of V102 does, so a
--    table added later is wiped without a change here. Kept: the tenants row and the platform's own records of the business
--    (its modules, its subscription and the plan changes, referrals, the sign-up, the operator's SMS control, the platform
--    audit), the AI ledgers and the users rows (the demo login's, made again in place by the seed; no visitor can add one).
--    The business's own billing contact (billing_contacts) is the business's and is wiped. A kept table that references users
--    (the plan's module requests and scheduled changes, tenant_closures) is written only by the Owner or the operator, whom the
--    demo never has, and the users rows are kept, so the wipe is never stuck on them.
--    Returns the rows deleted.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app_demo_reset_wipe() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_tenant  uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
    v_table   text;
    v_total   integer := 0;
    v_n       integer;
    v_pass    integer := 0;
    v_blocked integer;
    v_moved   integer;
BEGIN
    IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = v_tenant AND t.is_demo) THEN
        RAISE EXCEPTION 'only the demo business is reset' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM set_config('bms.erasing_tenant', v_tenant::text, true);
    PERFORM set_config('bms.demo_resetting', v_tenant::text, true);
    LOOP
        v_pass := v_pass + 1;
        v_blocked := 0;
        v_moved := 0;
        FOR v_table IN
            SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
             WHERE n.nspname = 'public' AND c.relkind = 'r'
               AND c.relname NOT IN ('tenants', 'tenant_modules', 'tenant_closures', 'platform_audit_log',
                                     'onboarding_applications', 'referral_codes', 'tenant_referrals',
                                     'referral_commission_lines', 'referral_payment_outcomes', 'platform_sms_controls',
                                     -- The platform's AI ledgers: the shared daily and monthly caps add them up across
                                     -- every business, and the demo's daily Ask BMS cap counts its tickets (review of
                                     -- #1109). They name the demo login, so its users row is kept too and the seed
                                     -- makes it again in place.
                                     'ai_calls', 'help_ask_spend', 'help_ask_tickets', 'users')
               AND c.relname NOT LIKE 'subscription%'
             ORDER BY c.relname
        LOOP
            BEGIN
                EXECUTE format('DELETE FROM %I WHERE tenant_id = $1', v_table) USING v_tenant;
                GET DIAGNOSTICS v_n = ROW_COUNT;
                v_moved := v_moved + v_n;
            EXCEPTION WHEN foreign_key_violation THEN
                v_blocked := v_blocked + 1;
            END;
        END LOOP;
        v_total := v_total + v_moved;
        EXIT WHEN v_blocked = 0;
        IF v_moved = 0 OR v_pass > 50 THEN
            RAISE EXCEPTION 'the demo reset is stuck on % table(s) still referenced', v_blocked;
        END IF;
    END LOOP;
    PERFORM set_config('bms.demo_resetting', '', true);
    PERFORM set_config('bms.erasing_tenant', '', true);

    -- What platform_create_tenant and platform_set_tenant_modules give a new retail business.
    INSERT INTO tenant_settings (id, tenant_id) VALUES (gen_random_uuid(), v_tenant);
    INSERT INTO branches (id, tenant_id, code, name, is_head_office)
    VALUES (gen_random_uuid(), v_tenant, 'DS', 'Demo Shop', true);
    PERFORM bms_seed_retail_chart(v_tenant);
    INSERT INTO audit_log (id, tenant_id, actor_kind, action, entity_type, entity_id, data)
    VALUES (gen_random_uuid(), v_tenant, 'system', 'core.demo.reset', 'core.tenant', v_tenant,
            jsonb_build_object('after', jsonb_build_object('rows_deleted', v_total)));
    RETURN v_total;
END
$$;
REVOKE ALL ON FUNCTION app_demo_reset_wipe() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_demo_reset_wipe() TO bms_app;

-- ---------------------------------------------------------------------------------------------
-- 5. The demo business sends nothing (ADR-163 decision 5), in the database as in JdbcOutbox: a row of the demo business is not
--    written to the outbox, whoever inserts it. SECURITY DEFINER reads the tenants row whatever business the session is bound to.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION demo_outbox_quiet() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF NEW.tenant_id IS NOT NULL AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = NEW.tenant_id AND t.is_demo) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION demo_outbox_quiet() FROM PUBLIC;
-- Named outside notification_outbox_*: that prefix is the app's own definer API, which bms_app must be able to call (OnboardingIT).
-- A trigger function needs no EXECUTE grant to fire, so bms_app gets none.

CREATE TRIGGER demo_outbox_quiet BEFORE INSERT ON notification_outbox
    FOR EACH ROW EXECUTE FUNCTION demo_outbox_quiet();
