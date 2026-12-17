-- V174: consistent names, slice 1 (issue #1207, ADR-186, FR-RET-130, FR-AIA-12).
--
-- Two changes:
--   1. retail_naming_answers: the checked answer of the AI naming suggestions, kept per business by the hash of exactly what
--      was sent, so the same question is never paid for twice and Tidy my names can be stopped and picked up again. It holds
--      only what the model suggested and our code accepted: category and item names, unit and category names of the business
--      itself. No price, no person, no figure. Rows older than 30 days are not read and are deleted on the next write.
--   2. retail_categories.merged_into_id: a category merged into another by Tidy my names is switched off, never deleted, and
--      says which category its items went to, so its history, its item codes and the audit trail stay whole.
--
-- Expand only, safe on a populated database: one new empty table and one nullable column with no default (a catalogue change
-- only, no rewrite). Adding the foreign key of the column takes SHARE ROW EXCLUSIVE on retail_categories for a moment; NOT VALID
-- skips the scan, and VALIDATE then runs under SHARE UPDATE EXCLUSIVE, which lets reads and writes go on. lock_timeout is five
-- seconds, as in V172: a lock not had at once fails the migration, which is retried.
--
-- V173 is the item photo lists (#1196, merged); this takes the next number.

SET LOCAL lock_timeout = '5s';

CREATE TABLE retail_naming_answers (
    tenant_id    uuid        NOT NULL REFERENCES tenants (id),
    request_hash char(64)    NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    kind         text        NOT NULL CHECK (kind IN ('category', 'item', 'tidy_categories', 'tidy_items')),
    answer       jsonb       NOT NULL CHECK (jsonb_typeof(answer) = 'object'),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, request_hash)
);
CREATE INDEX retail_naming_answers_age ON retail_naming_answers (tenant_id, created_at);
SELECT bms_apply_tenant_rls('retail_naming_answers');
SELECT bms_grant_app('retail_naming_answers', 'SELECT, INSERT, DELETE');

ALTER TABLE retail_categories ADD COLUMN merged_into_id uuid;
ALTER TABLE retail_categories
    ADD CONSTRAINT retail_categories_merged_into FOREIGN KEY (tenant_id, merged_into_id)
        REFERENCES retail_categories (tenant_id, id) NOT VALID;
ALTER TABLE retail_categories VALIDATE CONSTRAINT retail_categories_merged_into;
ALTER TABLE retail_categories
    ADD CONSTRAINT retail_categories_merged_not_self CHECK (merged_into_id IS NULL OR merged_into_id <> id) NOT VALID;
ALTER TABLE retail_categories VALIDATE CONSTRAINT retail_categories_merged_not_self;
