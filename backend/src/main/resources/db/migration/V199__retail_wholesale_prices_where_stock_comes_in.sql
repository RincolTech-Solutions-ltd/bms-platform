-- V199: a wholesale price filled in where an item is added or restocked counts at once (issue #1613, ADR-243).
--
-- Quick add and Buy stock now set prices of a price list in their own save. Two things of V41 and V161 stand in the way:
--
--  1. A price that started today could not be changed or taken off today: an item is closed by its last day (valid_to), and the
--     check asked for a last day on or after the first. The last day may now be the day before the first, which covers no day at
--     all: the price stops counting at once, the row stays, and every read that asks for the prices of a day passes over it
--     without a change. The guard trigger of V41 still lets nothing but the last day change. Two rules join it: a price is
--     closed on the day before it began only from the day it began, so a price that ran is never made to say that it did not;
--     and a last day already set may be brought forward, never put back, while the price is still in force, so a price that
--     was ended today can be put right today. The trigger knows no business time zone, so it is a day lenient on both.
--  2. The first list of a business can be made by a phone with no network, which sells from it before the list is sent. The
--     phone names it by a temporary id, as V161 does for a new category, so retail_new_record_refs takes the kind 'price_list'.
--  3. A delivery kept on a phone can arrive hours after a newer price was set, and must not put the old one back. decided_at
--     keeps when a price was set or taken off, by the phone's own time for one kept with no network. Null (every row of
--     before, and one closed by the release before this one) reads as created_at.
--
-- Expand only, safe on a populated database: both checks are widened (every existing row passes), one nullable column is added
-- and no row is written. The release before this one writes neither and runs unchanged on this schema. They are added NOT VALID and then
-- validated, as V41 does; the scan reads retail_price_list_items once (a few rows per item). lock_timeout makes the migration
-- fail and be tried again rather than queue every sale that reads a price behind it. No permission is added.

SET LOCAL lock_timeout = '5s';

-- V41 wrote the check without a name, so it is found by what it says: the one check of the table on both days.
DO $$
DECLARE
    old_check text;
BEGIN
    SELECT conname INTO STRICT old_check
      FROM pg_constraint
     WHERE conrelid = 'retail_price_list_items'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%valid_from%' AND pg_get_constraintdef(oid) LIKE '%valid_to%';
    EXECUTE format('ALTER TABLE retail_price_list_items DROP CONSTRAINT %I', old_check);
END
$$;
ALTER TABLE retail_price_list_items
    ADD CONSTRAINT retail_price_list_items_days_check CHECK (valid_to IS NULL OR valid_to >= valid_from - 1) NOT VALID;
ALTER TABLE retail_price_list_items VALIDATE CONSTRAINT retail_price_list_items_days_check;

COMMENT ON COLUMN retail_price_list_items.valid_to IS
    'The last day the price applies; null means open ended. The day before valid_from means it was changed or taken off on its first day and applies on no day (ADR-243).';

ALTER TABLE retail_price_list_items ADD COLUMN decided_at timestamptz;
COMMENT ON COLUMN retail_price_list_items.decided_at IS
    'When the price was last set or taken off, by the phone''s time when it was kept with no network; null means created_at (ADR-243).';
GRANT UPDATE (decided_at) ON retail_price_list_items TO bms_app;

CREATE OR REPLACE FUNCTION retail_price_list_items_guard_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on' THEN
        RETURN NEW;
    END IF;
    IF (NEW.id, NEW.tenant_id, NEW.created_at, NEW.price_list_id, NEW.product_id, NEW.unit_id, NEW.min_qty,
        NEW.price_minor, NEW.valid_from, NEW.created_by)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.created_at, OLD.price_list_id, OLD.product_id, OLD.unit_id, OLD.min_qty,
        OLD.price_minor, OLD.valid_from, OLD.created_by)
       OR NEW.valid_to IS NULL
       OR (OLD.valid_to IS NOT NULL AND (NEW.valid_to >= OLD.valid_to OR NEW.valid_to < current_date - 2))
       OR (NEW.valid_to < OLD.valid_from AND OLD.valid_from < current_date - 1)
    THEN
        RAISE EXCEPTION 'retail_price_list_items: only valid_to may be set, once, and after that only brought forward'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;

ALTER TABLE retail_new_record_refs DROP CONSTRAINT retail_new_record_refs_kind_check;
ALTER TABLE retail_new_record_refs
    ADD CONSTRAINT retail_new_record_refs_kind_check
        CHECK (kind IN ('category', 'unit', 'cash_party', 'supplier', 'customer', 'advance', 'price_list')) NOT VALID;
ALTER TABLE retail_new_record_refs VALIDATE CONSTRAINT retail_new_record_refs_kind_check;
