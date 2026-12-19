-- V183: the low stock badge counts only items that are selling, a "Not selling lately" list, and suggested minimums
-- (issue #1289, ADR-203; FR-RET-139 to FR-RET-141). An import can give every item the same minimum, and most of those items
-- may not have sold for a month, so the My stock badge counted hundreds of items when only a few really needed buying.
-- Above every open claim; renumbered at merge time if another migration merges first.
--
-- Expand only, safe on a populated database: one new column with a backfill, one new table, nothing dropped or renamed. A
-- running instance of the previous build neither reads nor writes the new table.
--
--   1. retail_stock_minimums.set_by_owner: true when a person typed the level (the item's page, or Edit on a suggestion),
--      false when the app suggested it or it came in another way (an import, a data fix), so a suggestion may replace it.
--      The column default is false, so a writer that names nobody is never taken for the owner; the item's page writes true
--      itself. The backfill marks a row the owner's only where there is evidence a person set it: updated_by holds a user
--      (the item's page always names one), or the audit log holds a retail.stock_minimum.changed entry for that item and that
--      branch (null for every branch). An imported level, with neither, is not the owner's and gets suggestions. A level the
--      previous build writes during the deploy names its user, but takes the default false until the next save on the page:
--      the deploy window is minutes and the page writes true from then on.
--   2. retail_stock_quiet_hides: an item the owner hid from "Not selling lately" at a branch. The hide lasts until the item
--      sells there again: an item that sells after hidden_at leaves the list anyway, and if it stops selling again it comes
--      back. Unhide deletes the row. One row per item and branch; hiding again moves hidden_at.

ALTER TABLE retail_stock_minimums ADD COLUMN set_by_owner boolean NOT NULL DEFAULT false;

-- retail_stock_minimums and audit_log have FORCE ROW LEVEL SECURITY and no app.tenant_id is bound here: as V94, row_security off
-- makes PostgreSQL raise instead of silently updating no rows, and an owner without BYPASSRLS drops FORCE for this transaction
-- only. audit_log is only read.
-- Dropping FORCE takes the strongest lock on audit_log, the busiest write table; as V100/V101, a bounded wait makes a busy
-- deploy fail fast and retry instead of queueing every audited request behind it.
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_stock_minimums NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
UPDATE retail_stock_minimums m
   SET set_by_owner = true
 WHERE m.updated_by IS NOT NULL
    OR EXISTS (SELECT 1 FROM audit_log a
                WHERE a.tenant_id = m.tenant_id AND a.entity_type = 'retail.product' AND a.entity_id = m.product_id
                  AND a.action = 'retail.stock_minimum.changed' AND a.branch_id IS NOT DISTINCT FROM m.branch_id);
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_stock_minimums FORCE ROW LEVEL SECURITY;
        ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
SET LOCAL row_security = on;

CREATE TABLE retail_stock_quiet_hides (
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    branch_id  uuid        NOT NULL,
    product_id uuid        NOT NULL,
    hidden_at  timestamptz NOT NULL DEFAULT now(),
    hidden_by  uuid,
    PRIMARY KEY (tenant_id, branch_id, product_id),
    FOREIGN KEY (tenant_id, product_id) REFERENCES retail_products (tenant_id, id),
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
SELECT bms_apply_tenant_rls('retail_stock_quiet_hides');
SELECT bms_grant_app('retail_stock_quiet_hides', 'SELECT, INSERT, UPDATE, DELETE');
