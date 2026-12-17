-- V171: a supplier's lead time, for the reorder brain (issue #1150, ADR-177).
--
-- The Running out page lists the items that will run out before an order placed today can arrive, and suggests how many to
-- order. How long a supplier takes to deliver is the one fact it needs that the app did not keep: lead_days, whole days from
-- the order to the goods on the shelf. Null means never set, and the page then uses 7 days and says so.
--
-- Expand only, safe on a populated database. ADD COLUMN with no default is a catalogue change in PostgreSQL 16, with no table
-- rewrite; every existing supplier reads null. The check is added NOT VALID and validated in the same file: the column is null on
-- every existing row, so validation cannot fail. retail_suppliers holds tens of rows a business, and lock_timeout is five seconds
-- as in V111, so the migration fails and is retried rather than queueing every reader behind it. bms_app keeps its SELECT,
-- INSERT and UPDATE (V12, V28) and the table's forced row-level security.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_suppliers ADD COLUMN lead_days smallint;

ALTER TABLE retail_suppliers ADD CONSTRAINT retail_suppliers_lead_days_chk
    CHECK (lead_days IS NULL OR lead_days BETWEEN 0 AND 90) NOT VALID;
ALTER TABLE retail_suppliers VALIDATE CONSTRAINT retail_suppliers_lead_days_chk;

COMMENT ON COLUMN retail_suppliers.lead_days IS
    'Whole days from an order to the goods arriving, 0 to 90; null when never set, and the reorder brain then uses 7 (issue #1150, ADR-177).';
