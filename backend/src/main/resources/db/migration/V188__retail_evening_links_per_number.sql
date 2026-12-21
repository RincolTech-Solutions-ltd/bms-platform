-- V188: one evening report link per number and day (issue #1314, ADR-204). Until now a link was made per send, shared by
-- every number on the owner's list, and a send tried again made another one. Each number now gets its own link, so the audit
-- of an opening can say which number's message it was, and a send tried again for the same day gives the same token, kept
-- in the same row.
--
-- number_key is the number's keyed hash (HMAC-SHA-256 under BMS_NUMBER_KEY_SECRET, the first 16 hex digits,
-- core.notifications.NumberKeys, ADR-205), never the number. A partial unique index keeps one row per business, day and
-- number; rows made before this migration have no number_key and are left as they are until they expire.
--
-- Expand only, safe on a populated database: one nullable column and one index, nothing dropped or renamed. An instance of
-- the previous build, still running during a deploy, inserts rows without number_key, which the index does not cover, and
-- reads none of the new column. The table is small (one row per number and day, deleted a month after expiry), so the
-- index is built in place.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_evening_links
    ADD COLUMN number_key text CHECK (number_key ~ '^[0-9a-f]{16}$');

CREATE UNIQUE INDEX retail_evening_links_one_per_number
    ON retail_evening_links (tenant_id, business_date, number_key)
    WHERE number_key IS NOT NULL;
