package com.rincoltech.bms.retail.catalogue.internal;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * SQL of the photo lists (issue #1196, ADR-184): {@code retail_item_photos}, the ordered photos of a product or of an
 * item with sizes and colours. Row-level security supplies the tenant predicate (ADR-003); every statement here names
 * the bound tenant too, so a statement run under a role that bypasses the policy still reaches only the bound business.
 */
@Repository
class PhotoListRepository {

    /** Whose list it is: the column of {@code retail_item_photos} that names it. Never built from input. */
    enum Owner {
        PRODUCT("product_id"),
        FAMILY("family_id");

        final String column;

        Owner(String column) {
            this.column = column;
        }
    }

    /** One photo of a list, in its place. */
    record Row(UUID documentId, String colour, int position) {}

    private static final String TENANT = "tenant_id = current_setting('app.tenant_id')::uuid";

    private final JdbcClient jdbc;

    PhotoListRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The list in its order: the first is the main photo. */
    List<Row> list(Owner owner, UUID ownerId) {
        return jdbc.sql("SELECT document_id, colour, position FROM retail_item_photos WHERE " + TENANT + " AND "
                        + owner.column + " = ? ORDER BY position, id")
                .param(ownerId)
                .query((rs, n) ->
                        new Row(rs.getObject("document_id", UUID.class), rs.getString("colour"), rs.getInt("position")))
                .list();
    }

    void insert(Owner owner, UUID ownerId, UUID documentId, int position, String colour, UUID by) {
        jdbc.sql("INSERT INTO retail_item_photos (id, tenant_id, " + owner.column
                        + ", document_id, position, colour, created_by)"
                        + " VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?)")
                .params(UUID.randomUUID(), ownerId, documentId, position, colour, by)
                .update();
    }

    /** Takes a photo off the list; the document itself is kept, as every document is. False when it was not on it. */
    boolean delete(Owner owner, UUID ownerId, UUID documentId) {
        return jdbc.sql("DELETE FROM retail_item_photos WHERE " + TENANT + " AND " + owner.column
                                + " = ? AND document_id = ?")
                        .params(ownerId, documentId)
                        .update()
                > 0;
    }

    void setPosition(Owner owner, UUID ownerId, UUID documentId, int position) {
        jdbc.sql("UPDATE retail_item_photos SET position = ? WHERE " + TENANT + " AND " + owner.column
                        + " = ? AND document_id = ?")
                .params(position, ownerId, documentId)
                .update();
    }

    /**
     * Issue #1196 review: the photos of a colour follow a rename of that colour, in the caller's transaction, once no
     * size of the item still has the old colour (case ignored); a colour taken off its last size leaves its photos of
     * the whole item ({@code colour} null). Answers the photos moved.
     */
    int followColour(UUID familyId, String from, String to) {
        return jdbc.sql("""
                        UPDATE retail_item_photos SET colour = CAST(:to AS text)
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND family_id = :family
                           AND lower(colour) = lower(:from)
                           AND NOT EXISTS (SELECT 1 FROM retail_products p
                                            WHERE p.tenant_id = current_setting('app.tenant_id')::uuid
                                              AND p.family_id = :family AND lower(p.variant_colour) = lower(:from))
                        """)
                .param("to", to, java.sql.Types.VARCHAR)
                .param("family", familyId)
                .param("from", from)
                .update();
    }

    /** The colours of an item's sizes, each once, in the spelling its sizes use. */
    List<String> familyColours(UUID familyId) {
        return jdbc.sql("""
                        SELECT variant_colour FROM retail_products
                         WHERE tenant_id = current_setting('app.tenant_id')::uuid AND family_id = ?
                           AND variant_colour IS NOT NULL
                         GROUP BY variant_colour ORDER BY min(variant_sort), variant_colour
                        """).param(familyId).query(String.class).list();
    }
}
