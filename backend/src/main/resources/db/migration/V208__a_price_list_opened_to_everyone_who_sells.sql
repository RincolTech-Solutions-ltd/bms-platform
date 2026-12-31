-- Issue #1808 (FR-RET-155, ADR-254): the owner opens a price list to everyone who sells. Whether a seller may read a list and sell from
-- it is a setting of the list, not a permission: role_permissions is global, so a permission given to the sales role would open every list of
-- every business. Off for every list that is there, a customer's own included, so nothing changes until an owner turns it on; the release
-- that knows the column sets it on for a list named Wholesale that is made from now on.
--
-- A column with a constant default is a catalogue change and rewrites no row. The release before does not name it: its lists start off.
SET LOCAL lock_timeout = '5s';
ALTER TABLE retail_price_lists ADD COLUMN staff_may_use boolean NOT NULL DEFAULT false;
