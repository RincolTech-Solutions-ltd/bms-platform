-- V163: named minimum profit band sets for categories and price lists (issue #1064, ADR-020 decision 5 as amended
-- again on 12 Dec 2026, the owner's request of 11 and 12 Dec 2026).
--
-- V158 gave a business one table of bands. Some items need their own (cables), and a wholesale price list cannot
-- sell at the walk-in minimum. A business may now keep named band sets beside its general bands, attach a set to
-- item categories and to price lists, and every caller resolves one set for a sale line: the price list's set, else
-- the item's category's set, else the general bands.
--
-- The general bands are the rows V158 already holds, kept exactly where they are: a band whose band_set_id is null is
-- a general band. No row is moved or rewritten, so nothing is lost and a server still on the previous release (which
-- reads and replaces the whole table, ADR-006 migrations before swap) keeps working until the swap: no named set can
-- exist before the new release creates one.
--
-- Expand only, safe on a populated database: one new column (nullable), three new tables, two new functions and the
-- one argument bms_retail_profit_floor narrowed to the general bands. No permission is added: sets and their
-- attachments are edited under retail.price.edit with the general bands, under the one version of
-- retail_profit_band_settings, audited as one change.
--
-- Locks, said plainly. The ALTER TABLE on retail_profit_bands takes ACCESS EXCLUSIVE on a table every sale reads, and
-- the new foreign keys take SHARE ROW EXCLUSIVE on retail_categories, retail_price_lists and tenants, all until the
-- commit. lock_timeout is five seconds as in V69 and V159, so a busy table fails the deploy instead of queueing sales.

SET LOCAL lock_timeout = '5s';

CREATE TABLE retail_profit_band_sets (
    id         uuid        NOT NULL PRIMARY KEY,
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    name       varchar(60) NOT NULL CHECK (btrim(name) <> ''),
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX retail_profit_band_sets_name ON retail_profit_band_sets (tenant_id, lower(name));
SELECT bms_apply_tenant_rls('retail_profit_band_sets');
SELECT bms_grant_app('retail_profit_band_sets', 'SELECT, INSERT, UPDATE, DELETE');

-- A band of a named set; null keeps it a general band (every row V158 wrote). The primary key of V158 becomes two
-- partial unique indexes: one start per cost within the general bands, and within each set.
-- The foreign key is added NOT VALID: every existing row has a null band_set_id, so there is nothing to validate, and the
-- validation scan would run under the forced row-level security of both tables with no app.tenant_id bound (refused when
-- the migrating role cannot bypass it). Every row written from now on is checked as with any foreign key.
ALTER TABLE retail_profit_bands ADD COLUMN band_set_id uuid;
ALTER TABLE retail_profit_bands
    ADD CONSTRAINT retail_profit_bands_set_fk FOREIGN KEY (tenant_id, band_set_id)
        REFERENCES retail_profit_band_sets (tenant_id, id) ON DELETE CASCADE NOT VALID;
ALTER TABLE retail_profit_bands DROP CONSTRAINT retail_profit_bands_pkey;
CREATE UNIQUE INDEX retail_profit_bands_general ON retail_profit_bands (tenant_id, from_cost_minor)
    WHERE band_set_id IS NULL;
CREATE UNIQUE INDEX retail_profit_bands_in_set ON retail_profit_bands (tenant_id, band_set_id, from_cost_minor)
    WHERE band_set_id IS NOT NULL;

-- A category uses at most one set; so does a price list.
CREATE TABLE retail_profit_band_set_categories (
    tenant_id   uuid NOT NULL REFERENCES tenants (id),
    category_id uuid NOT NULL,
    band_set_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, category_id),
    FOREIGN KEY (tenant_id, category_id) REFERENCES retail_categories (tenant_id, id),
    FOREIGN KEY (tenant_id, band_set_id) REFERENCES retail_profit_band_sets (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX retail_profit_band_set_categories_set ON retail_profit_band_set_categories (tenant_id, band_set_id);
SELECT bms_apply_tenant_rls('retail_profit_band_set_categories');
SELECT bms_grant_app('retail_profit_band_set_categories', 'SELECT, INSERT, DELETE');

CREATE TABLE retail_profit_band_set_price_lists (
    tenant_id     uuid NOT NULL REFERENCES tenants (id),
    price_list_id uuid NOT NULL,
    band_set_id   uuid NOT NULL,
    PRIMARY KEY (tenant_id, price_list_id),
    FOREIGN KEY (tenant_id, price_list_id) REFERENCES retail_price_lists (tenant_id, id),
    FOREIGN KEY (tenant_id, band_set_id) REFERENCES retail_profit_band_sets (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX retail_profit_band_set_price_lists_set ON retail_profit_band_set_price_lists (tenant_id, band_set_id);
SELECT bms_apply_tenant_rls('retail_profit_band_set_price_lists');
SELECT bms_grant_app('retail_profit_band_set_price_lists', 'SELECT, INSERT, DELETE');

-- The set a sale line uses: the price list's set, else the item's category's set, else null (the general bands). The caller
-- passes a list only for a line priced from it; a line at the item's own price passes none.
-- Row-level security supplies the tenant: a plain function, run as the caller, never SECURITY DEFINER.
CREATE FUNCTION bms_retail_profit_band_set(p_product_id uuid, p_price_list_id uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        (SELECT l.band_set_id
           FROM public.retail_profit_band_set_price_lists l
          WHERE l.price_list_id = p_price_list_id),
        (SELECT c.band_set_id
           FROM public.retail_products p
           JOIN public.retail_profit_band_set_categories c ON c.category_id = p.category_id
          WHERE p.id = p_product_id))
$$;
GRANT EXECUTE ON FUNCTION bms_retail_profit_band_set(uuid, uuid) TO bms_app;

-- The floor of a sale line: cost plus the minimum profit of the band the cost falls in, within the resolved set. When
-- the resolved set has no band at or below the cost (a set whose first band starts above it, or a set emptied by a
-- rollback of the new release), the general bands answer, so a line never drops to the "strictly above cost" rule
-- while the business has general bands. Null only when the general bands have no band at or below the cost either:
-- the caller keeps the old rule. The one floor every caller reads: the sale, the offline clash, the live check and
-- the price list below_cost flag.
CREATE FUNCTION bms_retail_profit_floor(p_cost_minor bigint, p_product_id uuid, p_price_list_id uuid)
RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        (SELECT p_cost_minor + b.min_profit_minor
           FROM public.retail_profit_bands b
          WHERE b.band_set_id = public.bms_retail_profit_band_set(p_product_id, p_price_list_id)
            AND b.from_cost_minor <= p_cost_minor
          ORDER BY b.from_cost_minor DESC
          LIMIT 1),
        (SELECT p_cost_minor + b.min_profit_minor
           FROM public.retail_profit_bands b
          WHERE b.band_set_id IS NULL
            AND b.from_cost_minor <= p_cost_minor
          ORDER BY b.from_cost_minor DESC
          LIMIT 1))
$$;
GRANT EXECUTE ON FUNCTION bms_retail_profit_floor(bigint, uuid, uuid) TO bms_app;

-- The one argument floor of V158 reads the general bands only, so a server still on the previous release never
-- applies a named set's band to every item. The new release calls the three argument form.
CREATE OR REPLACE FUNCTION bms_retail_profit_floor(p_cost_minor bigint) RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT p_cost_minor + b.min_profit_minor
      FROM public.retail_profit_bands b
     WHERE b.band_set_id IS NULL
       AND b.from_cost_minor <= p_cost_minor
     ORDER BY b.from_cost_minor DESC
     LIMIT 1
$$;
