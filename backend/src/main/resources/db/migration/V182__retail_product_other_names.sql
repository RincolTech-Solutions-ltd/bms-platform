-- V182: other names an item is known by, to search by (issue #1286, ADR-201; FR-RET-134). A shop may call a part by a
-- local-language name or a shop nickname that is not the item's name ("Chain adjuster" asked for by another name), so the
-- seller typing that name at Sell or in Stock finds nothing. An item carries a few such names; the searches match them,
-- ranked after the item's own name. Above every open claim; renumbered at merge time if another migration merges first.
--
-- Expand only, safe on a populated database: one new table, nothing altered, dropped or renamed. A running instance of the
-- previous build neither reads nor writes it, and an item with no row here searches exactly as before.
--
-- One row per name, as the barcodes of V87: a table and not an array column, so the search reaches the names through the
-- foreign key with the uncorrelated subquery of ADR-039 (evaluated once per statement) and a name is a value the database
-- can keep unique. name_key is the folded name (bms_fold of V40, the fold the searches use), so "Ekyuma" and "ekyuma" are
-- one name on an item. The application stores a name in the item display style, keeps at most five per item
-- (CatalogueService.MAX_OTHER_NAMES) and refuses one that equals the item's own name; the checks below keep the shapes
-- honest. A name may sit on two items: two parts may share a local name, and the search then finds both.

CREATE TABLE retail_product_names (
    id         uuid         NOT NULL PRIMARY KEY,
    tenant_id  uuid         NOT NULL REFERENCES tenants (id),
    created_at timestamptz  NOT NULL DEFAULT now(),
    created_by uuid,
    product_id uuid         NOT NULL,
    name       varchar(120) NOT NULL CHECK (name = btrim(name) AND name <> ''),
    name_key   text         GENERATED ALWAYS AS (public.bms_fold(name)) STORED,
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, product_id) REFERENCES retail_products (tenant_id, id)
);
CREATE UNIQUE INDEX retail_product_names_key ON retail_product_names (tenant_id, product_id, name_key);
SELECT bms_apply_tenant_rls('retail_product_names');
SELECT bms_grant_app('retail_product_names', 'SELECT, INSERT, DELETE');
