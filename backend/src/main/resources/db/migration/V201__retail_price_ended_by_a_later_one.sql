-- V201: a price knows which later price gave it its last day (issue #1624, ADR-243 decision 13).
--
-- A price from a later day gives the one before it a last day. When the later price was stopped before it started, the earlier one kept
-- that last day, and after it the item sold at its retail price without a word. Nothing in the row said why the day was set, so it
-- could not be taken off again. ended_by_item_id names the later price that set it. Null means that a person chose the day, and so do
-- all the rows of before: their last day stays, and the screen says what follows.
--
-- The guard trigger of V41 and V199 lets one more thing happen: a last day with a name is taken off again once the price it names was
-- stopped before it ever ran, and while the earlier price is still in force (a day lenient, as the trigger knows no business time zone).
-- When the later price was itself replaced on its first day, the name passes to the one that took its place. A last day that is brought
-- forward is a person's, so it loses its name whoever writes it, also the release before this one.
--
-- Expand only, safe on a populated database: one nullable column, a check and a foreign key that every existing row passes, and a small
-- partial index for the foreign key. No row is written, and no permission is added. The release before this one never names the column
-- and runs unchanged. The foreign key is checked at the end of the transaction, for the earlier price is closed before the later one is
-- written: the unique index allows one open price at a time. lock_timeout as in V199.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_price_list_items ADD COLUMN ended_by_item_id uuid;
ALTER TABLE retail_price_list_items
    ADD CONSTRAINT retail_price_list_items_ended_by_check
        CHECK (ended_by_item_id IS NULL OR valid_to IS NOT NULL) NOT VALID,
    ADD CONSTRAINT retail_price_list_items_ended_by_fk FOREIGN KEY (tenant_id, ended_by_item_id)
        REFERENCES retail_price_list_items (tenant_id, id) DEFERRABLE INITIALLY DEFERRED NOT VALID;
ALTER TABLE retail_price_list_items VALIDATE CONSTRAINT retail_price_list_items_ended_by_check;
-- The check of the foreign key reads the table, which has FORCE ROW LEVEL SECURITY, and no app.tenant_id is bound here: as V94 and V183,
-- an owner without BYPASSRLS drops FORCE for this transaction only.
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_price_list_items NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
ALTER TABLE retail_price_list_items VALIDATE CONSTRAINT retail_price_list_items_ended_by_fk;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_price_list_items FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
CREATE INDEX retail_price_list_items_ended_by ON retail_price_list_items (tenant_id, ended_by_item_id)
    WHERE ended_by_item_id IS NOT NULL;
COMMENT ON COLUMN retail_price_list_items.ended_by_item_id IS
    'The later price that gave this one its last day; null when a person chose the day, and on every row of before (ADR-243).';
GRANT UPDATE (ended_by_item_id) ON retail_price_list_items TO bms_app;

CREATE OR REPLACE FUNCTION retail_price_list_items_guard_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    never_ran boolean;
    allowed   boolean;
BEGIN
    IF session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on' THEN
        RETURN NEW;
    END IF;
    -- Whether the price that gave this one its last day was stopped or replaced by its first day.
    never_ran := OLD.ended_by_item_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM retail_price_list_items c
         WHERE c.tenant_id = OLD.tenant_id AND c.id = OLD.ended_by_item_id AND c.valid_to < c.valid_from);
    IF (NEW.id, NEW.tenant_id, NEW.created_at, NEW.price_list_id, NEW.product_id, NEW.unit_id, NEW.min_qty,
        NEW.price_minor, NEW.valid_from, NEW.created_by)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.created_at, OLD.price_list_id, OLD.product_id, OLD.unit_id, OLD.min_qty,
        OLD.price_minor, OLD.valid_from, OLD.created_by)
    THEN
        allowed := false;
    ELSIF NEW.valid_to IS NULL THEN
        -- Open again.
        allowed := never_ran AND NEW.ended_by_item_id IS NULL
            AND OLD.valid_to >= OLD.valid_from AND OLD.valid_to >= current_date - 1;
    ELSIF NEW.valid_to = OLD.valid_to THEN
        -- The same day, now because of the price that took the place of the one named.
        allowed := never_ran AND NEW.ended_by_item_id IS NOT NULL AND NEW.ended_by_item_id <> OLD.ended_by_item_id;
    ELSE
        allowed := NOT ((OLD.valid_to IS NOT NULL
                         AND (NEW.valid_to > OLD.valid_to OR NEW.valid_to < current_date - 2))
                        OR (NEW.valid_to < OLD.valid_from AND OLD.valid_from < current_date - 1));
        IF OLD.valid_to IS NOT NULL THEN
            NEW.ended_by_item_id := NULL;
        END IF;
    END IF;
    IF NOT allowed THEN
        RAISE EXCEPTION 'retail_price_list_items: only valid_to may be set, once, and after that only brought forward or taken off with the later price that set it'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;
