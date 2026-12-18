-- V181: a report run keeps the transaction snapshot it read the books in (issue #1241, ADR-188 decision 6 as amended), so
-- "Download all my data" can tell whether a file misses a change that committed after it was read. Above every open claim
-- (V177 #1251, V178 #1250, V180 #1266); renumbered at merge time if another migration merges first.
--
-- Expand only, safe on a populated database: one nullable column, no default, no backfill. A run made before this column is
-- read as "not known to be up to date" (one rebuild), never as up to date. A running instance of the previous build neither
-- reads nor writes it.
--
-- Locks, said plainly: ADD COLUMN without a default is a catalogue change under a brief ACCESS EXCLUSIVE lock on report_runs;
-- lock_timeout is five seconds as in V26 and V80, so a busy table fails the deploy instead of queueing every request.

SET LOCAL lock_timeout = '5s';

-- The value of pg_current_snapshot() inside the run's one REPEATABLE READ query transaction: which transactions had
-- committed when every row of the file was read. Set once with snapshot_at by RunExecutor; read by the data export check.
ALTER TABLE report_runs ADD COLUMN snapshot_ids pg_snapshot;
