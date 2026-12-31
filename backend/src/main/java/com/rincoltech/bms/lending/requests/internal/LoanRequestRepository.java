package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Blocked;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Version;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** The tables of V209. Every statement runs with the tenant bound, the public ones as well, so row-level security holds. */
@Repository
class LoanRequestRepository {

    /** A stored request with the names beside it. */
    record Row(
            UUID id,
            String status,
            String fullName,
            String phone,
            long amountMinor,
            String currency,
            String purposeCategory,
            String purposeText,
            int termCount,
            String termUnit,
            int timesSent,
            Instant firstSentAt,
            Instant lastSentAt,
            Instant decidedAt,
            String decidedByName,
            UUID loanId,
            String loanNo) {}

    /** What the customer says, all but the number. */
    record Details(
            String fullName,
            long amountMinor,
            String currency,
            String purposeCategory,
            String purposeText,
            int termCount,
            String termUnit) {}

    enum Outcome {
        NEW,
        /** The open request says something else now. */
        CHANGED,
        SAME
    }

    record Stored(Outcome outcome, UUID id) {}

    private record Open(UUID id, UUID lastKey, Details details) {}

    /** Versions kept beside the first one. */
    static final int LATER_VERSIONS = 4;

    private static final String ROW = """
            SELECT r.*, u.full_name AS decided_by_name, l.loan_no
              FROM lending_loan_requests r
              LEFT JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.decided_by
              LEFT JOIN lending_loans l ON l.tenant_id = r.tenant_id AND l.id = r.loan_id
            """;

    private final JdbcClient jdbc;

    LoanRequestRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    // ---- The link ----------------------------------------------------------------------------------

    boolean open() {
        return jdbc.sql("SELECT is_open FROM lending_loan_request_settings")
                .query(Boolean.class)
                .optional()
                .orElse(false);
    }

    /** The business can be written to: not suspended, ended or closing (the public GET is not stopped for those). */
    boolean businessActive(String slug) {
        return jdbc.sql("SELECT status = 'active' FROM app_resolve_tenant_status(?)")
                .param(slug)
                .query(Boolean.class)
                .optional()
                .orElse(false);
    }

    void setOpen(boolean open, UUID by, Instant at) {
        jdbc.sql("""
                        INSERT INTO lending_loan_request_settings (tenant_id, is_open, changed_by, changed_at)
                        VALUES (current_setting('app.tenant_id')::uuid, ?, ?, ?)
                        ON CONFLICT (tenant_id) DO UPDATE
                           SET is_open = excluded.is_open, changed_by = excluded.changed_by, changed_at = excluded.changed_at
                        """).params(open, by, Timestamp.from(at)).update();
    }

    // ---- What customers send -------------------------------------------------------------------------

    long firstSentSince(Instant since) {
        return jdbc.sql("SELECT count(*) FROM lending_loan_requests WHERE first_sent_at > ?")
                .param(Timestamp.from(since))
                .query(Long.class)
                .single();
    }

    /** This very request came before, whatever became of it since. */
    boolean cameBefore(String phone, UUID key) {
        return jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM lending_loan_requests r
                                        WHERE r.phone_e164 = ?
                                          AND (r.last_key = ?
                                               OR EXISTS (SELECT 1 FROM lending_loan_request_versions v
                                                           WHERE v.tenant_id = r.tenant_id AND v.request_id = r.id AND v.request_key = ?)))
                        """).params(phone, key, key).query(Boolean.class).single();
    }

    /** Stores a request, or puts its details over those of the number's open one, which keeps what it said before. */
    Stored store(Details d, String phone, UUID key, Instant at) {
        for (int i = 0; i < 3; i++) {
            Optional<Open> open = lockOpen(phone);
            if (open.isPresent()) {
                return change(open.get(), d, key, at);
            }
            Optional<UUID> made = insert(d, phone, key, at);
            if (made.isPresent()) {
                return new Stored(Outcome.NEW, made.get());
            }
            // Another request of the number was stored between the two statements: it is the open one now.
        }
        throw new IllegalStateException("the open request of a number changed three times in a moment");
    }

    private Optional<Open> lockOpen(String phone) {
        return jdbc.sql("SELECT * FROM lending_loan_requests WHERE phone_e164 = ? AND status = 'new' FOR UPDATE")
                .param(phone)
                .query((rs, n) ->
                        new Open(rs.getObject("id", UUID.class), rs.getObject("last_key", UUID.class), details(rs)))
                .optional();
    }

    private Optional<UUID> insert(Details d, String phone, UUID key, Instant at) {
        return jdbc.sql("""
                        INSERT INTO lending_loan_requests (id, tenant_id, full_name, phone_e164, amount_minor, currency,
                            purpose_category, purpose_text, term_count, term_unit, last_key, first_sent_at, last_sent_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT (tenant_id, phone_e164) WHERE status = 'new' DO NOTHING
                        RETURNING id
                        """)
                .params(
                        UUID.randomUUID(),
                        d.fullName(),
                        phone,
                        d.amountMinor(),
                        d.currency(),
                        d.purposeCategory(),
                        d.purposeText(),
                        d.termCount(),
                        d.termUnit(),
                        key,
                        Timestamp.from(at),
                        Timestamp.from(at))
                .query(UUID.class)
                .optional();
    }

    private Stored change(Open open, Details d, UUID key, Instant at) {
        if (open.lastKey().equals(key)) {
            return new Stored(Outcome.SAME, open.id());
        }
        boolean changed = !open.details().equals(d);
        if (changed) {
            keepVersion(open.id());
        }
        jdbc.sql("""
                        UPDATE lending_loan_requests
                           SET full_name = ?, amount_minor = ?, currency = ?, purpose_category = ?, purpose_text = ?, term_count = ?,
                               term_unit = ?, last_key = ?, last_sent_at = ?, times_sent = times_sent + 1
                         WHERE id = ?
                        """)
                .params(
                        d.fullName(),
                        d.amountMinor(),
                        d.currency(),
                        d.purposeCategory(),
                        d.purposeText(),
                        d.termCount(),
                        d.termUnit(),
                        key,
                        Timestamp.from(at),
                        open.id())
                .update();
        return new Stored(changed ? Outcome.CHANGED : Outcome.SAME, open.id());
    }

    /** Keeps what the request says now, and of all it said the first and the last {@link #LATER_VERSIONS}. */
    private void keepVersion(UUID id) {
        jdbc.sql("""
                        INSERT INTO lending_loan_request_versions (tenant_id, request_id, version_no, request_key, sent_at, full_name,
                            amount_minor, currency, purpose_category, purpose_text, term_count, term_unit)
                        SELECT tenant_id, id, times_sent, last_key, last_sent_at, full_name, amount_minor, currency, purpose_category,
                               purpose_text, term_count, term_unit
                          FROM lending_loan_requests WHERE id = ?
                        """).param(id).update();
        jdbc.sql("""
                        DELETE FROM lending_loan_request_versions
                         WHERE request_id = ?
                           AND version_no > (SELECT min(version_no) FROM lending_loan_request_versions WHERE request_id = ?)
                           AND version_no NOT IN (SELECT version_no FROM lending_loan_request_versions WHERE request_id = ?
                                                   ORDER BY version_no DESC LIMIT ?)
                        """).params(id, id, id, LATER_VERSIONS).update();
    }

    boolean blocked(String phone) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM lending_loan_request_blocks WHERE phone_e164 = ?)")
                .param(phone)
                .query(Boolean.class)
                .single();
    }

    // ---- Staff ---------------------------------------------------------------------------------------

    long waiting() {
        return jdbc.sql("SELECT count(*) FROM lending_loan_requests WHERE status = 'new'")
                .query(Long.class)
                .single();
    }

    /** The last sent first, {@code limit} at most, after the row of the cursor when there is one. */
    List<Row> page(String status, Cursor.Key after, int limit) {
        Timestamp at = after == null ? null : Timestamp.from(after.at());
        UUID id = after == null ? null : after.id();
        return jdbc.sql(ROW + """
                         WHERE r.status = ?
                           AND (CAST(? AS timestamptz) IS NULL
                                OR (r.last_sent_at, r.id) < (CAST(? AS timestamptz), CAST(? AS uuid)))
                         ORDER BY r.last_sent_at DESC, r.id DESC
                         LIMIT ?
                        """)
                .params(status, at, at, id, limit)
                .query(LoanRequestRepository::row)
                .list();
    }

    Optional<Row> find(UUID id) {
        return jdbc.sql(ROW + " WHERE r.id = ?")
                .param(id)
                .query(LoanRequestRepository::row)
                .optional();
    }

    /** What the request said before it was changed, the oldest first. */
    List<Version> versions(UUID id) {
        return jdbc.sql("SELECT * FROM lending_loan_request_versions WHERE request_id = ? ORDER BY version_no")
                .param(id)
                .query((rs, n) -> {
                    Details d = details(rs);
                    return new Version(
                            rs.getTimestamp("sent_at").toInstant(),
                            d.fullName(),
                            d.amountMinor(),
                            d.currency(),
                            d.purposeCategory(),
                            d.purposeText(),
                            d.termCount(),
                            d.termUnit());
                })
                .list();
    }

    /** Answers an open request; false when it is not open (any more). */
    boolean decide(UUID id, String status, UUID loanId, UUID by, Instant at) {
        return jdbc.sql("""
                        UPDATE lending_loan_requests SET status = ?, loan_id = ?, decided_by = ?, decided_at = ?
                         WHERE id = ? AND status = 'new'
                        """).params(status, loanId, by, Timestamp.from(at), id).update() == 1;
    }

    /** The id of the block, or empty when the number was blocked before. */
    Optional<UUID> block(String phone, UUID by, Instant at) {
        return jdbc.sql("""
                        INSERT INTO lending_loan_request_blocks (id, tenant_id, phone_e164, blocked_by, blocked_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?)
                        ON CONFLICT (tenant_id, phone_e164) DO NOTHING
                        RETURNING id
                        """)
                .params(UUID.randomUUID(), phone, by, Timestamp.from(at))
                .query(UUID.class)
                .optional();
    }

    List<Blocked> blocks() {
        return jdbc.sql("""
                        SELECT b.id, b.phone_e164, b.blocked_at, u.full_name
                          FROM lending_loan_request_blocks b
                          LEFT JOIN users u ON u.tenant_id = b.tenant_id AND u.id = b.blocked_by
                         ORDER BY b.blocked_at DESC, b.id
                        """)
                .query((rs, n) -> new Blocked(
                        rs.getObject(1, UUID.class),
                        rs.getString(2),
                        rs.getTimestamp(3).toInstant(),
                        rs.getString(4)))
                .list();
    }

    boolean unblock(UUID id) {
        return jdbc.sql("DELETE FROM lending_loan_request_blocks WHERE id = ?")
                        .param(id)
                        .update()
                == 1;
    }

    private static Details details(ResultSet rs) throws SQLException {
        return new Details(
                rs.getString("full_name"),
                rs.getLong("amount_minor"),
                rs.getString("currency"),
                rs.getString("purpose_category"),
                rs.getString("purpose_text"),
                rs.getInt("term_count"),
                rs.getString("term_unit"));
    }

    private static Row row(ResultSet rs, int n) throws SQLException {
        Timestamp decided = rs.getTimestamp("decided_at");
        return new Row(
                rs.getObject("id", UUID.class),
                rs.getString("status"),
                rs.getString("full_name"),
                rs.getString("phone_e164"),
                rs.getLong("amount_minor"),
                rs.getString("currency"),
                rs.getString("purpose_category"),
                rs.getString("purpose_text"),
                rs.getInt("term_count"),
                rs.getString("term_unit"),
                rs.getInt("times_sent"),
                rs.getTimestamp("first_sent_at").toInstant(),
                rs.getTimestamp("last_sent_at").toInstant(),
                decided == null ? null : decided.toInstant(),
                rs.getString("decided_by_name"),
                rs.getObject("loan_id", UUID.class),
                rs.getString("loan_no"));
    }
}
