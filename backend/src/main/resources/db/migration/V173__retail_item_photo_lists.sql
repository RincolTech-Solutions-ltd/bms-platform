-- V173: several photos per item and a photo per colour (issue #1196 slice 1, ADR-184, FR-RET-129).
--
-- An item (a product) and an item with sizes and colours (a product family) each get an ordered list of up to 8 photos, held in
-- the new table retail_item_photos. The first photo is the main photo, and the main photo stays in the photo_document_id columns
-- of V71, which the application keeps in step with the list in the same transaction, so every read of photo_id and
-- item_photo_id is unchanged. A photo of an item with sizes may name one of its colours: that colour's sizes then show it.
-- The limit of 8 is the application's (PhotoListService.MAX_PHOTOS), checked under the item's row lock.
--
-- Expand only, safe on a populated database: one new table, then a copy of each existing photo into it as the first of its
-- list. Nothing on an existing table changes. Creating the table with its foreign keys takes SHARE ROW EXCLUSIVE on tenants,
-- retail_products, retail_product_families and documents for a moment (writes wait, reads do not); the copy reads the two item
-- tables once. lock_timeout is five seconds, as in V172, so a lock not had at once fails the migration, which is retried.
--
-- Removal: an item's rows go with it (ON DELETE CASCADE on both item keys). The purge of a closed business (V102,
-- platform_purge_closed_tenant) deletes every table with a tenant_id in passes, read from the catalogue, so it reaches this table
-- with no list to keep; the import purge (V147, V150) only rewrites import rows and touches no item. Documents are never
-- cascaded: the business's purge removes them.
--
-- V172 is the credit collector (#1151, merged); this takes the next number.

SET LOCAL lock_timeout = '5s';

CREATE TABLE retail_item_photos (
    id          uuid        NOT NULL PRIMARY KEY,
    tenant_id   uuid        NOT NULL REFERENCES tenants (id),
    product_id  uuid,
    family_id   uuid,
    document_id uuid        NOT NULL,
    position    integer     NOT NULL CHECK (position >= 0 AND position < 1000),
    colour      text        CHECK (colour IS NULL OR (length(colour) BETWEEN 1 AND 30)),
    created_by  uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    -- A photo goes with its item: an item or an item with sizes deleted (the purge of a closed business, a hand clean-up)
    -- takes its list rows with it. The documents are kept, as every document is, and go only with the business.
    FOREIGN KEY (tenant_id, product_id) REFERENCES retail_products (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, family_id) REFERENCES retail_product_families (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id),
    -- A photo is of a product or of an item with sizes, never both, never neither.
    CHECK ((product_id IS NULL) <> (family_id IS NULL)),
    -- Only a photo of an item with sizes names a colour.
    CHECK (colour IS NULL OR family_id IS NOT NULL)
);
CREATE INDEX retail_item_photos_product ON retail_item_photos (tenant_id, product_id, position) WHERE product_id IS NOT NULL;
CREATE INDEX retail_item_photos_family ON retail_item_photos (tenant_id, family_id, colour, position) WHERE family_id IS NOT NULL;
-- A photo is on a list once. The same document may be on two lists (nothing in V71 stops a product and its item naming one document), so
-- the rule is per list, never per business: the copy below then has nothing to skip.
CREATE UNIQUE INDEX retail_item_photos_product_document ON retail_item_photos (tenant_id, product_id, document_id)
    WHERE product_id IS NOT NULL;
CREATE UNIQUE INDEX retail_item_photos_family_document ON retail_item_photos (tenant_id, family_id, document_id)
    WHERE family_id IS NOT NULL;

-- Each photo of today becomes the first (main) photo of its list. Every item has one photo_document_id at most and the unique
-- rule is per list, so every photo is copied and none is skipped: no ON CONFLICT, and a failure here fails the migration
-- rather than leaving a main photo off its list. A document named by a product and by its item (none on staging, 17 Dec
-- 2026) lands on both lists, as it was shown by both. The counts are said as a NOTICE in the migration log. The table is still without row-level security here, and the
-- two item tables are read as the migration: bms_owner has BYPASSRLS as provisioned; an owner without it drops FORCE on the two
-- item tables for this transaction only, as V109 does.
SET LOCAL row_security = off;
DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_products NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE retail_product_families NO FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;

INSERT INTO retail_item_photos (id, tenant_id, product_id, document_id, position)
SELECT gen_random_uuid(), p.tenant_id, p.id, p.photo_document_id, 0
  FROM retail_products p
 WHERE p.photo_document_id IS NOT NULL;

INSERT INTO retail_item_photos (id, tenant_id, family_id, document_id, position)
SELECT gen_random_uuid(), f.tenant_id, f.id, f.photo_document_id, 0
  FROM retail_product_families f
 WHERE f.photo_document_id IS NOT NULL;

DO $$
DECLARE
    v_products integer;
    v_families integer;
    v_shared   integer;
BEGIN
    SELECT count(*) FILTER (WHERE product_id IS NOT NULL), count(*) FILTER (WHERE family_id IS NOT NULL)
      INTO v_products, v_families FROM retail_item_photos;
    SELECT count(*) INTO v_shared
      FROM retail_product_families f
      JOIN retail_products p ON p.tenant_id = f.tenant_id AND p.photo_document_id = f.photo_document_id;
    RAISE NOTICE 'V173: copied % item photos and % photos of items with sizes; % documents are on two lists',
        v_products, v_families, v_shared;
END
$$;

DO $$
BEGIN
    IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
        ALTER TABLE retail_products FORCE ROW LEVEL SECURITY;
        ALTER TABLE retail_product_families FORCE ROW LEVEL SECURITY;
    END IF;
END
$$;
SET LOCAL row_security = on;

SELECT bms_apply_tenant_rls('retail_item_photos');
SELECT bms_grant_app('retail_item_photos', 'SELECT, INSERT, UPDATE, DELETE');
