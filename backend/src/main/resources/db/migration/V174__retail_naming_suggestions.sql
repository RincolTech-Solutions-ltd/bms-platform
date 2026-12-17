-- V174: consistent names, slice 1 (issue #1207, ADR-186, FR-RET-130, FR-AIA-12).
--
-- Two changes:
--   1. retail_naming_answers: the checked answer of the AI naming suggestions, kept per business by the hash of exactly what
--      was asked, so the same question is never paid for twice and Tidy my names can be stopped and picked up again. It holds
--      only what the model suggested and our code accepted: category and item names, unit and category names of the business
--      itself. No price, no person, no figure. Rows older than 30 days are not read, and the nightly job
--      retail.catalogue.naming-answers-purge deletes them for every business through retail_naming_answers_purge, a definer
--      function like user_password_resets_purge (V62): a job has no tenant bound and the application role has no DELETE grant.
--      The application may UPDATE a row only to replace an expired answer to the same question that is not yet deleted.
--   2. retail_categories.merged_into_id: a category merged into another by Tidy my names is switched off, never deleted, and
--      says which category its items went to, so its history, its item codes and the audit trail stay whole. Switching the
--      category back on clears it.
--
-- Expand only, safe on a populated database: one new empty table and one nullable column with no default (a catalogue change
-- only, no rewrite). ADD COLUMN takes ACCESS EXCLUSIVE on retail_categories, held to the end of this migration's transaction;
-- the table is small and the statements after it are catalogue changes, so it is held for a moment. lock_timeout is five
-- seconds, as in V172: a lock not had at once fails the migration, which is retried. The foreign key stays NOT VALID, as
-- V111's and V163's do: every existing row has a null merged_into_id, so there is nothing to validate, and validating would read
-- retail_categories through its forced row-level security with no tenant bound, which fails for a migrating owner without
-- BYPASSRLS (MigrationOrderIT runs that case). Every row written from now on is checked. The CHECK is added NOT VALID for the
-- same reason of no scan; a null column passes it.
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
SELECT bms_grant_app('retail_naming_answers', 'SELECT, INSERT, UPDATE');

-- The nightly retention, for every business at once; it cannot delete anything younger than 30 days.
CREATE FUNCTION retail_naming_answers_purge() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
    WITH d AS (DELETE FROM retail_naming_answers WHERE created_at < now() - interval '30 days' RETURNING 1)
    SELECT count(*)::integer FROM d
$$;
REVOKE ALL ON FUNCTION retail_naming_answers_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retail_naming_answers_purge() TO bms_app;

ALTER TABLE retail_categories ADD COLUMN merged_into_id uuid;
ALTER TABLE retail_categories
    ADD CONSTRAINT retail_categories_merged_into FOREIGN KEY (tenant_id, merged_into_id)
        REFERENCES retail_categories (tenant_id, id) NOT VALID;
ALTER TABLE retail_categories
    ADD CONSTRAINT retail_categories_merged_not_self CHECK (merged_into_id IS NULL OR merged_into_id <> id) NOT VALID;
