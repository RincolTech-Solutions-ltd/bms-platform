-- V184: the evening report's link (issue #1307, slice 3b of #1243, ADR-204). The evening WhatsApp message carries a short link
-- that opens the same report in the app, where the owner can export it to Excel or PDF. The link holds no figures and no date:
-- only a random token, which alone opens nothing. The app asks the signed-in person for profit access in every shop (the
-- owner and the administrators) before it says which day the token names, and the token expires.
--
-- Expand only, safe on a populated database: one new table, nothing altered, dropped or renamed. A running instance of the
-- previous build neither reads nor writes it, and its evening message goes without a link, as before.
--
-- One row per link made: token_hash is the SHA-256 (hex) of the token, never the token itself, so a copy of the database
-- cannot open a report; business_date is the day the link opens; expires_at is when it stops working (seven days by
-- default); opened_at is the last time the owner opened it. Rows are deleted with the business (EveningErasure) and, a month
-- after they expire, by the next evening send. Above every open claim; renumbered at merge time if another migration merges
-- first.

CREATE TABLE retail_evening_links (
    id            uuid        NOT NULL PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    business_date date        NOT NULL,
    token_hash    text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    expires_at    timestamptz NOT NULL,
    opened_at     timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id)
);
CREATE INDEX retail_evening_links_expiry ON retail_evening_links (tenant_id, expires_at);
SELECT bms_apply_tenant_rls('retail_evening_links');
SELECT bms_grant_app('retail_evening_links', 'SELECT, INSERT, UPDATE, DELETE');
