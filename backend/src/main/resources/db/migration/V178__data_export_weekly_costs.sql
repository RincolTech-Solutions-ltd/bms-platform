-- V178: the Owner's choice to include cost and profit in the weekly copy of the business's data (issue #1246, ADR-191).
-- Directly after V177 (#1251, V177__help_gaps); renumbered at merge time if another migration merges first.
--
-- "Download my data" now carries cost and profit (sale cost, profit, stock value at cost) in a copy made for someone who may
-- see buying prices. The weekly copy goes by email, so it leaves them out unless the Owner ticks "Include cost and profit in
-- the weekly copy": weekly_costs holds that tick, false by default and on every existing row, so no business's email changes
-- until its Owner asks.
--
-- Expand only, safe on a populated database. ADD COLUMN with a constant default is a catalogue change in PostgreSQL 16, with
-- no table rewrite. The table keeps its forced row-level security and its table-wide grants (V91), which cover the new
-- column; the previous release, which does not name the column, keeps working. lock_timeout is five seconds as in V175, so
-- the migration fails and is retried rather than queueing readers behind it.

SET LOCAL lock_timeout = '5s';

ALTER TABLE data_export_settings
    ADD COLUMN weekly_costs boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN data_export_settings.weekly_costs IS
    'Whether the weekly emailed copy includes cost and profit columns (ADR-191); off until the Owner ticks it.';
