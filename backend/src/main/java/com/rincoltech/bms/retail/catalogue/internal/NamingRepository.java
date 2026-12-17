package com.rincoltech.bms.retail.catalogue.internal;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * SQL of the naming suggestions and Tidy my names (issue #1207, ADR-186). Row-level security supplies the tenant
 * predicate (ADR-003); every insert takes the tenant from {@code app.tenant_id}.
 */
@Repository
class NamingRepository {

    /** How long a checked AI answer is read again. */
    static final int ANSWER_DAYS = 30;

    private final JdbcClient jdbc;

    NamingRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** An item of its own (no sizes or colours), the only kind Tidy my names renames in slice 1. */
    record Item(UUID id, String name, int version, UUID categoryId, String category) {}

    /** The active items that are not sizes or colours of another, by name, at most {@code limit}. */
    List<Item> plainItems(int limit) {
        return jdbc.sql("""
            SELECT p.id, p.description, p.version, p.category_id, c.name AS category
              FROM retail_products p
              JOIN retail_categories c ON c.id = p.category_id
             WHERE p.active AND p.family_id IS NULL
             ORDER BY lower(p.description), p.id
             LIMIT ?
            """)
                .param(limit)
                .query((rs, n) -> new Item(
                        rs.getObject("id", UUID.class),
                        rs.getString("description"),
                        rs.getInt("version"),
                        rs.getObject("category_id", UUID.class),
                        rs.getString("category")))
                .list();
    }

    /** The names of the newest active items, to tell the model what the business sells. */
    List<String> itemNames(int limit) {
        return jdbc.sql("SELECT description FROM retail_products WHERE active ORDER BY created_at DESC, id LIMIT ?")
                .param(limit)
                .query(String.class)
                .list();
    }

    Optional<String> answer(String hash) {
        return jdbc.sql("""
            SELECT answer::text FROM retail_naming_answers
             WHERE request_hash = ? AND created_at > now() - make_interval(days => ?)
            """).params(hash, ANSWER_DAYS).query(String.class).optional();
    }

    /**
     * Keeps a checked answer. A second writer of the same question keeps the first; an expired row of the same
     * question that the nightly job has not deleted yet is replaced, so the question is kept again.
     */
    void keep(String hash, String kind, String answerJson) {
        jdbc.sql("""
                        INSERT INTO retail_naming_answers (tenant_id, request_hash, kind, answer)
                        VALUES (current_setting('app.tenant_id')::uuid, ?, ?, CAST(? AS jsonb))
                        ON CONFLICT (tenant_id, request_hash) DO UPDATE
                           SET kind = EXCLUDED.kind, answer = EXCLUDED.answer, created_at = now()
                         WHERE retail_naming_answers.created_at <= now() - make_interval(days => ?)
                        """).params(hash, kind, answerJson, ANSWER_DAYS).update();
    }

    /** The minimum profit set a category uses (V163), or null for the general bands. */
    UUID bandSet(UUID categoryId) {
        return jdbc.sql("SELECT band_set_id FROM retail_profit_band_set_categories WHERE category_id = ?")
                .param(categoryId)
                .query(UUID.class)
                .optional()
                .orElse(null);
    }

    /** The nightly retention for every business at once (V174, a definer function): answers past 30 days. */
    int purge() {
        Integer deleted = jdbc.sql("SELECT retail_naming_answers_purge()")
                .query(Integer.class)
                .single();
        return deleted == null ? 0 : deleted;
    }

    /** The category row locked to the end of the transaction, with its version; empty for another business's id. */
    Optional<Integer> lockCategory(UUID id) {
        return jdbc.sql("SELECT version FROM retail_categories WHERE id = ? FOR UPDATE")
                .param(id)
                .query(Integer.class)
                .optional();
    }

    /** Moves every item of a category, sizes and colours too, and returns the ids of the items moved. */
    List<UUID> moveItems(UUID from, UUID into) {
        jdbc.sql("""
            UPDATE retail_product_families SET category_id = ?, updated_at = now(), version = version + 1
             WHERE category_id = ?
            """).params(into, from).update();
        return jdbc.sql("""
            UPDATE retail_products SET category_id = ?, updated_at = now(), version = version + 1
             WHERE category_id = ?
            RETURNING id
            """).params(into, from).query(UUID.class).list();
    }

    /** Switches the merged category off and says where its items went; 0 when its version moved. */
    int markMerged(UUID from, UUID into, int expectedVersion) {
        return jdbc.sql("""
            UPDATE retail_categories
               SET active = false, merged_into_id = ?, updated_at = now(), version = version + 1
             WHERE id = ? AND version = ?
            """).params(into, from, expectedVersion).update();
    }
}
