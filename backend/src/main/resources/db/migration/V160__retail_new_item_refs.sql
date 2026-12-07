-- V160: an item added on a phone with no network (issue #1055, ADR-151).
--
-- The phone makes the new item a temporary id of its own (client_ref, a random UUID) and shows it at once in its
-- lists and pickers. The sales and deliveries made offline that use the item carry that temporary id, and the phone
-- sends them after the item, in the order they were made. When the item arrives, the server makes it as always (its
-- own id, the category's next code, the name rules) and keeps one row here: the temporary id and the item it became.
-- A sale or a delivery that names the temporary id is then recorded against the real item, and the item sent again
-- under the same temporary id (a lost answer, a reload) answers the item already made, never a second one.
--
-- Expand only, safe on a populated database: one new table, nothing existing is changed. No permission is added: a
-- row is written only by POST /retail/products under retail.catalogue.manage, as before (Quick add sends no
-- temporary id yet; a later slice of issue #1055 adds it).

CREATE TABLE retail_new_item_refs (
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    client_ref uuid        NOT NULL,
    product_id uuid        NOT NULL,
    created_by uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, client_ref),
    FOREIGN KEY (tenant_id, product_id) REFERENCES retail_products (tenant_id, id)
);
SELECT bms_apply_tenant_rls('retail_new_item_refs');
-- Append only: a temporary id names one item for good.
SELECT bms_grant_app('retail_new_item_refs', 'SELECT, INSERT');
