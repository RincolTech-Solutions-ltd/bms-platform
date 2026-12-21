-- V186: the number keys of the evening replies move to a keyed hash (issue #1333, ADR-205, ADR-170).
--
-- retail_evening_replies.number_key was the first 16 hex digits of the unkeyed SHA-256 of the owner's number. A Uganda
-- mobile number has about 10^8 candidates, so anyone holding a copy of this table could find the number by trying them all.
-- From this release the key is HMAC-SHA-256 under BMS_NUMBER_KEY_SECRET (core.notifications.NumberKeys), the same width.
--
-- The secret is not in the database, so this migration cannot re-key the rows itself. It marks them instead: `keyed` is
-- false on every row written before (and on any an instance of the previous build writes during the deploy), true on every
-- row this build writes. The application re-keys the unkeyed rows of a business before it reads them, and the evening job
-- does every business every 5 minutes: a row whose number is still on the business's list gets that number's new key; any
-- other row (the number was taken off the list, so nothing can match it again) gets the key of a value no number has. After
-- the first pass no unkeyed hash is left.
--
-- Expand only, safe on a populated database: one column with a constant default (no rewrite) and one partial index. The
-- previous build never names the column, so it keeps working and its rows read as unkeyed. V185 is the highest version on
-- main and no open pull request claims a number; this takes the next one.

ALTER TABLE retail_evening_replies ADD COLUMN keyed boolean NOT NULL DEFAULT false;
CREATE INDEX retail_evening_replies_unkeyed ON retail_evening_replies (tenant_id) WHERE NOT keyed;
