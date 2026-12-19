-- V183: the low stock badge counts only items that are selling, a "Not selling lately" list, and suggested minimums
-- (issue #1289, ADR-203; FR-RET-139 to FR-RET-141). An import can give every item the same minimum, and most of those items
-- may not have sold for a month, so the My stock badge counted hundreds of items when only a few really needed buying.
-- Above every open claim; renumbered at merge time if another migration merges first.
--
-- Expand only, safe on a populated database: one new column with a default, one new table, nothing dropped or renamed. A
-- running instance of the previous build neither reads nor writes the new table, and its writes of a minimum get the
-- column's default, true, which is what they are: the owner's own choice on the item's page.
--
--   1. retail_stock_minimums.set_by_owner: true when the owner (or the storekeeper of that branch) typed the level, false
--      when it was a suggestion the app made and the owner accepted. A new suggestion may replace only a level that is not
--      the owner's own. Every row before this migration was written by the item's page (StockMinimumService, the only
--      writer), so every one is the owner's and keeps true.
--   2. retail_stock_quiet_hides: an item the owner hid from "Not selling lately" at a branch. The hide lasts until the item
--      sells there again: an item that sells after hidden_at leaves the list anyway, and if it stops selling again it comes
--      back. One row per item and branch; hiding again moves hidden_at.

ALTER TABLE retail_stock_minimums ADD COLUMN set_by_owner boolean NOT NULL DEFAULT true;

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
SELECT bms_grant_app('retail_stock_quiet_hides', 'SELECT, INSERT, UPDATE');
