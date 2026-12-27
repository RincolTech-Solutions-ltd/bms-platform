package com.rincoltech.bms.retail.catalogue;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Issue #1055 (ADR-153): the temporary id a phone gave a category, a unit, a beneficiary or advance party, a supplier or a
 * customer it added with no network, and the record it became, as ADR-151 does for a new item. The create route of each
 * record takes {@code client_ref}: it calls {@link #lock} first and answers the record already made when there is one, and
 * {@link #keep} in the transaction that makes it. Every route that names such a record calls {@link #resolve} before
 * anything else (the Idempotency-Key, the checks, the audit), so what was kept on the phone is recorded against the real
 * record and a retry under the same key is the same request. Rows are the business's, under row-level security: another
 * business's temporary id names nothing.
 */
public interface NewRecordRefs {

    /** The kinds of record a phone may add offline, each with the table of its records. */
    enum Kind {
        CATEGORY("category", "retail_categories"),
        UNIT("unit", "retail_units"),
        CASH_PARTY("cash_party", "retail_cash_parties"),
        SUPPLIER("supplier", "retail_suppliers"),
        CUSTOMER("customer", "retail_customers"),
        /** An advance kept on the phone, repaid there before it was sent (issue #1055, ADR-154). */
        ADVANCE("advance", "retail_advances"),
        /** The list Wholesale, made on the phone with its first wholesale price (issue #1613, ADR-243). */
        PRICE_LIST("price_list", "retail_price_lists");

        private final String code;
        private final String table;

        Kind(String code, String table) {
            this.code = code;
            this.table = table;
        }

        /** The kind as stored. */
        public String code() {
            return code;
        }

        /** The table of its records: an id that is a record there is never read as a temporary id. */
        public String table() {
            return table;
        }
    }

    /** The OpenAPI description of {@code client_ref} on each create route. */
    String CLIENT_REF_DOC =
            "Issue #1055 (ADR-153): the temporary id the phone gave this record, added with no network. The"
                    + " record is made once under it: sent again, the record already made is answered (200 with"
                    + " Idempotent-Replayed). An entry kept on the phone that names it is recorded against this record";

    /** The refusal of a temporary id that is a record's own id, or another kind's temporary id. */
    String CLIENT_REF_TAKEN = "client_ref_taken";

    /**
     * Holds a lock on the temporary id until the transaction ends, so two sends of one new record at once make it once, and
     * answers the record it already became, or empty. A temporary id that is a record's own id, or the temporary id of
     * another kind of record, is refused with 422 {@link #CLIENT_REF_TAKEN}.
     */
    Optional<UUID> lock(Kind kind, UUID clientRef);

    /** Keeps the temporary id and the record it became, in the transaction that made the record. */
    void keep(Kind kind, UUID clientRef, UUID recordId);

    /**
     * Each temporary id of {@code kind} among {@code ids} mapped to the record it became; any other id is left out. An id
     * that is a record of that kind is never read as a temporary id: the record wins.
     */
    Map<UUID, UUID> resolve(Kind kind, Collection<UUID> ids);

    /** The id to record: the record a temporary id of {@code kind} became, or the id as sent (null stays null). */
    default UUID resolved(Kind kind, UUID id) {
        return id == null ? null : resolve(kind, java.util.List.of(id)).getOrDefault(id, id);
    }
}
