-- Create the demo business that clients share with prospects (issue #1106, ADR-163, docs/runbooks/demo-tenant.md). Runs as
-- bms_owner on the staging host. Idempotent: run again, it changes nothing.
--
--   psql -v slug=demo -f create-demo-tenant.sql
--
-- Creates, in one transaction: the tenant "Demo Shop" with retail on (through platform_create_tenant, the platform API's
-- own path, so its subscription, settings, head office and chart of accounts are a new business's), flagged
-- tenants.is_demo, and an audit row. Then run reset-demo to fill it (the runbook). It never turns an existing business into
-- the demo: a slug that is taken by a business not flagged is_demo stops the script and nothing changes.
\set ON_ERROR_STOP on

SELECT EXISTS (SELECT 1 FROM tenants WHERE slug = :'slug') AS tenant_exists \gset
\if :tenant_exists
  SELECT is_demo FROM tenants WHERE slug = :'slug' \gset
  \if :is_demo
    \echo demo tenant :slug already exists, nothing changed
    \quit
  \else
    \echo tenant :slug exists and is NOT the demo business: refused, nothing changed. Pick another slug.
    DO $$ BEGIN RAISE EXCEPTION 'the slug belongs to a business that is not the demo business'; END $$;
  \endif
\endif

BEGIN;

SELECT gen_random_uuid() AS tenant_id, gen_random_uuid() AS branch_id \gset
SELECT platform_create_tenant(:'tenant_id', :'slug', 'Demo Shop', 'starter', 'UGX', 'Africa/Kampala',
                              ARRAY['retail'], :'branch_id', 'DS', 'Demo Shop', NULL);
UPDATE tenants SET is_demo = true WHERE id = :'tenant_id';

INSERT INTO audit_log (id, tenant_id, actor_kind, action, entity_type, entity_id, data)
VALUES (gen_random_uuid(), :'tenant_id', 'platform', 'core.tenant.created', 'core.tenant', :'tenant_id',
        jsonb_build_object('after', jsonb_build_object('slug', :'slug', 'plan', 'starter', 'demo', true)));

COMMIT;

\echo created demo tenant :slug tenant_id=:tenant_id; now run reset-demo --tenant :slug
