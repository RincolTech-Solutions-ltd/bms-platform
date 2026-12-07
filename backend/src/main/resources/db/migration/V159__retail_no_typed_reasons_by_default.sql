-- V159: no typed reasons by default for every retail business (issue #1042, ADR-148 as amended), directly after V158 (#1022).
--
-- The HATS owner asked that the app be uniform for every client, HATS being the baseline: a change (a price, a sale, a void,
-- an earlier date) asks for no typed reason unless the Owner turns require_change_reasons on. The application reads an absent
-- key as off; this backfill writes the explicit false for every retail business, not closed, that holds no value yet, so the
-- stored settings say what the business gets. A business that already holds a value (true or false) is left exactly as it is:
-- its Owner chose it. A business with no settings row gets one holding only this key, as the service's own first write would.
--
-- Expand only, safe on a populated database: inserts and updates of tenant_settings rows only, no table, column, constraint,
-- grant or policy changes. A row it changes gets version + 1, so a settings screen open across the deploy is told to read
-- again (If-Match) instead of writing over it. A re-run changes nothing (every retail business then holds the key). Like
-- earlier backfills (V109) it writes no core.settings.updated audit row: it runs as the migration with nobody bound.
--
-- Locks, said plainly. With BYPASSRLS (bms_owner as provisioned) nothing is altered and the statements take only ROW EXCLUSIVE
-- on tenant_settings. An owner without it toggles FORCE ROW LEVEL SECURITY on tenant_settings, tenant_modules and tenants,
-- which takes ACCESS EXCLUSIVE on all three until the commit. lock_timeout is five seconds as in V96, V108 and V109.

SET LOCAL lock_timeout = '5s';

SET LOCAL row_security = off;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE tenant_settings NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE tenant_modules NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;

UPDATE tenant_settings s
   SET settings = s.settings || '{"require_change_reasons": false}'::jsonb,
       version = s.version + 1,
       updated_at = now()
  FROM tenant_modules m
  JOIN tenants t ON t.id = m.tenant_id
 WHERE m.tenant_id = s.tenant_id
   AND m.module_key = 'retail'
   AND t.status <> 'closed'
   AND NOT (s.settings ? 'require_change_reasons');

INSERT INTO tenant_settings (id, tenant_id, settings)
SELECT gen_random_uuid(), m.tenant_id, '{"require_change_reasons": false}'::jsonb
  FROM tenant_modules m
  JOIN tenants t ON t.id = m.tenant_id
 WHERE m.module_key = 'retail'
   AND t.status <> 'closed'
   AND NOT EXISTS (SELECT 1 FROM tenant_settings s WHERE s.tenant_id = m.tenant_id)
ON CONFLICT (tenant_id) DO NOTHING;

DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE tenant_settings FORCE ROW LEVEL SECURITY;
        ALTER TABLE tenant_modules FORCE ROW LEVEL SECURITY;
        ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
SET LOCAL row_security = on;
