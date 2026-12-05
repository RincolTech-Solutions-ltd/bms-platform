-- V158: minimum profit by cost band, not only "above cost" (issue #1022, ADR-020 decision 5 as amended by the
-- amendment of 5 Dec 2026, the owner's rule of 5 Dec 2026 16:27 IST).
--
-- Replaces the simple "a line priced at or below cost is refused" test with a per business table of bands: from a
-- cost per piece, the minimum profit per piece the business asks for. A tenant with no bands keeps today's rule
-- (strictly above cost); a tenant with bands is judged against its floor, cost plus the band's minimum profit, equal
-- allowed, below refused. The bands are edited in Retail settings (application validation only: no gaps, no
-- overlap, starting at 0); the database only shapes each row and keeps the whole list atomic under one version.
--
-- bms_retail_profit_floor is the one floor function every caller reads: the sale rule (SalesService), the live
-- yes/no check, the price list below_cost flag and the offline clash. It answers null for a tenant with no band at
-- or below the cost (an empty table, today's rule); every caller then falls back to its own "price must be strictly
-- above cost" test at whatever level it compares (a unit price or a pack's line total), so the margin of the
-- fallback is always one minor unit of that total, never one minor unit per piece times the quantity. With a band it
-- returns cost plus that band's minimum profit, and "price >= floor" allows the exact floor.
--
-- Expand only, safe on a populated database: two new tables, seeded for the HATS tenant alone. No permission is
-- added: the bands are edited under retail.price.edit, the same permission that edits any other price, and
-- retail.price.below_cost (migration V13) still lets its holder go under the floor, unchanged.

CREATE TABLE retail_profit_bands (
    tenant_id        uuid   NOT NULL REFERENCES tenants (id),
    from_cost_minor  bigint NOT NULL CHECK (from_cost_minor >= 0),
    min_profit_minor bigint NOT NULL CHECK (min_profit_minor >= 0),
    PRIMARY KEY (tenant_id, from_cost_minor)
);
SELECT bms_apply_tenant_rls('retail_profit_bands');
SELECT bms_grant_app('retail_profit_bands', 'SELECT, INSERT, UPDATE, DELETE');

-- One row per tenant once the bands are first saved (lazily created on the first PUT, as retail_purchasing_settings
-- is): the version the editor's If-Match protects, so a full replace of the bands never loses a concurrent change.
CREATE TABLE retail_profit_band_settings (
    tenant_id  uuid        NOT NULL PRIMARY KEY REFERENCES tenants (id),
    version    integer     NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid
);
SELECT bms_apply_tenant_rls('retail_profit_band_settings');
SELECT bms_grant_app('retail_profit_band_settings', 'SELECT, INSERT, UPDATE');

-- The floor for a cost per piece: the largest band at or below it, else null (no band for this tenant, so the
-- caller keeps today's rule). Row-level security supplies the tenant: this is a plain function, run as the caller,
-- never SECURITY DEFINER.
CREATE FUNCTION bms_retail_profit_floor(p_cost_minor bigint) RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT p_cost_minor + b.min_profit_minor
      FROM public.retail_profit_bands b
     WHERE b.from_cost_minor <= p_cost_minor
     ORDER BY b.from_cost_minor DESC
     LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION bms_retail_profit_floor(bigint) TO bms_app;

-- Seed: the HATS tenant's table (owner Hatibu, issue #1022), empty for every other tenant (today's rule, above
-- cost). A cost of exactly 1,000,000 is in the 700,001 to 1,000,000 band, so its row starts at 700001; the last
-- band, above 1,000,000, has no upper bound by construction (bms_retail_profit_floor takes the largest band at or
-- below the cost).
--
-- retail_profit_bands and tenants (read in the FROM clause below) both have FORCE ROW LEVEL SECURITY and no
-- app.tenant_id is bound here. bms_owner has BYPASSRLS (deploy/postgres/initdb/01-roles.sh), so this seeds every
-- business its slug matches. row_security = off makes PostgreSQL raise instead of silently inserting no rows
-- should a policy still apply. When the migrating owner cannot bypass row security, both tables drop FORCE for
-- this transaction only and get it back before the commit, as V94 does.
SET LOCAL row_security = off;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_profit_bands NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor)
SELECT t.id, v.from_cost_minor, v.min_profit_minor
  FROM tenants t
 CROSS JOIN (VALUES
    (0,       500),
    (5001,    2000),
    (10001,   4000),
    (20001,   5000),
    (35001,   7000),
    (50001,   8000),
    (70001,   10000),
    (200001,  15000),
    (500001,  20000),
    (700001,  50000),
    (1000001, 60000)
 ) AS v (from_cost_minor, min_profit_minor)
 WHERE t.slug = 'hats'
ON CONFLICT DO NOTHING;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_profit_bands FORCE ROW LEVEL SECURITY;
        ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
SET LOCAL row_security = on;
