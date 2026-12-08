-- V161: a category, unit, beneficiary, supplier or customer added on a phone with no network (issue #1055, ADR-153).
--
-- As for a new item (V160, ADR-151), the phone gives the new record a temporary id of its own (client_ref, a random UUID)
-- and shows it at once in its pickers. What is made offline after it (an item in that category, an expense to that
-- beneficiary, a delivery from that supplier, a sale to that customer) carries the temporary id, and the phone sends it
-- after the record, in the order made. When the record arrives the server makes it as always, under its own id and every
-- rule of an online add, and keeps one row here: the temporary id, the kind of record and the record it became. Each route
-- that names such a record replaces a temporary id by the record before anything else; the record sent again under the
-- same temporary id answers the record already made.
--
-- Expand only, safe on a populated database: one new table, nothing existing is changed. No permission is added: a row is
-- written only by the create route of its record, under that route's permission, as before.

CREATE TABLE retail_new_record_refs (
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    client_ref uuid        NOT NULL,
    kind       text        NOT NULL CHECK (kind IN ('category', 'unit', 'cash_party', 'supplier', 'customer')),
    record_id  uuid        NOT NULL,
    created_by uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, client_ref)
);
SELECT bms_apply_tenant_rls('retail_new_record_refs');
-- Append only: a temporary id names one record for good.
SELECT bms_grant_app('retail_new_record_refs', 'SELECT, INSERT');
