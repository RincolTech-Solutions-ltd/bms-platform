-- V203: an entry of the phone is recorded once however late it is sent again (issue #1740, ADR-249).
--
-- A phone sends an entry (an expense, a banking, a delivery, a payment ...) under the entry's own id as its Idempotency-Key.
-- idempotency_keys keeps a key for 7 days (CoreJobs), so an entry whose answer was lost and that was sent again after that
-- could be recorded a second time. recorded_entries keeps, for good, which record a key became: the business, the key, the
-- person, the route, the record's id and, in sent, what the entry said: its numbers, days, ids and choices, never a name, a
-- telephone number or other typed text. Another entry sent under the same key later is told from the same one by it. The
-- application writes the row in the transaction of the record itself.
--
-- detail is for a list of items (POST /retail/products/import), which makes many records and has no id of its own: the rows
-- it skipped, as [{"line": 3, "code": "", "existing_code": "RIC001"}], so the phone can still show them. It is null elsewhere.
--
-- The keys still held when this runs are copied, so an entry recorded in the last 7 days is safe too. The request of such a key
-- was never kept, only its answer, so its sent is made of the answer, the record as it was first recorded:
--   answered     what the answer names as the request does;
--   with_reason  a day that is the day sent only when the reason for it was sent too;
--   items        the quantity of each item, added up over the lines; of a Quick add its one quantity, under "".
-- For a list of items detail then holds every row, with its outcome and quantity.
--
-- An entry whose key was purged before is not known here and cannot be recovered: sent again, it is judged as a new one, as
-- before.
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
    sent         jsonb        NOT NULL,
    record_id    uuid,
    detail       jsonb,
    recorded_at  timestamptz  NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, key),
    CONSTRAINT recorded_entries_names_a_record CHECK (record_id IS NOT NULL OR detail IS NOT NULL)
);
COMMENT ON COLUMN recorded_entries.sent IS
    'The numbers, days, ids and choices the request held, or for a key copied by V203 the same of its first answer (ADR-249).';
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
    SELECT tenant_id, key, principal_id, method, path, created_at, response_body AS body,
           coalesce(nullif(response_body -> 'expense', 'null'), nullif(response_body -> 'waiting', 'null'),
                    nullif(response_body -> 'payment', 'null'), response_body) AS rec,
           coalesce(response_body ->> 'id', response_body -> 'expense' ->> 'id', response_body -> 'waiting' ->> 'approval_id',
                    response_body -> 'payment' ->> 'id', response_body ->> 'product_id')::uuid AS record_id
      FROM idempotency_keys
     WHERE status = 'completed'
       AND method = 'POST'
       AND path ~ ('^/api/v1/retail/(quick-add|expenses|bankings|withdrawals|savings|savings/sales-staff|purchases|transfers|usage'
                   || '|stocktakes|advances|advances/[^/]+/repayments|sales/[^/]+/payments|customers/[^/]+/payments'
                   || '|customers/[^/]+/payments/[^/]+/reverse|products/[^/]+/prices|products/import)$')
), told AS (
    SELECT held.*,
           CASE WHEN path LIKE '%/products/import' THEN (
                SELECT coalesce(jsonb_agg(jsonb_build_object('line', r -> 'line', 'code', r -> 'code',
                                                             'existing_code', r -> 'existing_code', 'outcome', r -> 'outcome',
                                                             'qty', (r ->> 'qty')::numeric)), '[]'::jsonb)
                  FROM jsonb_array_elements(body -> 'rows') r)
           END AS detail,
           (SELECT coalesce(jsonb_object_agg(f.key, f.value), '{}'::jsonb)
              FROM jsonb_each(rec) f
             WHERE f.value <> 'null'::jsonb
               AND (f.key IN ('branch_id', 'from_branch_id', 'to_branch_id', 'amount_minor', 'principal_minor', 'cost_minor',
                              'sell_minor', 'method', 'payment_method', 'paid_from', 'kind', 'category_id', 'item_id',
                              'party_id', 'supplier_id', 'product_id')
                    -- An expense, savings and a payment are dated by the day they name.
                    OR f.key IN ('business_date', 'paid_on') AND path ~ '/(expenses|savings|sales-staff|payments)$')) AS answered,
           (SELECT coalesce(jsonb_object_agg(f.key, f.value), '{}'::jsonb)
              FROM jsonb_each(rec) f
             WHERE f.value <> 'null'::jsonb
               AND f.key IN ('business_date', 'paid_on', 'purchased_on', 'transfer_date')) AS with_reason,
           CASE WHEN path LIKE '%/quick-add' THEN jsonb_build_object('', coalesce((rec ->> 'qty')::numeric, 0)) ELSE (
            SELECT jsonb_object_agg(i.product_id, coalesce(i.qty, 0))
              FROM (SELECT l ->> 'product_id' AS product_id,
                           sum(coalesce(l ->> 'unit_qty_total', l ->> 'qty_total', l ->> 'counted_qty', l ->> 'qty')::numeric) AS qty
                      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(rec -> 'lines') = 'array' THEN rec -> 'lines' END) l
                     WHERE l ->> 'product_id' IS NOT NULL
                     GROUP BY 1) i) END AS items
      FROM held
)
INSERT INTO recorded_entries (tenant_id, key, principal_id, method, path, sent, record_id, detail, recorded_at)
SELECT tenant_id, key, principal_id, method, path,
       jsonb_build_object('answered', answered, 'with_reason', with_reason, 'items', items), record_id, detail, created_at
  FROM told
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
