-- V162: an advance kept on a phone with no network can be repaid there before it is sent (issue #1055, ADR-154).
--
-- As for a category, unit, party, supplier or customer (V161, ADR-153), the phone gives a new advance a temporary id of its
-- own (client_ref, a random UUID). A repayment of that advance kept on the phone names the temporary id in its route, and
-- the phone sends it after the advance, in the order made. When the advance arrives the server makes it as always and
-- keeps one row in retail_new_record_refs with the kind 'advance'; the repayment route replaces a temporary id by the
-- advance before anything else.
--
-- Expand only, safe on a populated database: the CHECK on the kind is widened by one value, nothing else changes and no row
-- is rewritten. No permission is added.

ALTER TABLE retail_new_record_refs DROP CONSTRAINT retail_new_record_refs_kind_check;
ALTER TABLE retail_new_record_refs
    ADD CONSTRAINT retail_new_record_refs_kind_check
        CHECK (kind IN ('category', 'unit', 'cash_party', 'supplier', 'customer', 'advance'));
