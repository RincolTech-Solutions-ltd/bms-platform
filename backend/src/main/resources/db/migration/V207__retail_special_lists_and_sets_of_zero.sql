-- Issue #1789 (ADR-020 decision 5, amended): two gaps in the least staff may sell at (V205).
--
-- 1. A price list that was given to a customer or a group holds their price. The server now remembers that it was given, so the special
--    price does not become the limit for everybody when the group is switched off or the last customer is moved off the list.
-- 2. A set whose every minimum profit is 0 was the way to sell from a list at a small profit before V205. On a price list it is now no
--    set at all: the floor is the buying price either way, and the price in the list is the least for staff. A category keeps such a set.
--
-- Expand only: one nullable column, two triggers and one function replaced with the same signature. The release before runs on it: it
-- does not read the column, the triggers fill it for its writes too, and a list with a set of 0 is held to its prices by it as well.
--
-- Locks: ADD COLUMN takes ACCESS EXCLUSIVE on retail_price_lists, and each trigger SHARE ROW EXCLUSIVE on its table, until the commit.
-- The backfill touches one row for each list that was given. With lock_timeout the migration fails rather than every
-- sale queueing behind it. Nothing is left behind then, but the server does not try again by itself: deploy/pull-staging.sh passes over a
-- failed tag until state/last_failed_tag is removed or a newer build comes.

SET LOCAL lock_timeout = '5s';

-- When the list was first given to a customer or a group; null for a list that never was. It is never emptied.
ALTER TABLE retail_price_lists ADD COLUMN given_at timestamptz;

-- The lists given now, and those the audit log says were given before: every change of a customer's or a group's list is in it. No
-- app.tenant_id is bound here: as in V96, bms_owner has BYPASSRLS, and when the migrating owner cannot bypass row security the tables drop
-- FORCE for this transaction only.
SET LOCAL row_security = off;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_price_lists NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE retail_customers NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE retail_customer_groups NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;

UPDATE retail_price_lists l
   SET given_at = now()
 WHERE EXISTS (SELECT 1 FROM retail_customers c WHERE c.tenant_id = l.tenant_id AND c.price_list_id = l.id)
    OR EXISTS (SELECT 1 FROM retail_customer_groups g WHERE g.tenant_id = l.tenant_id AND g.price_list_id = l.id)
    OR EXISTS (SELECT 1 FROM audit_log a
                WHERE a.tenant_id = l.tenant_id
                  AND a.entity_type IN ('retail.customer', 'retail.customer_group')
                  AND l.id::text IN (a.data #>> '{before,price_list_id}', a.data #>> '{after,price_list_id}'));

DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_price_lists FORCE ROW LEVEL SECURITY;
        ALTER TABLE retail_customers FORCE ROW LEVEL SECURITY;
        ALTER TABLE retail_customer_groups FORCE ROW LEVEL SECURITY;
        ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
SET LOCAL row_security = on;

-- The first time a customer or a group gets the list. The list's version stays: nobody changed the list.
CREATE FUNCTION retail_price_list_given() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.retail_price_lists
       SET given_at = now()
     WHERE id = NEW.price_list_id AND tenant_id = NEW.tenant_id AND given_at IS NULL;
    RETURN NULL;
END
$$;

CREATE TRIGGER retail_customers_price_list_given AFTER INSERT OR UPDATE OF price_list_id ON retail_customers
    FOR EACH ROW WHEN (NEW.price_list_id IS NOT NULL) EXECUTE FUNCTION retail_price_list_given();
CREATE TRIGGER retail_customer_groups_price_list_given AFTER INSERT OR UPDATE OF price_list_id ON retail_customer_groups
    FOR EACH ROW WHEN (NEW.price_list_id IS NOT NULL) EXECUTE FUNCTION retail_price_list_given();

-- A price list's own set, or null when it has none or one that asks for no profit at any buying price; without a list the category's
-- set, or null for the general bands.
CREATE OR REPLACE FUNCTION bms_retail_profit_band_set_in(p_category_id uuid, p_price_list_id uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p_price_list_id IS NOT NULL
        THEN (SELECT l.band_set_id
                FROM public.retail_profit_band_set_price_lists l
               WHERE l.price_list_id = p_price_list_id
                 AND (SELECT coalesce(max(b.min_profit_minor), 1)
                        FROM public.retail_profit_bands b
                       WHERE b.band_set_id = l.band_set_id) > 0)
        ELSE (SELECT c.band_set_id
                FROM public.retail_profit_band_set_categories c
               WHERE c.category_id = p_category_id)
        END
$$;
