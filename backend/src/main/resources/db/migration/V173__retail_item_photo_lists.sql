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
    UNIQUE (tenant_id, document_id),
    FOREIGN KEY (tenant_id, product_id) REFERENCES retail_products (tenant_id, id),
    FOREIGN KEY (tenant_id, family_id) REFERENCES retail_product_families (tenant_id, id),
    FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id),
    -- A photo is of a product or of an item with sizes, never both, never neither.
    CHECK ((product_id IS NULL) <> (family_id IS NULL)),
    -- Only a photo of an item with sizes names a colour.
    CHECK (colour IS NULL OR family_id IS NOT NULL)
);
CREATE INDEX retail_item_photos_product ON retail_item_photos (tenant_id, product_id, position) WHERE product_id IS NOT NULL;
CREATE INDEX retail_item_photos_family ON retail_item_photos (tenant_id, family_id, colour, position) WHERE family_id IS NOT NULL;

-- Each photo of today becomes the first (main) photo of its list. The table is still without row-level security here, and the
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
 WHERE p.photo_document_id IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO retail_item_photos (id, tenant_id, family_id, document_id, position)
SELECT gen_random_uuid(), f.tenant_id, f.id, f.photo_document_id, 0
  FROM retail_product_families f
 WHERE f.photo_document_id IS NOT NULL
ON CONFLICT DO NOTHING;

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
