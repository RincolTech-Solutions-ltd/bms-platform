-- V196: the stored nights of a loan follow the dates of what is recorded (issue #1443, ADR-223). Additive only.
--
-- lending_loan_daily_snapshots held what had been typed in by each night: a payment entered on the 20th for the 5th left the
-- nights between them late for ever. Now whatever changes a loan's past leaves a mark, "this loan, from this day", in the same
-- transaction, and the job `lending.insights-rewrite` works the marked nights out again and takes the mark away.
--
-- 1. `lending_snapshot_marks`, written by triggers on the three tables that move a loan's standing: a transaction (a payment, a
--    reversal, a write-off, a loan brought in), a waiver, and the dates and status of the loan itself. A trigger and not a call in
--    each service, so that no way of recording money, now or later, can forget it.
-- 2. `lending_snapshot_rewrites`: one row for a business whose whole book is worked out again once, with what that changed.
-- 3. The application role may now update a stored night's amounts, as well as write and delete it.
--
-- Locks, said plainly: the foreign key and CREATE TRIGGER take SHARE ROW EXCLUSIVE until the commit, so writes to loans, their
-- transactions and waivers wait for this short migration and reads do not. All three are taken at once and first, in the order a
-- payment takes them (its transaction, then the loan): taken as the statements below come to them, a payment half saved and this
-- file waited for each other and one of the two was thrown out. A lock not free in five seconds ends the file with nothing changed
-- and the old version still running; the deploy is then started again by hand.

SET LOCAL lock_timeout = '5s';
LOCK TABLE lending_loan_transactions, lending_item_waivers, lending_loans IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE lending_snapshot_marks (
    -- No counter: a sequence moves on even when its transaction is rolled back, and the dry run of an import must leave nothing.
    id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    loan_id    uuid        NOT NULL,
    -- The first night that may be wrong.
    from_date  date        NOT NULL,
    -- Set by the one rewrite of a whole book: worked through after the marks of today's work, and counted for its report.
    whole_book boolean     NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id, loan_id) REFERENCES lending_loans (tenant_id, id)
);
CREATE INDEX lending_snapshot_marks_loan ON lending_snapshot_marks (tenant_id, loan_id, from_date);
SELECT bms_apply_tenant_rls('lending_snapshot_marks');
SELECT bms_grant_app('lending_snapshot_marks', 'SELECT, INSERT, DELETE');

CREATE TABLE lending_snapshot_rewrites (
    tenant_id    uuid        NOT NULL PRIMARY KEY REFERENCES tenants (id),
    started_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    loans        bigint      NOT NULL DEFAULT 0 CHECK (loans >= 0),
    rows_checked bigint      NOT NULL DEFAULT 0 CHECK (rows_checked >= 0),
    rows_changed bigint      NOT NULL DEFAULT 0 CHECK (rows_changed >= 0),
    rows_added   bigint      NOT NULL DEFAULT 0 CHECK (rows_added >= 0),
    rows_removed bigint      NOT NULL DEFAULT 0 CHECK (rows_removed >= 0)
);
SELECT bms_apply_tenant_rls('lending_snapshot_rewrites');
SELECT bms_grant_app('lending_snapshot_rewrites', 'SELECT, INSERT, UPDATE');

SELECT bms_grant_app('lending_loan_daily_snapshots', 'UPDATE');

-- Every transaction leaves a mark, today's too: a night is then never missed for a clock or a time zone, and a mark of a day that
-- is not stored yet costs the job nothing. A reversal takes back what was paid from the day it was paid on.
CREATE FUNCTION lending_mark_snapshots_of_transaction() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
    INSERT INTO lending_snapshot_marks (tenant_id, loan_id, from_date)
    VALUES (NEW.tenant_id, NEW.loan_id,
            least(NEW.value_date,
                  (SELECT t.value_date FROM lending_loan_transactions t
                    WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.reverses_txn_id)));
    RETURN NULL;
END
$$;
CREATE TRIGGER lending_loan_transactions_mark_snapshots AFTER INSERT ON lending_loan_transactions
    FOR EACH ROW EXECUTE FUNCTION lending_mark_snapshots_of_transaction();

CREATE FUNCTION lending_mark_snapshots_of_waiver() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
    INSERT INTO lending_snapshot_marks (tenant_id, loan_id, from_date)
    VALUES (NEW.tenant_id, NEW.loan_id, NEW.business_date);
    RETURN NULL;
END
$$;
CREATE TRIGGER lending_item_waivers_mark_snapshots AFTER INSERT ON lending_item_waivers
    FOR EACH ROW EXECUTE FUNCTION lending_mark_snapshots_of_waiver();

-- A loan paid out, written off, renewed, or cancelled after it was brought in by mistake.
CREATE FUNCTION lending_mark_snapshots_of_loan() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
    v_from date;
BEGIN
    v_from := least(
        CASE WHEN OLD.disbursed_on IS DISTINCT FROM NEW.disbursed_on
                  OR (OLD.status = 'cancelled') <> (NEW.status = 'cancelled')
             THEN least(OLD.disbursed_on, NEW.disbursed_on) END,
        CASE WHEN OLD.written_off_on IS DISTINCT FROM NEW.written_off_on
             THEN least(OLD.written_off_on, NEW.written_off_on) END,
        CASE WHEN OLD.restructured_on IS DISTINCT FROM NEW.restructured_on
             THEN least(OLD.restructured_on, NEW.restructured_on) END);
    IF v_from IS NOT NULL THEN
        INSERT INTO lending_snapshot_marks (tenant_id, loan_id, from_date) VALUES (NEW.tenant_id, NEW.id, v_from);
    END IF;
    RETURN NULL;
END
$$;
CREATE TRIGGER lending_loans_mark_snapshots
    AFTER UPDATE OF status, disbursed_on, written_off_on, restructured_on ON lending_loans
    FOR EACH ROW EXECUTE FUNCTION lending_mark_snapshots_of_loan();
