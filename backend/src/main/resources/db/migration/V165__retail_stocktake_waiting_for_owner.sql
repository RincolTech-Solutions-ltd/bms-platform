-- V165: a count waits for the owner (issue #1069, owner requirements of 12 Dec, ADR-158). Directly after V164.
--
-- retail.stocktake.count: save a count. Someone who holds retail.stocktake.commit at the branch saves it as before (a draft
-- to review, then committed). Anyone else who may count saves it as "Waiting for the owner" (status waiting): the counts and
-- the app's number at the time are kept, stock does not change. A holder of retail.stocktake.commit then approves it (the
-- commit route, with each line taken from the count or kept at the app's number) or sends it back with a note (status
-- sent_back, final, the counter counts again). Not money moving: saving a count writes no stock and posts nothing.
--
-- Grants (system roles are global rows, so every business has them from this migration):
--   retail.stocktake.count         tenant_admin, retail_storekeeper (who already commit), branch_manager, retail_supervisor
--                                  and retail_sales (staff count; their counts wait for the owner).
--   retail.stocktake.see_expected  branch_manager and retail_supervisor too (V164 gave it to tenant_admin). Sales stay blind.
--   retail.stock.read              branch_manager, which held no retail permission, so a manager can open Count stock.
-- retail.stocktake.commit is NOT given to branch_manager or retail_supervisor: only tenant_admin and retail_storekeeper hold
-- it, so a manager or a supervisor can count but never approve. PermissionMatrixIT compares the rows with chapter 8.
--
-- retail_stocktake_lines.kept_app_number records the approver's answer for a line: true when Keep the app number was chosen,
-- so the line moved nothing (its committed variance is 0).
--
-- Expand only, safe on a populated database: new nullable columns, one column with a constant default (no table rewrite),
-- a check replaced by a wider one, the update guard widened to the new final state. Nothing existing is changed: every
-- existing row is draft, committed or discarded.
--
-- Locks: Flyway runs this file in one transaction. ADD CONSTRAINT and DROP CONSTRAINT take ACCESS EXCLUSIVE on
-- retail_stocktakes, and that lock is held until the commit, so the NOT VALID then VALIDATE pair does not let reads and
-- writes through meanwhile (VALIDATE alone would need only SHARE UPDATE EXCLUSIVE, but here it runs under the lock already
-- held). The table holds one row per count, so the validation is short, and lock_timeout below stops the migration rather
-- than queueing behind a long transaction.

SET LOCAL lock_timeout = '5s';

INSERT INTO permissions (key, module, description, is_money_moving) VALUES
    ('retail.stocktake.count', 'retail', 'Count stock: save a count; without commit it waits for the owner', false);

INSERT INTO role_permissions (role_key, permission_key) VALUES
    ('tenant_admin', 'retail.stocktake.count'),
    ('retail_storekeeper', 'retail.stocktake.count'),
    ('branch_manager', 'retail.stocktake.count'),
    ('retail_supervisor', 'retail.stocktake.count'),
    ('retail_sales', 'retail.stocktake.count'),
    ('branch_manager', 'retail.stocktake.see_expected'),
    ('retail_supervisor', 'retail.stocktake.see_expected'),
    ('branch_manager', 'retail.stock.read')
ON CONFLICT DO NOTHING;

ALTER TABLE retail_stocktakes ADD COLUMN sent_back_by uuid;
ALTER TABLE retail_stocktakes ADD COLUMN sent_back_at timestamptz;
ALTER TABLE retail_stocktakes ADD COLUMN sent_back_note varchar(300);

ALTER TABLE retail_stocktakes
    ADD CONSTRAINT retail_stocktakes_state_chk
        CHECK (status IN ('draft', 'waiting', 'committed', 'discarded', 'sent_back')) NOT VALID;
ALTER TABLE retail_stocktakes VALIDATE CONSTRAINT retail_stocktakes_state_chk;
ALTER TABLE retail_stocktakes DROP CONSTRAINT retail_stocktakes_status_chk;

ALTER TABLE retail_stocktakes
    ADD CONSTRAINT retail_stocktakes_sent_back_chk
        CHECK ((status = 'sent_back') = (sent_back_at IS NOT NULL AND sent_back_by IS NOT NULL
                                         AND sent_back_note IS NOT NULL AND btrim(sent_back_note) <> '')) NOT VALID;
ALTER TABLE retail_stocktakes VALIDATE CONSTRAINT retail_stocktakes_sent_back_chk;

ALTER TABLE retail_stocktake_lines ADD COLUMN kept_app_number boolean NOT NULL DEFAULT false;

-- As V113, and a count sent back is as final as a committed or a discarded one.
CREATE OR REPLACE FUNCTION retail_stocktake_guard_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    v_status text;
BEGIN
    IF session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on' THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'retail_stocktakes' THEN
        v_status := OLD.status;
    ELSE
        SELECT status INTO v_status FROM retail_stocktakes WHERE tenant_id = OLD.tenant_id AND id = OLD.stocktake_id;
    END IF;
    IF v_status IN ('committed', 'discarded', 'sent_back') THEN
        RAISE EXCEPTION '% of a % stock-take is not allowed', TG_TABLE_NAME, v_status
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;

COMMENT ON COLUMN retail_stocktakes.sent_back_at IS
    'When the owner sent a waiting count back to its counter to count again (issue #1069); set only with status sent_back.';
COMMENT ON COLUMN retail_stocktakes.sent_back_by IS 'Who sent the waiting count back (a holder of retail.stocktake.commit).';
COMMENT ON COLUMN retail_stocktakes.sent_back_note IS 'The note to the counter saying what to count again.';
COMMENT ON COLUMN retail_stocktake_lines.kept_app_number IS
    'True when the approver chose Keep the app number for this line (issue #1069): it moved no stock.';
