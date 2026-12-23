-- V197: a stock correction with no reason, or with one in the person's own words (issue #1476, ADR-148).
--
-- Expand only (chapter 6 section 6.9). One thing: `retail_stock_corrections.reason_code` accepts `quantity_changed` (none given) and `other` (the
-- words are in `note`). The old check is replaced by a superset, so every existing row satisfies it and the release before this one keeps working on it.
--
-- Lock, said plainly: the swap takes ACCESS EXCLUSIVE on `retail_stock_corrections` and scans it once. A row is one quantity
-- typed by hand, so the table is small; `lock_timeout` makes the migration fail rather than queue every writer behind it.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_stock_corrections DROP CONSTRAINT retail_stock_corrections_reason_code_check;
ALTER TABLE retail_stock_corrections ADD CONSTRAINT retail_stock_corrections_reason_code_check
    CHECK (reason_code IN ('entry_mistake', 'miscount', 'quantity_changed', 'other'));
