-- V203: an entry of the phone is recorded once however late it is sent again (issue #1740, ADR-249).
--
-- A phone sends an entry (an expense, a banking, a delivery, a payment ...) under the entry's own id as its Idempotency-Key.
-- idempotency_keys keeps a key for 7 days (CoreJobs), so an entry whose answer was lost and that was sent again after that
-- could be recorded a second time. recorded_entries keeps, for good, which record a key became: the business, the key, the
-- person, the route and the record's id. It holds no answer and nothing of the request, so it says nothing about the money.
-- The application writes the row in the transaction of the record itself.
--
-- detail is for a list of items (POST /retail/products/import), which makes many records and has no id of its own: the rows
-- it skipped, as [{"line": 3, "code": "", "existing_code": "RIC001"}], so the phone can still show them. It is null elsewhere.
--
-- The keys still held when this runs are copied, so an entry recorded in the last 7 days is safe too. An entry whose key was
-- purged before is not known here and cannot be recovered: sent again, it is judged as a new one, as before.
--
-- Expand only, safe on a populated database: one new table, no existing row, column, constraint or grant changes. The release
-- before this one runs unchanged on this schema; an entry it records keeps its key for 7 days only.
--
-- Locks, said plainly. The copy reads idempotency_keys once (7 days of keys) under ACCESS SHARE, so sales and every other
-- save go on while it runs, and it reads no other table but tenants, for the foreign key. With BYPASSRLS (bms_owner as
-- provisioned) nothing else is taken. An owner without it toggles FORCE ROW LEVEL SECURITY on idempotency_keys, which takes
-- ACCESS EXCLUSIVE on it until the commit. lock_timeout is five seconds as in V159.

SET LOCAL lock_timeout = '5s';

CREATE TABLE recorded_entries (
    tenant_id    uuid         NOT NULL REFERENCES tenants (id),
    key          varchar(100) NOT NULL,
    principal_id uuid         NOT NULL,
    method       text         NOT NULL,
    path         text         NOT NULL,
    record_id    uuid,
    detail       jsonb,
    recorded_at  timestamptz  NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, key),
    CONSTRAINT recorded_entries_names_a_record CHECK (record_id IS NOT NULL OR detail IS NOT NULL)
);
COMMENT ON TABLE recorded_entries IS
    'Which record an Idempotency-Key of the phone''s entries became, kept for good (ADR-249); idempotency_keys keeps the answer for 7 days.';

SET LOCAL row_security = off;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE idempotency_keys NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;

-- The record's id as each route's stored answer names it: an expense one level down (or the approval it waits for, or, before
-- ADR-091, at the top), a sale payment one level down, a Quick add by its item, everything else at the top.
WITH held AS (
    SELECT tenant_id, key, principal_id, method, path, created_at,
           coalesce(response_body ->> 'id', response_body -> 'expense' ->> 'id', response_body -> 'waiting' ->> 'approval_id',
                    response_body -> 'payment' ->> 'id', response_body ->> 'product_id')::uuid AS record_id,
           CASE WHEN path = '/api/v1/retail/products/import' THEN (
                SELECT coalesce(jsonb_agg(jsonb_build_object('line', r -> 'line', 'code', r -> 'code',
                                                             'existing_code', r -> 'existing_code')), '[]'::jsonb)
                  FROM jsonb_array_elements(response_body -> 'rows') r
                 WHERE r ->> 'outcome' = 'skipped')
           END AS detail
      FROM idempotency_keys
     WHERE status = 'completed'
       AND method = 'POST'
       AND path ~ ('^/api/v1/retail/(quick-add|expenses|bankings|withdrawals|savings|savings/sales-staff|purchases|transfers|usage'
                   || '|stocktakes|advances|advances/[^/]+/repayments|sales/[^/]+/payments|customers/[^/]+/payments'
                   || '|customers/[^/]+/payments/[^/]+/reverse|products/[^/]+/prices|products/import)$')
)
INSERT INTO recorded_entries (tenant_id, key, principal_id, method, path, record_id, detail, recorded_at)
SELECT tenant_id, key, principal_id, method, path, record_id, detail, created_at
  FROM held
 WHERE record_id IS NOT NULL OR detail IS NOT NULL
 ORDER BY created_at
ON CONFLICT (tenant_id, key) DO NOTHING;

DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
SET LOCAL row_security = on;

SELECT bms_apply_tenant_rls('recorded_entries');
SELECT bms_grant_app('recorded_entries', 'SELECT, INSERT');
SELECT bms_make_append_only('recorded_entries');
