package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.lending.insights.internal.Positions.Rewritten;
import java.sql.Date;
import java.time.Duration;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Puts right the stored nights of loans whose past was changed (issue #1443, ADR-222). The database marks a loan, from a day, in the
 * transaction that records a payment, a reversal, a waiver, a write-off, a renewal or a bring-in with an earlier date; here the
 * marked nights are worked out again, one business at a time, each batch in a transaction of its own that takes its marks away. A
 * batch that fails leaves its marks, and one run twice changes nothing.
 */
@Service
class SnapshotRewriter {

    private static final Logger log = LoggerFactory.getLogger(SnapshotRewriter.class);

    /** Nights of loans worked out in one transaction; a single loan with more is taken whole. */
    static final int NIGHTS = 15_000;

    /** Marked loans looked at to fill a batch. */
    static final int LOANS = 2_000;

    /** How long one business may take in a run, so that a large book does not keep the others waiting. */
    static final Duration TURN = Duration.ofMinutes(2);

    private final JdbcClient jdbc;
    private final Positions positions;
    private final TenantJobs tenants;
    private final TransactionTemplate tx;
    private final boolean wholeBooks;

    SnapshotRewriter(
            JdbcClient jdbc,
            Positions positions,
            TenantJobs tenants,
            PlatformTransactionManager transactions,
            @Value("${bms.lending.snapshots.rewrite-all:false}") boolean wholeBooks) {
        this.jdbc = jdbc;
        this.positions = positions;
        this.tenants = tenants;
        this.tx = new TransactionTemplate(transactions);
        this.wholeBooks = wholeBooks;
    }

    /** One round over every lender with something marked. A business that fails is logged and does not stop the others. */
    void run(String job) {
        List<UUID> due = new ArrayList<>();
        RuntimeException failed = null;
        try {
            tenants.forEachActiveTenantWithModule(job, "lending", id -> {
                if (wholeBooks) {
                    markWholeBook();
                }
                if (marked()) {
                    due.add(id);
                }
            });
        } catch (RuntimeException e) {
            // Thrown after every business was asked, and logged there: those that were found are still worked through.
            failed = e;
        }
        for (UUID id : due) {
            try {
                tenants.callAs(id, () -> work(TURN));
            } catch (RuntimeException e) {
                log.error("{} failed for tenant {}", job, id, e);
                failed = e;
            }
        }
        if (failed != null) {
            throw failed;
        }
    }

    private boolean marked() {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM lending_snapshot_marks)")
                .query(Boolean.class)
                .single();
    }

    /** Marks every loan of the business that was ever paid out, once: a business that has its row is left alone. */
    void markWholeBook() {
        int begun = jdbc.sql("""
                        INSERT INTO lending_snapshot_rewrites (tenant_id) VALUES (current_setting('app.tenant_id')::uuid)
                        ON CONFLICT DO NOTHING
                        """).update();
        if (begun == 1) {
            int marks = jdbc.sql("""
                            INSERT INTO lending_snapshot_marks (tenant_id, loan_id, from_date, whole_book)
                            SELECT tenant_id, id, disbursed_on, true FROM lending_loans WHERE disbursed_on IS NOT NULL
                             ORDER BY disbursed_on, id
                            """).update();
            if (marks == 0) {
                // No loan was ever paid out: there is nothing to come back for.
                finishWholeBook();
            }
        }
    }

    /** Batches for the bound tenant until nothing is marked, its turn is over, or the nightly job is writing. */
    int work(Duration turn) {
        long end = System.nanoTime() + turn.toNanos();
        int batches = 0;
        while (Boolean.TRUE.equals(tx.execute(s -> batch()))) {
            batches++;
            if (System.nanoTime() > end) {
                break;
            }
        }
        return batches;
    }

    private record Marked(UUID loan, LocalDate from, UUID[] ids, boolean whole) {}

    /** @return whether there was something to do, so that there may be more */
    private boolean batch() {
        if (!positions.lockNights(false)) {
            return false;
        }
        // After the lock, so that a night the job has just written is seen. A payment recorded while this runs leaves a
        // mark of its own, which stays: only the marks read here are taken away.
        Date stored = jdbc.sql("SELECT max(business_date) FROM lending_loan_daily_snapshots")
                .query((rs, n) -> new Date[] {rs.getDate(1)})
                .single()[0];
        List<Marked> found = jdbc.sql("""
                        SELECT loan_id, min(from_date) AS since, array_agg(id) AS ids, bool_or(whole_book) AS whole
                          FROM lending_snapshot_marks GROUP BY loan_id ORDER BY bool_and(whole_book), min(created_at), loan_id LIMIT ?
                        """)
                .param(LOANS)
                .query((rs, n) -> new Marked(
                        rs.getObject("loan_id", UUID.class),
                        rs.getDate("since").toLocalDate(),
                        (UUID[]) rs.getArray("ids").getArray(),
                        rs.getBoolean("whole")))
                .list();
        if (found.isEmpty()) {
            finishWholeBook();
            return false;
        }
        List<Marked> taken = new ArrayList<>();
        long nights = 0;
        for (Marked m : found) {
            long of = stored == null ? 0 : Math.max(0, ChronoUnit.DAYS.between(m.from(), stored.toLocalDate()) + 1);
            // The two kinds are never mixed, so that the report counts the one rewrite alone.
            if (!taken.isEmpty()
                    && (nights + of > NIGHTS || m.whole() != taken.getFirst().whole())) {
                break;
            }
            taken.add(m);
            nights += of;
        }
        Rewritten did = nights == 0
                ? new Rewritten(0, 0, 0, 0)
                : positions.rewrite(
                        taken.stream().map(Marked::loan).toList(),
                        taken.stream().map(Marked::from).toList(),
                        stored.toLocalDate());
        jdbc.sql("DELETE FROM lending_snapshot_marks WHERE id = ANY (?)")
                .param(taken.stream().flatMap(m -> Arrays.stream(m.ids())).toArray(UUID[]::new))
                .update();
        if (taken.getFirst().whole()) {
            jdbc.sql("""
                            UPDATE lending_snapshot_rewrites SET loans = loans + ?, rows_checked = rows_checked + ?,
                                rows_changed = rows_changed + ?, rows_added = rows_added + ?, rows_removed = rows_removed + ?
                             WHERE finished_at IS NULL
                            """)
                    .params(taken.size(), did.checked(), did.changed(), did.added(), did.removed())
                    .update();
        }
        if (did.changed() + did.added() + did.removed() > 0) {
            log.info(
                    "stored nights put right: loans={} checked={} changed={} added={} removed={}",
                    taken.size(),
                    did.checked(),
                    did.changed(),
                    did.added(),
                    did.removed());
        }
        return true;
    }

    private void finishWholeBook() {
        jdbc.sql("""
                        UPDATE lending_snapshot_rewrites SET finished_at = now() WHERE finished_at IS NULL
                        RETURNING loans, rows_checked, rows_changed, rows_added, rows_removed
                        """)
                .query((rs, n) -> {
                    log.info(
                            "stored nights of the whole book rewritten: loans={} checked={} changed={} added={} removed={}",
                            rs.getLong(1),
                            rs.getLong(2),
                            rs.getLong(3),
                            rs.getLong(4),
                            rs.getLong(5));
                    return 0;
                })
                .list();
    }
}
