package com.rincoltech.bms.lending.watch.internal;

import java.sql.Date;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * The stored weekly note (table {@code lending_watch_notes}, V180): one row per business and week over every branch,
 * inserted once; only a row whose reason says the provider turned the call down is ever replaced (V191). It holds the lines our checks kept, with codes such as {@code Officer A} and never a name, and what each
 * code stands for as a token, so a name is read when the note is shown and nothing personal is stored here.
 */
@Repository
class WatchNotes {

    /** A stored note. {@code source} is {@code model} or {@code facts}; {@code reason} says why a facts row has no lines. */
    record Note(
            LocalDate weekOf,
            String source,
            String reason,
            List<WatchWriter.Line> lines,
            Map<String, String> codes,
            Instant generatedAt) {}

    /**
     * The edition of the instructions, the answer's schema and the check (issue #1371, ADR-211). Raise it in the change that
     * mends any of them: this week's note, if an earlier edition refused its answer, is then made again, once.
     */
    static final int EDITION = 2;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcClient jdbc;

    WatchNotes(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Whether the week is settled; a row stored because the provider turned the call down (issue #1363) does not settle it. */
    @Transactional(readOnly = true)
    boolean exists(LocalDate weekOf) {
        return jdbc.sql("""
            SELECT count(*) FROM lending_watch_notes
             WHERE tenant_id = current_setting('app.tenant_id')::uuid AND week_of = ?
               AND coalesce(reason, '') NOT IN ('bad_request', 'auth_error')
               AND NOT (coalesce(reason, '') = 'validation' AND edition < ?)
            """)
                        .params(Date.valueOf(weekOf), EDITION)
                        .query(Long.class)
                        .single()
                > 0;
    }

    @Transactional(readOnly = true)
    Optional<Note> find(LocalDate weekOf) {
        return jdbc.sql("""
            SELECT week_of, source, reason, lines, codes, generated_at FROM lending_watch_notes
             WHERE tenant_id = current_setting('app.tenant_id')::uuid AND week_of = ?
            """)
                .param(Date.valueOf(weekOf))
                .query((rs, n) -> new Note(
                        rs.getDate("week_of").toLocalDate(),
                        rs.getString("source"),
                        rs.getString("reason"),
                        JSON.readValue(rs.getString("lines"), new TypeReference<List<WatchWriter.Line>>() {}),
                        JSON.readValue(rs.getString("codes"), new TypeReference<Map<String, String>>() {}),
                        rs.getTimestamp("generated_at").toInstant()))
                .optional();
    }

    /** Inserts the week once; false when it was already there and settled. */
    @Transactional
    boolean insertOnce(
            LocalDate weekOf,
            String source,
            String reason,
            List<WatchWriter.Line> lines,
            Map<String, String> codes,
            Instant generatedAt,
            UUID callId) {
        return jdbc.sql("""
            INSERT INTO lending_watch_notes
                (tenant_id, week_of, source, reason, lines, codes, generated_at, call_id, edition)
            VALUES (current_setting('app.tenant_id')::uuid, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?, ?)
            ON CONFLICT (tenant_id, week_of) DO UPDATE
               SET source = EXCLUDED.source, reason = EXCLUDED.reason, lines = EXCLUDED.lines, codes = EXCLUDED.codes,
                   generated_at = EXCLUDED.generated_at, call_id = EXCLUDED.call_id, edition = EXCLUDED.edition
             WHERE lending_watch_notes.reason IN ('bad_request', 'auth_error')
                OR (lending_watch_notes.reason = 'validation' AND lending_watch_notes.edition < EXCLUDED.edition
                    AND EXCLUDED.call_id IS NOT NULL)
            """)
                        .param(Date.valueOf(weekOf))
                        .param(source)
                        .param(reason)
                        .param(JSON.writeValueAsString(lines))
                        .param(JSON.writeValueAsString(codes))
                        .param(Timestamp.from(generatedAt))
                        .param(callId)
                        .param(EDITION)
                        .update()
                == 1;
    }
}
