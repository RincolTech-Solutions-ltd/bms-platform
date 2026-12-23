package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.internal.AiCallLog.Windows;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * {@code ai_questions} and the daily allowance over it (migration V195, ADR-220). A question is written before its first call
 * holding the most it can use, under one lock, so two at once never both take the last of the day; it is settled at its end.
 */
@Component
class AssistantQuestionLog {

    /** Of its own, not the call log's: a question waits for no other use of the assistant. */
    private static final long RESERVE_LOCK = 7_220_000_002L;

    private final JdbcClient jdbc;
    private final TransactionTemplate writes;
    private final TransactionTemplate reads;

    AssistantQuestionLog(JdbcClient jdbc, PlatformTransactionManager transactions) {
        this.jdbc = jdbc;
        this.writes = new TransactionTemplate(transactions);
        this.writes.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.reads = new TransactionTemplate(transactions);
        this.reads.setReadOnly(true);
    }

    /** @param asked questions that count: one that failed for a fault of ours or the provider's does not */
    record Used(int asked, long tokens, long costMicro) {}

    record Limits(int questions, long tokens, long costMicro, long platformTokens, long platformCostMicro) {}

    private Used today(Windows w) {
        return jdbc.sql("""
                        SELECT count(*) FILTER (WHERE outcome <> 'failed') AS asked,
                               coalesce(sum(tokens), 0)::bigint AS tokens, coalesce(sum(cost_micro), 0)::bigint AS cost
                          FROM ai_questions WHERE asked_at >= ? AND asked_at < ?
                        """)
                .params(Timestamp.from(w.tenantFrom()), Timestamp.from(w.tenantTo()))
                .query((rs, n) -> new Used(rs.getInt("asked"), rs.getLong("tokens"), rs.getLong("cost")))
                .single();
    }

    /**
     * Whether everything in this business is made up: the owner of the database marked it so ({@code tenants.made_up}), or it is the
     * demo shop. No route and no setting of the application can write either mark.
     */
    boolean madeUp(UUID tenantId) {
        return Boolean.TRUE.equals(reads.execute(s -> jdbc.sql("SELECT made_up OR is_demo FROM tenants WHERE id = ?")
                .param(tenantId)
                .query(Boolean.class)
                .optional()
                .orElse(false)));
    }

    Used usedToday(Windows w) {
        return reads.execute(s -> today(w));
    }

    /** Writes the question holding {@code tokens} and {@code costMicro}; false when the day has no room for it. */
    boolean reserve(
            UUID id,
            UUID userId,
            String model,
            String currency,
            Instant now,
            Windows w,
            Limits limits,
            long tokens,
            long costMicro) {
        return Boolean.TRUE.equals(writes.execute(s -> {
            jdbc.sql("SELECT pg_advisory_xact_lock(?)")
                    .param(RESERVE_LOCK)
                    .query()
                    .listOfRows();
            Used used = today(w);
            long[] all = jdbc.sql("SELECT tokens, cost_micro FROM ai_questions_platform_usage(?, ?)")
                    .params(Timestamp.from(w.platformFrom()), Timestamp.from(w.platformTo()))
                    .query((rs, n) -> new long[] {rs.getLong("tokens"), rs.getLong("cost_micro")})
                    .single();
            if (used.asked() >= limits.questions()
                    || used.tokens() + tokens > limits.tokens()
                    || used.costMicro() + costMicro > limits.costMicro()
                    || all[0] + tokens > limits.platformTokens()
                    || all[1] + costMicro > limits.platformCostMicro()) {
                return false;
            }
            jdbc.sql("""
                            INSERT INTO ai_questions (id, tenant_id, user_id, asked_at, model, tokens, cost_micro, cost_currency)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?)
                            """)
                    .params(id, userId, Timestamp.from(now), model, (int) tokens, costMicro, currency)
                    .update();
            return true;
        }));
    }

    void close(
            UUID id,
            Instant now,
            String outcome,
            String reason,
            int turns,
            List<String> lookups,
            List<String> said,
            long tokens,
            long costMicro,
            long latencyMs) {
        writes.executeWithoutResult(s -> jdbc.sql("""
                        UPDATE ai_questions
                           SET finished_at = ?, outcome = ?, reason = ?, turns = ?, lookups = string_to_array(?, ','),
                               said = string_to_array(?, ','), tokens = ?, cost_micro = ?, latency_ms = ?
                         WHERE id = ? AND outcome = 'pending'
                        """)
                .params(
                        Timestamp.from(now),
                        outcome,
                        reason,
                        (short) turns,
                        String.join(",", lookups),
                        String.join(",", said),
                        (int) Math.min(Integer.MAX_VALUE, tokens),
                        costMicro,
                        (int) Math.min(Integer.MAX_VALUE, latencyMs),
                        id)
                .update());
    }

    boolean wrong(UUID id, UUID userId, Instant now) {
        Integer rows = writes.execute(s -> jdbc.sql(
                        "UPDATE ai_questions SET wrong_at = ? WHERE id = ? AND user_id = ? AND outcome <> 'pending'")
                .params(Timestamp.from(now), id, userId)
                .update());
        return rows != null && rows == 1;
    }

    int housekeeping() {
        Integer deleted = jdbc.sql("SELECT ai_questions_housekeeping()")
                .query(Integer.class)
                .single();
        return deleted == null ? 0 : deleted;
    }
}
