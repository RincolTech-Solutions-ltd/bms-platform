-- Edit a sale (issue #1010, ADR-044 amendment, FR-RET-04): a sale is corrected by one that replaces it. The original is
-- voided as ever and kept; the replacement keeps the original's sale_date, so the sale report and the profit of that day
-- show the corrected figures, and carries the day it was made as money_day, the day its money counts on in the cash book,
-- so a day whose till was counted and banked is never rewritten. Expand only: both columns are null on every sale made
-- before and every sale made since that is not an edit. The foreign key is NOT VALID on purpose: no existing row has a
-- value to check, validating it would scan under forced row security, and new rows are still checked.
ALTER TABLE retail_sales
    ADD COLUMN replaces_sale_id uuid,
    ADD COLUMN money_day date,
    ADD CONSTRAINT retail_sales_replaces_fkey FOREIGN KEY (tenant_id, replaces_sale_id) REFERENCES retail_sales (tenant_id, id) NOT VALID,
    ADD CONSTRAINT retail_sales_replacement_whole CHECK ((replaces_sale_id IS NULL) = (money_day IS NULL)),
    ADD CONSTRAINT retail_sales_not_own_replacement CHECK (replaces_sale_id IS DISTINCT FROM id);

-- A sale is replaced once: its replacement is the only row that names it.
CREATE UNIQUE INDEX retail_sales_replaced_once ON retail_sales (tenant_id, replaces_sale_id) WHERE replaces_sale_id IS NOT NULL;

-- Both columns are written once, with the sale; like V86's retail_sales_offline_guard, this trigger adds them to what
-- never changes without rewriting retail_sales_guard_update.
CREATE FUNCTION retail_sales_edit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on' THEN
        RETURN NEW;
    END IF;
    IF (NEW.replaces_sale_id, NEW.money_day) IS DISTINCT FROM (OLD.replaces_sale_id, OLD.money_day) THEN
        RAISE EXCEPTION 'retail_sales: the sale an edit replaces and the day its money counts on do not change'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER retail_sales_edit_guard BEFORE UPDATE ON retail_sales
    FOR EACH ROW EXECUTE FUNCTION retail_sales_edit_guard();
