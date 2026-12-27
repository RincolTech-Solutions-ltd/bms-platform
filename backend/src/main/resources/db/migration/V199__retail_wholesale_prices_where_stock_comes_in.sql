-- V199: a wholesale price filled in where an item is added or restocked counts at once (issue #1613, ADR-243).
--
-- Quick add and Buy stock now set prices of a price list in their own save. Two things of V41 and V161 stand in the way:
--
--  1. A price that started today could not be changed or taken off today: an item is closed by its last day (valid_to), and the
--     check asked for a last day on or after the first. The last day may now be the day before the first, which covers no day at
--     all: the price stops counting at once, the row stays, and every read that asks for the prices of a day passes over it
--     without a change. The guard trigger of V41 is as it was: only valid_to is ever set, and once.
--  2. The first list of a business can be made by a phone with no network, which sells from it before the list is sent. The
--     phone names it by a temporary id, as V161 does for a new category, so retail_new_record_refs takes the kind 'price_list'.
--
-- Expand only, safe on a populated database: both checks are widened (every existing row passes), nothing else changes and no row
-- is written. The release before this one writes neither and runs unchanged on this schema. They are added NOT VALID and then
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

ALTER TABLE retail_new_record_refs DROP CONSTRAINT retail_new_record_refs_kind_check;
ALTER TABLE retail_new_record_refs
    ADD CONSTRAINT retail_new_record_refs_kind_check
        CHECK (kind IN ('category', 'unit', 'cash_party', 'supplier', 'customer', 'advance', 'price_list')) NOT VALID;
ALTER TABLE retail_new_record_refs VALIDATE CONSTRAINT retail_new_record_refs_kind_check;
