package com.rincoltech.bms.core.imports;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.imports.ImportRuns.CommitOutcome;
import com.rincoltech.bms.core.imports.ImportRuns.Run;
import com.rincoltech.bms.core.imports.internal.ReadWindow;
import com.rincoltech.bms.core.ledger.LedgerPosting;
import com.rincoltech.bms.core.ledger.LedgerPosting.EntryRequest;
import com.rincoltech.bms.core.ledger.LedgerPosting.Line;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.WithoutIds;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Import runs, their states and the guards of the commit (issue #127, spec sections 3.7, 3.11, 5.4 and 10.2 to 10.4),
 * against real PostgreSQL as bms_app. Fabricated data only. The kill switch and the halt are flipped through the owner
 * connection, a separate committed transaction, as an operator's request would be while a batch runs.
 */
class ImportRunsIT extends IntegrationTest {

    static final LocalDate DAY = LocalDate.of(2026, 6, 30);
    static final String SHA = "a".repeat(64);

    @Autowired
    ImportRuns runs;

    @Autowired
    ImportMappings mappings;

    @Autowired
    LedgerPosting ledger;

    /** The application's client: inside a batch, it writes in the batch's own transaction. */
    @Autowired
    JdbcClient jdbc;

    @Autowired
    PlatformTransactionManager transactionManager;

    @Autowired
    TestRestTemplate http;

    /** The platform report, which carries a stopped loop too (issue #896). */
    @Autowired
    ImportMetrics metrics;

    TestDatabase.Fixture t;
    UUID operator = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("imports", true);
    }

    @AfterEach
    void switchBackOn() {
        TestDatabase.owner()
                .sql("UPDATE platform_import_settings SET commit_enabled = true WHERE id = 1")
                .update();
        ScriptedTemplate.SCRIPT = null;
    }

    /** A writer with nothing to write. */
    static final BatchWriter NOTHING = (r, b, s, c) -> Map.of();

    // JUSTIFICATION-A3: the Lead's ruling 4 on #869: a test's writer reaches the commit only through a test template.
    /**
     * The run, after setting the writer the test-only template's loader runs (Lead ruling 4 on #869): the commit resolves
     * every batch's writer from its template, so a test's writer reaches it only that way.
     */
    static UUID script(UUID runId, BatchWriter writer) {
        ScriptedTemplate.SCRIPT = writer;
        return runId;
    }

    /**
     * Binds the run's batches to a mapping of the test-only template, as an upload with a mapping would. Called inside
     * the business's context.
     */
    void scripted(UUID runId) {
        UUID mapping = mappings.latest("scripted")
                .orElseGet(() -> mappings.save("scripted", ScriptedTemplate.mapping(), operator, null))
                .id();
        TestDatabase.owner()
                .sql("""
                        UPDATE import_batches SET mapping_id = ?, mapping_source = 'rows', template_key = ?,
                               template_version = 1
                         WHERE run_id = ?
                        """)
                .params(mapping, ScriptedTemplate.KEY, runId)
                .update();
    }

    <T> T as(TestDatabase.Fixture f, Supplier<T> work) {
        return TenantContext.callAs(f.tenantId(), work);
    }

    /**
     * A run with {@code batches} pending batches, moved to ready with its dump recorded and checked, and its commit approved
     * by a second person (issue #133).
     */
    Run readyRun(int batches) {
        Run run = unapprovedRun(batches);
        CommitApproval.readyToCommit(http, t, runs, run.id(), SHA);
        return as(t, () -> runs.get(run.id()));
    }

    /** A run as {@link #readyRun} without the dump's check and the commit's approval. */
    Run unapprovedRun(int batches) {
        return as(t, () -> {
            Run run = runs.open(operator);
            for (int seq = 1; seq <= batches; seq++) {
                runs.addBatch(run.id(), seq);
            }
            scripted(run.id());
            runs.transition(run.id(), "uploaded");
            runs.transition(run.id(), "in_review");
            // Ready needs a stored dry run since #132, with the writers the commit resolves.
            runs.dryRun(run.id(), operator);
            runs.transition(run.id(), "ready");
            return runs.recordPreImportDump(run.id(), "pre-import-fabricated.dump", Instant.now(), SHA);
        });
    }

    /**
     * Posts the batch's balanced journal, the visible effect of a batch, as the batch's opening journal: since issue #133
     * a batch posts no journal but its opening journals (Lead ruling 6 and the review of 8e570b0 on #872).
     */
    void postJournal(UUID batchId, BatchWriter.Checkpoint checkpoint) {
        checkpoint.openingJournal(
                new ImportRefs.Opening(t.headOffice(), null, "test_batch", DAY, "loans_receivable", true, 100_000));
    }

    /** Posts one balanced journal for the business. */
    UUID postJournal(String sourceModule) {
        return postJournal(sourceModule, "test_import");
    }

    long journals() {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM journal_entries WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    String batchStatus(UUID runId, int seq) {
        return TestDatabase.owner()
                .sql("SELECT status FROM import_batches WHERE run_id = ? AND seq = ?")
                .params(runId, seq)
                .query(String.class)
                .single();
    }

    long audits(String action) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ?")
                .params(t.tenantId(), action)
                .query(Long.class)
                .single();
    }

    static void assertCode(Runnable call, String code) {
        assertThatThrownBy(call::run)
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo(code));
    }

    // ---------------------------------------------------------------------------------------------
    // States.
    // ---------------------------------------------------------------------------------------------

    @Test
    void transitionsFollowTheDiagramAndIllegalOnesAreRefused() {
        Run run = as(t, () -> runs.open(operator));
        assertThat(run.status()).isEqualTo("draft");
        as(t, () -> {
            assertCode(() -> runs.transition(run.id(), "ready"), "invalid_status_transition");
            assertCode(() -> runs.transition(run.id(), "committing"), "invalid_status_transition");
            assertCode(() -> runs.transition(run.id(), "parsing"), "invalid_status_transition");
            runs.transition(run.id(), "uploaded");
            runs.transition(run.id(), "in_review");
            assertCode(() -> runs.transition(run.id(), "ready"), "dry_run_required");
            runs.dryRun(run.id(), operator);
            Run ready = runs.transition(run.id(), "ready");
            assertThat(ready.status()).isEqualTo("ready");
            assertCode(() -> runs.transition(run.id(), "committed"), "invalid_status_transition");
            assertThat(runs.transition(run.id(), "cancelled").status()).isEqualTo("cancelled");
            assertCode(() -> runs.transition(run.id(), "uploaded"), "invalid_status_transition");
            assertCode(() -> runs.addBatch(run.id(), 1), "invalid_status_transition");
            return null;
        });
        Map<String, Object> stamps = TestDatabase.owner()
                .sql("SELECT uploaded_at, ready_at, cancelled_at, committing_at FROM import_runs WHERE id = ?")
                .param(run.id())
                .query()
                .singleRow();
        assertThat(stamps.get("uploaded_at")).isNotNull();
        assertThat(stamps.get("ready_at")).isNotNull();
        assertThat(stamps.get("cancelled_at")).isNotNull();
        assertThat(stamps.get("committing_at")).isNull();
    }

    @Test
    void aCommitWritesEveryBatchInOrderAndEndsCommitted() {
        Run run = readyRun(3);
        List<Integer> order = new CopyOnWriteArrayList<>();
        CommitOutcome outcome = as(
                t,
                () -> runs.commit(script(run.id(), (runId, batchId, seq, checkpoint) -> {
                    order.add(seq);
                    postJournal(batchId, checkpoint);
                    checkpoint.rowWritten();
                    return Map.of("written", 1);
                })));
        assertThat(outcome).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(order).containsExactly(1, 2, 3);
        assertThat(journals()).isEqualTo(3);
        Run done = as(t, () -> runs.get(run.id()));
        assertThat(done.status()).isEqualTo("committed");
        assertThat(done.committedAt()).isNotNull();
        String counts = TestDatabase.owner()
                .sql("SELECT counts::text FROM import_batches WHERE run_id = ? AND seq = 2")
                .param(run.id())
                .query(String.class)
                .single();
        assertThat(counts).contains("\"written\": 1");
    }

    @Test
    void noDumpNoCommit() {
        Run run = as(t, () -> {
            Run r = runs.open(operator);
            runs.transition(r.id(), "uploaded");
            runs.transition(r.id(), "in_review");
            runs.dryRun(r.id(), operator);
            return runs.transition(r.id(), "ready");
        });
        as(t, () -> {
            assertCode(() -> runs.commit(script(run.id(), NOTHING)), "pre_import_dump_missing");
            assertCode(
                    () -> runs.recordPreImportDump(run.id(), "x.dump", Instant.now(), "NOT-A-SHA"),
                    "invalid_pre_import_dump");
            return null;
        });
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("ready");
    }

    // ---------------------------------------------------------------------------------------------
    // One committing run per business.
    // ---------------------------------------------------------------------------------------------

    @Test
    void twoConcurrentCommitsOfOneRunExactlyOneProceeds() throws Exception {
        Run run = readyRun(1);
        CountDownLatch refused = new CountDownLatch(1);
        List<Object> results = new CopyOnWriteArrayList<>();
        BatchWriter slow = (runId, batchId, seq, checkpoint) -> {
            try {
                // Hold the batch open until the other request has been answered.
                refused.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return Map.of();
        };
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<?>> futures = List.of(
                    pool.submit(() -> commitRecording(run, slow, refused, results)),
                    pool.submit(() -> commitRecording(run, slow, refused, results)));
            for (Future<?> f : futures) {
                f.get(60, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(results).containsExactlyInAnyOrder(CommitOutcome.COMMITTED, "IMPORT_IN_PROGRESS");
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committed");
    }

    private void commitRecording(Run run, BatchWriter writer, CountDownLatch refused, List<Object> results) {
        try {
            results.add(as(t, () -> runs.commit(script(run.id(), writer))));
        } catch (ApiException e) {
            results.add(e.code());
            refused.countDown();
        }
    }

    @Test
    void aSecondRunOfTheBusinessCannotCommitWhileOneIsCommitting() {
        Run first = readyRun(1);
        Run second = readyRun(1);
        TestDatabase.owner()
                .sql("UPDATE import_runs SET halt_requested = true WHERE id = ?")
                .param(first.id())
                .update();
        // The halt stops the first run before its batch: it stays committing.
        assertThat(as(t, () -> runs.commit(script(first.id(), NOTHING)))).isEqualTo(CommitOutcome.HALTED);
        assertThat(as(t, () -> runs.get(first.id())).status()).isEqualTo("committing");
        as(t, () -> {
            assertCode(() -> runs.commit(script(second.id(), NOTHING)), "IMPORT_IN_PROGRESS");
            assertCode(() -> runs.commit(script(first.id(), NOTHING)), "IMPORT_IN_PROGRESS");
            return null;
        });
        assertThat(as(t, () -> runs.get(second.id())).status()).isEqualTo("ready");
    }

    // ---------------------------------------------------------------------------------------------
    // Kill switch and halt.
    // ---------------------------------------------------------------------------------------------

    @Test
    void theKillSwitchMidBatchRollsTheBatchBackAndTheRunResumesLater() {
        Run run = readyRun(1);
        AtomicBoolean switchedOff = new AtomicBoolean();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            for (int row = 1; row <= 1_500; row++) {
                if (row == 500 && switchedOff.compareAndSet(false, true)) {
                    // First pass only: the operator switches commits off while the batch runs.
                    TestDatabase.owner()
                            .sql("UPDATE platform_import_settings SET commit_enabled = false WHERE id = 1")
                            .update();
                }
                checkpoint.rowWritten();
            }
            return Map.of("written", 1_500);
        };
        assertThat(as(t, () -> runs.commit(script(run.id(), writer)))).isEqualTo(CommitOutcome.HALTED);
        assertThat(journals()).as("nothing of the halted batch is visible").isZero();
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committing");
        assertThat(audits("core.import_run.halted")).isEqualTo(1);

        as(t, () -> {
            assertCode(() -> runs.resume(script(run.id(), writer)), "imports_disabled");
            runs.setCommitEnabled(true, Api.platformUser(Api.email("imports-op")), "Batch limits checked, go on");
            return null;
        });
        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(journals()).isEqualTo(1);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("committed");
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committed");
    }

    // JUSTIFICATION-A3: issue #897 items 3 and 6, each a case of its own beside the kill switch case above.
    /**
     * The kill switch refuses a resume for every caller, not only through the portal's controller (issue #897): the
     * service's resume, the portal's startResume called directly (its background never handed the work) and the portal's
     * route are each 409 {@code imports_disabled}, nothing is written, and none keeps the business's loop.
     */
    @Test
    void theKillSwitchRefusesAResumeForEveryCaller() {
        Run run = readyRun(1);
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            for (int row = 1; row <= 1_500; row++) {
                if (row == 500) {
                    TestDatabase.owner()
                            .sql("UPDATE platform_import_settings SET commit_enabled = false WHERE id = 1")
                            .update();
                }
                checkpoint.rowWritten();
            }
            return Map.of("written", 1_500);
        };
        assertThat(as(t, () -> runs.commit(script(run.id(), writer)))).isEqualTo(CommitOutcome.HALTED);
        String email = Api.email("switch-off-resume");
        UUID operatorId = Api.platformUser(email);
        AtomicBoolean handed = new AtomicBoolean();
        as(t, () -> {
            assertCode(() -> runs.resume(run.id()), "imports_disabled");
            assertCode(() -> runs.startResume(run.id(), operatorId, work -> handed.set(true)), "imports_disabled");
            return null;
        });
        assertThat(handed).as("the refused resume handed no work on").isFalse();
        Api platform = Api.platform(http);
        String token = platform.signIn(operatorId, email, Api.PASSWORD, null).accessToken();
        ResponseEntity<JsonNode> refused = platform.post(
                "/api/v1/platform/imports/businesses/" + t.slug() + "/runs/" + run.id() + "/resume", null, token);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("imports_disabled");
        assertThat(journals()).as("nothing written by a refused resume").isZero();
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");

        // Switched on again, the loop is free: the resume goes on and ends committed.
        TestDatabase.owner()
                .sql("UPDATE platform_import_settings SET commit_enabled = true WHERE id = 1")
                .update();
        assertThat(as(t, () -> runs.resume(script(run.id(), NOTHING)))).isEqualTo(CommitOutcome.COMMITTED);
    }

    /**
     * A start or a resume whose background never runs the work (it throws, its thread cannot start: an Error, or it closes
     * the work unrun) gives the business's loop back at once (issue #897), so the next resume claims it.
     */
    @Test
    void aStartOrResumeWhoseWorkNeverRunsGivesTheLoopBack() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("work-never-runs"));
        IllegalStateException noThread = new IllegalStateException("fabricated: the thread did not start");
        assertThatThrownBy(() -> as(t, () -> {
                    runs.startCommit(script(run.id(), NOTHING), operatorId, work -> {
                        throw noThread;
                    });
                    return null;
                }))
                .isSameAs(noThread);
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committing");
        // The portal's way when its thread fails before the work: the work is closed and never run.
        as(t, () -> {
            runs.startResume(run.id(), operatorId, ImportRuns.Work::close);
            return null;
        });
        OutOfMemoryError noMemory = new OutOfMemoryError("fabricated: no memory for a thread");
        assertThatThrownBy(() -> as(t, () -> {
                    runs.startResume(run.id(), operatorId, work -> {
                        throw noMemory;
                    });
                    return null;
                }))
                .isSameAs(noMemory);
        assertThat(as(t, () -> runs.resume(run.id()))).isEqualTo(CommitOutcome.COMMITTED);
    }

    // JUSTIFICATION-A3: issue #896 asks for these three cases (a failing batch, a lost loop, a resume). Tests only.
    /**
     * The portal's background as {@code PlatformImportRunsController.background} runs it, in this thread: the work in a
     * try-with-resources, how it ended (its outcome, or what it threw) kept for the test.
     */
    static Consumer<ImportRuns.Work> inline(List<Object> ended) {
        return work -> {
            try (work) {
                ended.add(work.get());
            } catch (RuntimeException | Error e) {
                ended.add(e);
            }
        };
    }

    /** The operators' notices of a run's stopped loop (issue #896). */
    static long stopNotices(UUID runId) {
        return TestDatabase.owner()
                .sql("""
                        SELECT count(*) FROM notification_outbox
                         WHERE template_key = 'imports.commit_stopped' AND params ->> 'run' = ?
                        """)
                .param(runId.toString())
                .query(Long.class)
                .single();
    }

    /**
     * Ends the session that holds the business's loop key, as a redeploy ends the process that held it, and waits up to 5
     * seconds for it to exit, so its locks are gone when this returns (review of c93bd8e).
     */
    void killTheLoopSession() {
        List<Boolean> ended = JdbcClient.create(TestDatabase.appDataSource())
                .sql("""
                        SELECT pg_terminate_backend(pid, 5000) FROM pg_locks
                         WHERE locktype = 'advisory' AND granted AND objsubid = 1
                           AND ((classid::bigint << 32) | objid::bigint)
                               = hashtextextended('core.imports.loop:' || ?, 0)
                        """)
                .param(t.tenantId().toString())
                .query(Boolean.class)
                .list();
        assertThat(ended).containsExactly(true);
    }

    /**
     * Issue #896: a portal commit whose second batch fails stamps on the run that its loop stopped by itself (the time and
     * the code {@code failed}, never the message), and the operators' chat is told by exactly one outbox row in that
     * transaction, which holds ids, the slug, a day, a time and a fixed sentence only. The run stays committing with its
     * first batch in, and goes on from the second.
     */
    @Test
    void aPortalCommitWhoseBatchFailsIsStampedStoppedTellsTheOperatorsOnceAndStaysResumable() {
        Run run = readyRun(2);
        UUID operatorId = Api.platformUser(Api.email("loop-stopped-batch"));
        AtomicBoolean failed = new AtomicBoolean();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            if (seq == 2 && failed.compareAndSet(false, true)) {
                throw new IllegalStateException("fabricated row of Fab Buyer, 0700 000 001, refused");
            }
            return Map.of();
        };
        List<Object> ended = new CopyOnWriteArrayList<>();
        as(t, () -> {
            runs.startCommit(script(run.id(), writer), operatorId, inline(ended));
            return null;
        });
        assertThat(ended).singleElement().isInstanceOf(IllegalStateException.class);

        Run stopped = as(t, () -> runs.get(run.id()));
        assertThat(stopped.status()).isEqualTo("committing");
        assertThat(stopped.loopStopped()).isNotNull();
        assertThat(stopped.loopStopped().code()).isEqualTo("failed");
        assertThat(stopped.loopStopped().at()).isNotNull();
        assertThat(batchStatus(run.id(), 1)).isEqualTo("committed");
        assertThat(batchStatus(run.id(), 2)).isEqualTo("pending");

        assertThat(stopNotices(run.id())).isEqualTo(1);
        Map<String, Object> row =
                TestDatabase.owner().sql("""
                        SELECT channel, recipient, params::text AS params,
                               (SELECT array_agg(k ORDER BY k)::text FROM jsonb_object_keys(params) k) AS keys
                          FROM notification_outbox
                         WHERE template_key = 'imports.commit_stopped' AND params ->> 'run' = ?
                        """).param(run.id().toString()).query().singleRow();
        assertThat(row.get("channel")).isEqualTo("telegram");
        assertThat(row.get("recipient")).isEqualTo("operator");
        assertThat(row.get("keys")).isEqualTo("{business,day,reason,run,time}");
        // The parameters name the run, whose id can hold "0700" (issue #1644).
        assertThat(WithoutIds.in((String) row.get("params")))
                .contains("a file failed with an unexpected error")
                .doesNotContain("Fab Buyer")
                .doesNotContain("0700")
                .doesNotContain("IllegalStateException");

        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(journals()).isEqualTo(2);
        assertThat(as(t, () -> runs.get(run.id())).loopStopped()).isNull();
        assertThat(stopNotices(run.id())).as("one notice per stopped loop").isEqualTo(1);
    }

    /**
     * Issue #896: a portal loop whose process dies (a redeploy) stamps nothing, but its token's lock went with its session,
     * so the run's read, the business's list and the platform report all say it stopped by itself, {@code interrupted},
     * at its last sign of life. A live loop is never read stopped.
     */
    @Test
    void aPortalLoopWhoseSessionDiesReadsStoppedInTheRunTheListAndThePlatformReport() {
        Instant since = Instant.now().minusSeconds(300);
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-stopped-lost"));
        AtomicReference<ImportRuns.Work> held = new AtomicReference<>();
        as(t, () -> {
            runs.startCommit(script(run.id(), NOTHING), operatorId, held::set);
            return null;
        });
        assertThat(as(t, () -> runs.get(run.id())).loopStopped())
                .as("alive while its token's lock is held")
                .isNull();

        killTheLoopSession();
        // Read before the work is closed: the kill alone, not the close, makes it read stopped (review of 09d09be).
        assertThat(as(t, () -> runs.get(run.id())).loopStopped())
                .as("read stopped once its session is gone, while the work is still open")
                .isNotNull()
                .extracting(ImportRuns.LoopStopped::code)
                .isEqualTo("interrupted");
        held.get().close();

        Run lost = as(t, () -> runs.get(run.id()));
        assertThat(lost.status()).isEqualTo("committing");
        assertThat(lost.loopStopped()).isNotNull();
        assertThat(lost.loopStopped().code()).isEqualTo("interrupted");
        assertThat(lost.loopStopped().at()).isNotNull();
        assertThat(as(t, () -> runs.list()))
                .filteredOn(r -> r.id().equals(run.id()))
                .singleElement()
                .extracting(Run::loopStopped)
                .isEqualTo(lost.loopStopped());
        assertThat(metrics.platformReport(since, 500, operatorId))
                .filteredOn(r -> run.id().equals(r.metrics().runId()))
                .singleElement()
                .extracting(ImportMetrics.PlatformRun::loopStopped)
                .isEqualTo(lost.loopStopped());
        // A dead process never reaches the loop's end, so no notice can be written; nothing else sends one.
        assertThat(stopNotices(run.id())).as("no notice without the loop's end").isZero();
    }

    // JUSTIFICATION-A3: issue #927 asks the window of a job's end proven for the portal loop and its report. Tests
    // only.
    /**
     * Issue #927 for the portal loop (#896): a read of the run held after its look at the locks, which found the loop's
     * token held, while the loop's batch fails, the stop is stamped and the claim gives the lock back, reads the stamp
     * ({@code failed}), never {@code interrupted}.
     */
    @Test
    void aReadThatStraddlesTheEndOfAPortalLoopReadsItsStampNeverInterrupted() throws Exception {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-read-window"));
        BatchWriter failing = (runId, batchId, seq, checkpoint) -> {
            throw new IllegalStateException("fabricated refusal of a batch");
        };
        AtomicReference<ImportRuns.Work> held = new AtomicReference<>();
        as(t, () -> {
            runs.startCommit(script(run.id(), failing), operatorId, held::set);
            return null;
        });
        try (ReadWindow window = new ReadWindow(ReadWindow.LOCKS_READ)) {
            Future<Run> read = window.enter(() -> as(t, () -> runs.get(run.id())));
            // A second read holding a REPEATABLE READ snapshot taken before the end: the window of #927 itself. On it
            // the function alone, the old read of the loop, says interrupted (review of e8b96ed, point 1).
            Future<Object[]> onOldSnapshot = window.enter(() -> as(
                    t,
                    () -> ReadWindow.repeatableRead(transactionManager).execute(s -> new Object[] {
                        runs.get(run.id()),
                        jdbc.sql("SELECT import_run_loop_stopped(?) ->> 'code'")
                                .param(run.id())
                                .query(String.class)
                                .single()
                    })));
            List<Object> ended = new CopyOnWriteArrayList<>();
            as(t, () -> {
                inline(ended).accept(held.get());
                return null;
            });
            assertThat(ended).singleElement().isInstanceOf(IllegalStateException.class);
            Run straddled = window.leave(read);
            assertThat(straddled.status()).isEqualTo("committing");
            assertThat(straddled.loopStopped()).isNotNull();
            assertThat(straddled.loopStopped().code()).isEqualTo("failed");
            Object[] snapshot = window.leave(onOldSnapshot);
            assertThat(snapshot[1]).as("the old read inside the window").isEqualTo("interrupted");
            assertThat(((Run) snapshot[0]).loopStopped())
                    .as("the read since #927 on the same snapshot: the loop was alive at its look")
                    .isNull();
        }
    }

    /**
     * Issue #927 for the platform report: {@code import_run_loop_stopped} still looks at pg_locks after the row's snapshot,
     * so a loop the report reads {@code interrupted} is read again. Here the first reading finds a dead loop and, held
     * between the two readings, the run is stamped as a loop that ended in that window would be: the report answers the
     * stamp.
     */
    @Test
    void thePlatformReportReadsALoopInterruptedOnlyWhenASecondReadingSaysSoToo() throws Exception {
        Instant since = Instant.now().minusSeconds(300);
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-report-window"));
        AtomicReference<ImportRuns.Work> held = new AtomicReference<>();
        as(t, () -> {
            runs.startCommit(script(run.id(), NOTHING), operatorId, held::set);
            return null;
        });
        killTheLoopSession();
        try (ReadWindow window = new ReadWindow(ReadWindow.REPORT_READ)) {
            Future<List<ImportMetrics.PlatformRun>> read =
                    window.enter(() -> metrics.platformReport(since, 500, operatorId));
            TestDatabase.owner().sql("""
                            UPDATE import_runs SET loop_token = NULL, loop_stopped_at = now(), loop_stopped_code = 'failed'
                             WHERE id = ?
                            """).param(run.id()).update();
            List<ImportMetrics.PlatformRun> report = window.leave(read);
            assertThat(report)
                    .filteredOn(r -> run.id().equals(r.metrics().runId()))
                    .singleElement()
                    .satisfies(r -> assertThat(r.loopStopped().code()).isEqualTo("failed"));
        } finally {
            held.get().close();
        }
        // A dead loop, both readings saying so, still reads interrupted
        // (aPortalLoopWhoseSessionDiesReadsStoppedInTheRunTheListAndThePlatformReport).
    }

    /** A portal start of the run whose batches go on in this thread; how the loop ended. */
    Object startInline(Run run, BatchWriter writer, UUID operatorId) {
        List<Object> ended = new CopyOnWriteArrayList<>();
        as(t, () -> {
            runs.startCommit(script(run.id(), writer), operatorId, inline(ended));
            return null;
        });
        assertThat(ended).hasSize(1);
        return ended.get(0);
    }

    /** A writer of 1,500 rows that runs {@code midway} at row 500 of its first pass: past no checkpoint yet. */
    BatchWriter midBatch(Runnable midway) {
        AtomicBoolean done = new AtomicBoolean();
        return (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            for (int row = 1; row <= 1_500; row++) {
                if (row == 500 && done.compareAndSet(false, true)) {
                    midway.run();
                }
                checkpoint.rowWritten();
            }
            return Map.of("written", 1_500);
        };
    }

    void assertNotStopped(UUID runId) {
        assertThat(as(t, () -> runs.get(runId)).loopStopped()).isNull();
        assertThat(TestDatabase.owner()
                        .sql("SELECT loop_token IS NULL AND loop_stopped_at IS NULL FROM import_runs WHERE id = ?")
                        .param(runId)
                        .query(Boolean.class)
                        .single())
                .isTrue();
        assertThat(stopNotices(runId)).isZero();
    }

    // JUSTIFICATION-A3: the review of 09d09be on #925 asks for these cases (Stop, the kill switch, an Error, a lost
    // claim, an old token). Tests only.
    /**
     * Issue #896, review of 09d09be: Stop pressed mid-batch on a portal commit ends the loop as asked: the batch rolls back,
     * the run reads halted, never stopped by itself, and no notice is written.
     */
    @Test
    void aPortalCommitStoppedMidBatchByTheStopButtonIsNotStampedAndSendsNothing() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-stop-button"));
        BatchWriter writer = midBatch(() -> TestDatabase.owner()
                .sql("UPDATE import_runs SET halt_requested = true WHERE id = ?")
                .param(run.id())
                .update());
        assertThat(startInline(run, writer, operatorId)).isEqualTo(CommitOutcome.HALTED);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(as(t, () -> runs.get(run.id())).haltRequested()).isTrue();
        assertNotStopped(run.id());
    }

    /** Issue #896, review of 09d09be: the kill switch mid-batch on a portal commit is not a stop by itself either. */
    @Test
    void aPortalCommitStoppedMidBatchByTheKillSwitchIsNotStampedAndSendsNothing() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-kill-switch"));
        BatchWriter writer = midBatch(() -> TestDatabase.owner()
                .sql("UPDATE platform_import_settings SET commit_enabled = false WHERE id = 1")
                .update());
        assertThat(startInline(run, writer, operatorId)).isEqualTo(CommitOutcome.HALTED);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(audits("core.import_run.halted")).isEqualTo(1);
        assertNotStopped(run.id());
    }

    /**
     * A portal resume of the run whose batches go on in this thread; how the loop ended. The run is first left committing
     * by a start whose work was closed unrun, so it reads interrupted until the resume clears it.
     */
    Object resumeInline(Run run, BatchWriter writer, UUID operatorId) {
        as(t, () -> {
            runs.startCommit(script(run.id(), NOTHING), operatorId, ImportRuns.Work::close);
            return null;
        });
        assertThat(as(t, () -> runs.get(run.id())).loopStopped().code()).isEqualTo("interrupted");
        List<Object> ended = new CopyOnWriteArrayList<>();
        as(t, () -> {
            runs.startResume(script(run.id(), writer), operatorId, inline(ended));
            return null;
        });
        assertThat(ended).hasSize(1);
        return ended.get(0);
    }

    // JUSTIFICATION-A3: the review of c93bd8e asks the Stop and kill switch cases through startResume too. Tests only.
    /** Issue #896, review of c93bd8e: Stop pressed mid-batch on a portal resume ends it as asked, as on a start. */
    @Test
    void aPortalResumeStoppedMidBatchByTheStopButtonIsNotStampedAndSendsNothing() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("resume-stop-button"));
        BatchWriter writer = midBatch(() -> TestDatabase.owner()
                .sql("UPDATE import_runs SET halt_requested = true WHERE id = ?")
                .param(run.id())
                .update());
        assertThat(resumeInline(run, writer, operatorId)).isEqualTo(CommitOutcome.HALTED);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(as(t, () -> runs.get(run.id())).haltRequested()).isTrue();
        assertNotStopped(run.id());
    }

    /** Issue #896, review of c93bd8e: the kill switch mid-batch on a portal resume is not a stop by itself either. */
    @Test
    void aPortalResumeStoppedMidBatchByTheKillSwitchIsNotStampedAndSendsNothing() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("resume-kill-switch"));
        BatchWriter writer = midBatch(() -> TestDatabase.owner()
                .sql("UPDATE platform_import_settings SET commit_enabled = false WHERE id = 1")
                .update());
        assertThat(resumeInline(run, writer, operatorId)).isEqualTo(CommitOutcome.HALTED);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(audits("core.import_run.halted")).isEqualTo(1);
        assertNotStopped(run.id());
    }

    /**
     * Issue #896, review of 09d09be: a writer that throws an {@link Error} stamps {@code failed} and tells the operators
     * once, as a failed batch does; the run stays committing and resumes.
     */
    @Test
    void aPortalCommitWhoseWriterThrowsAnErrorIsStampedFailedAndTellsTheOperatorsOnce() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-error"));
        AtomicBoolean thrown = new AtomicBoolean();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            if (thrown.compareAndSet(false, true)) {
                throw new StackOverflowError("fabricated");
            }
            return Map.of();
        };
        assertThat(startInline(run, writer, operatorId)).isInstanceOf(StackOverflowError.class);
        Run stopped = as(t, () -> runs.get(run.id()));
        assertThat(stopped.status()).isEqualTo("committing");
        assertThat(stopped.loopStopped()).isNotNull();
        assertThat(stopped.loopStopped().code()).isEqualTo("failed");
        assertThat(stopNotices(run.id())).isEqualTo(1);
        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(as(t, () -> runs.get(run.id())).loopStopped()).isNull();
    }

    /**
     * Issue #896, review of 09d09be: a portal loop that sees at its probe that it lost its claim (its claim session ended
     * after the first batch) stamps the claim's code and tells the operators once; the run goes on from batch 2.
     */
    @Test
    void aPortalLoopThatLosesItsClaimIsStampedWithTheClaimsCodeAndTellsTheOperatorsOnce() {
        Run run = readyRun(2);
        UUID operatorId = Api.platformUser(Api.email("loop-claim-lost"));
        AtomicBoolean killed = new AtomicBoolean();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            if (seq == 1 && killed.compareAndSet(false, true)) {
                killTheLoopSession();
            }
            return Map.of();
        };
        assertThat(startInline(run, writer, operatorId)).isEqualTo(CommitOutcome.HALTED);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("committed");
        assertThat(batchStatus(run.id(), 2)).isEqualTo("pending");
        Run stopped = as(t, () -> runs.get(run.id()));
        assertThat(stopped.status()).isEqualTo("committing");
        assertThat(stopped.loopStopped()).isNotNull();
        assertThat(stopped.loopStopped().code()).isIn("claim_connection_lost", "claim_not_held");
        assertThat(stopNotices(run.id())).isEqualTo(1);
        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(journals()).isEqualTo(2);
    }

    /**
     * Issue #896, review of 09d09be: a loop that lost its claim to a newer resume never marks the run that resume owns.
     * Loop A is started and its claim session ended before it runs; a resume (B) takes the business and a new token;
     * then A runs, finds its claim lost and ends: no stamp, no notice, B's token kept, and B commits the run.
     */
    @Test
    void aLoopThatLostItsClaimNeverMarksTheRunANewerResumeOwns() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-old-token"));
        AtomicReference<ImportRuns.Work> a = new AtomicReference<>();
        as(t, () -> {
            runs.startCommit(script(run.id(), NOTHING), operatorId, a::set);
            return null;
        });
        killTheLoopSession();
        AtomicReference<ImportRuns.Work> b = new AtomicReference<>();
        as(t, () -> {
            runs.startResume(run.id(), operatorId, b::set);
            return null;
        });
        UUID tokenOfB = TestDatabase.owner()
                .sql("SELECT loop_token FROM import_runs WHERE id = ?")
                .param(run.id())
                .query(UUID.class)
                .single();
        assertThat(tokenOfB).isNotNull();

        try (ImportRuns.Work old = a.get()) {
            assertThat(as(t, old)).isEqualTo(CommitOutcome.HALTED);
        }
        assertThat(as(t, () -> runs.get(run.id())).loopStopped())
                .as("B's loop is alive")
                .isNull();
        assertThat(TestDatabase.owner()
                        .sql("SELECT loop_token FROM import_runs WHERE id = ?")
                        .param(run.id())
                        .query(UUID.class)
                        .single())
                .as("A's end leaves B's token alone")
                .isEqualTo(tokenOfB);
        assertThat(stopNotices(run.id())).isZero();

        try (ImportRuns.Work work = b.get()) {
            assertThat(as(t, work)).isEqualTo(CommitOutcome.COMMITTED);
        }
        assertNotStopped(run.id());
    }

    /**
     * Issue #896: a resume clears the stop, and its own live loop is not read stopped; once it ends the run is committed
     * with no stop and no notice. The stop here is a start whose work was closed unrun, as the portal's thread does when
     * it fails before the work.
     */
    @Test
    void aResumeClearsTheStopAndItsLiveLoopIsNotReadStopped() {
        Run run = readyRun(1);
        UUID operatorId = Api.platformUser(Api.email("loop-stopped-resume"));
        as(t, () -> {
            runs.startCommit(script(run.id(), NOTHING), operatorId, ImportRuns.Work::close);
            return null;
        });
        assertThat(as(t, () -> runs.get(run.id())).loopStopped().code()).isEqualTo("interrupted");

        AtomicReference<ImportRuns.Work> held = new AtomicReference<>();
        as(t, () -> {
            runs.startResume(run.id(), operatorId, held::set);
            return null;
        });
        Run resumed = as(t, () -> runs.get(run.id()));
        assertThat(resumed.status()).isEqualTo("committing");
        assertThat(resumed.loopStopped()).as("cleared by the resume").isNull();

        try (ImportRuns.Work work = held.get()) {
            assertThat(as(t, work)).isEqualTo(CommitOutcome.COMMITTED);
        }
        Run done = as(t, () -> runs.get(run.id()));
        assertThat(done.status()).isEqualTo("committed");
        assertThat(done.loopStopped()).isNull();
        assertThat(TestDatabase.owner()
                        .sql("SELECT loop_token IS NULL AND loop_stopped_at IS NULL FROM import_runs WHERE id = ?")
                        .param(run.id())
                        .query(Boolean.class)
                        .single())
                .as("a loop that ended as asked leaves no token and no stop")
                .isTrue();
        assertThat(stopNotices(run.id())).isZero();
    }

    @Test
    void aHaltStopsBetweenBatchesAndResumeSkipsTheCommittedOnes() {
        Run run = readyRun(2);
        List<Integer> written = new CopyOnWriteArrayList<>();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            written.add(seq);
            postJournal(batchId, checkpoint);
            if (seq == 1 && written.size() == 1) {
                TestDatabase.owner()
                        .sql("UPDATE import_runs SET halt_requested = true WHERE id = ?")
                        .param(runId)
                        .update();
            }
            return Map.of();
        };
        assertThat(as(t, () -> runs.commit(script(run.id(), writer)))).isEqualTo(CommitOutcome.HALTED);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("committed");
        assertThat(batchStatus(run.id(), 2)).isEqualTo("pending");
        assertThat(as(t, () -> runs.get(run.id())).haltRequested()).isTrue();

        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(written).containsExactly(1, 2);
        assertThat(journals()).isEqualTo(2);
        assertThat(as(t, () -> runs.get(run.id())).haltRequested()).isFalse();
        as(t, () -> {
            assertCode(() -> runs.requestHalt(run.id()), "invalid_status_transition");
            assertCode(() -> runs.resume(script(run.id(), writer)), "invalid_status_transition");
            return null;
        });
    }

    // JUSTIFICATION-A3: the review of #736 asks for these cases (a failing writer, a late halt, a resume mid batch).
    // They are tests, not mechanism.
    @Test
    void aWriterThatFailsMidBatchRollsTheBatchBackIsAuditedAndTheRunGoesOnLater() {
        Run run = readyRun(1);
        AtomicBoolean failed = new AtomicBoolean();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            for (int row = 1; row <= 1_000; row++) {
                if (row == 700 && failed.compareAndSet(false, true)) {
                    // First pass only: a row the business's tables refuse, as a constraint would.
                    throw new IllegalStateException("fabricated row 700 refused");
                }
                checkpoint.rowWritten();
            }
            return Map.of("written", 1_000);
        };
        assertThatThrownBy(() -> as(t, () -> runs.commit(script(run.id(), writer))))
                .isInstanceOf(IllegalStateException.class);
        assertThat(journals()).as("nothing of the failed batch is visible").isZero();
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committing");
        assertThat(audits("core.import_run.batch_failed")).isEqualTo(1);

        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(journals()).isEqualTo(1);
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committed");
    }

    /** Posts a journal of the given source, debit loans and credit cash: no line on opening balance equity. */
    UUID postJournal(String sourceModule, String sourceType) {
        return ledger.post(new EntryRequest(
                        t.headOffice(),
                        DAY,
                        "IMP-TEST",
                        null,
                        sourceModule,
                        sourceType,
                        UUID.randomUUID(),
                        null,
                        List.of(
                                Line.debit(t.account("loans_receivable"), Money.of(100_000, "UGX")),
                                Line.credit(t.account("cash_on_hand"), Money.of(100_000, "UGX")))))
                .entryId();
    }

    /** Registers a journal in import_refs by the writer's own SQL, past the checkpoint, as a careless writer could. */
    void registerBehindTheCheckpoint(UUID runId, UUID batchId, UUID entry) {
        String ref = ImportRefs.sourceRef("test-journal", null, "batch:" + batchId, "0");
        jdbc.sql("""
                        INSERT INTO import_refs (id, tenant_id, run_id, batch_id, source_key, source_ref, target_type,
                                                 target_id)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, 'ledger.journal_entry', ?)
                        """)
                .params(UUID.randomUUID(), runId, batchId, ImportRefs.keyOf(ref), ref, entry)
                .update();
    }

    // JUSTIFICATION-A3: the review of 8e570b0 and the Lead's note on #872: each journal a batch may not post, refused.
    @Test
    void aBatchThatPostsAnyJournalButItsOpeningJournalsFailsAndRollsBack() {
        Run run = readyRun(1);
        // A disbursement-like journal (debit loans, credit cash), left unregistered: the end-of-batch check refuses it.
        BatchWriter unregistered = (runId, batchId, seq, checkpoint) -> {
            postJournal("lending");
            return Map.of();
        };
        assertThatThrownBy(() -> as(t, () -> runs.commit(script(run.id(), unregistered))))
                .hasStackTraceContaining("not its opening journals");
        // The same journal offered to the checkpoint as a record: a writer never registers a journal.
        BatchWriter asRecord = (runId, batchId, seq, checkpoint) -> {
            checkpoint.register(
                    ImportRefs.sourceRef("test-journal", null, "batch:" + batchId, "0"),
                    "ledger.journal_entry",
                    postJournal("lending"));
            return Map.of();
        };
        assertThatThrownBy(() -> as(t, () -> runs.resume(script(run.id(), asRecord))))
                .hasStackTraceContaining("registered only as an opening journal");
        // The same journal registered by the writer's own SQL: registered, but not an opening journal by the ledger.
        BatchWriter registered = (runId, batchId, seq, checkpoint) -> {
            registerBehindTheCheckpoint(runId, batchId, postJournal("lending"));
            return Map.of();
        };
        assertThatThrownBy(() -> as(t, () -> runs.resume(script(run.id(), registered))))
                .hasStackTraceContaining("not its opening journals");
        // Named as the framework's opening journal, registered, but with no line on opening balance equity.
        BatchWriter misnamed = (runId, batchId, seq, checkpoint) -> {
            registerBehindTheCheckpoint(runId, batchId, postJournal("core.imports", "opening_balance"));
            return Map.of();
        };
        assertThatThrownBy(() -> as(t, () -> runs.resume(script(run.id(), misnamed))))
                .hasStackTraceContaining("not its opening journals");
        // Named as the import-retail command's opening journal, with no line on opening balance equity.
        BatchWriter posing = (runId, batchId, seq, checkpoint) -> {
            postJournal("retail", "retail.cash_opening");
            return Map.of();
        };
        assertThatThrownBy(() -> as(t, () -> runs.resume(script(run.id(), posing))))
                .hasStackTraceContaining("not its opening journals");
        // Every refused batch rolled back whole: no journal, no reference, the batch still to write.
        assertThat(journals()).isZero();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM import_refs WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(audits("core.import_run.batch_failed")).isEqualTo(5);

        // The batch's own opening journal goes through.
        BatchWriter opening = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            return Map.of();
        };
        assertThat(as(t, () -> runs.resume(script(run.id(), opening)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(journals()).isEqualTo(1);
    }

    @Test
    void aHaltPressedDuringTheLastBatchIsClearedWhenTheRunEnds() {
        Run run = readyRun(1);
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            postJournal(batchId, checkpoint);
            // The halt lands after the batch's last checkpoint: fewer than 1,000 rows follow it.
            TestDatabase.owner()
                    .sql("UPDATE import_runs SET halt_requested = true WHERE id = ?")
                    .param(runId)
                    .update();
            for (int row = 1; row <= 10; row++) {
                checkpoint.rowWritten();
            }
            return Map.of("written", 10);
        };
        assertThat(as(t, () -> runs.commit(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        Run done = as(t, () -> runs.get(run.id()));
        assertThat(done.status()).isEqualTo("committed");
        assertThat(done.haltRequested()).as("a finished run is not stopping").isFalse();
    }

    @Test
    void aResumeWhileABatchIsBeingWrittenIsRefusedAndTheHaltHolds() throws Exception {
        Run run = readyRun(1);
        CountDownLatch writing = new CountDownLatch(1);
        CountDownLatch answered = new CountDownLatch(1);
        BatchWriter slow = (runId, batchId, seq, checkpoint) -> {
            writing.countDown();
            try {
                answered.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            // The operator's halt set while the batch was held is still there at the next checkpoint.
            for (int row = 1; row <= 1_000; row++) {
                checkpoint.rowWritten();
            }
            return Map.of();
        };
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<CommitOutcome> commit = pool.submit(() -> as(t, () -> runs.commit(script(run.id(), slow))));
            assertThat(writing.await(20, TimeUnit.SECONDS)).isTrue();
            TestDatabase.owner()
                    .sql("UPDATE import_runs SET halt_requested = true WHERE id = ?")
                    .param(run.id())
                    .update();
            try {
                as(t, () -> {
                    assertCode(() -> runs.resume(script(run.id(), slow)), "IMPORT_IN_PROGRESS");
                    return null;
                });
                assertThat(as(t, () -> runs.get(run.id())).haltRequested())
                        .as("the refused resume leaves the halt set")
                        .isTrue();
            } finally {
                answered.countDown();
            }
            assertThat(commit.get(60, TimeUnit.SECONDS)).isEqualTo(CommitOutcome.HALTED);
        } finally {
            pool.shutdownNow();
        }
        assertThat(batchStatus(run.id(), 1)).isEqualTo("pending");
        assertThat(audits("core.import_run.resumed")).isZero();
    }

    @Test
    void aResumeInTheGapBetweenTwoBatchesIsRefusedAndTheHaltIsHonoured() throws Exception {
        // JUSTIFICATION-A3: the test issue #779 asks for, a halt and a resume in the gap between two batches.
        Run run = readyRun(3);
        CountDownLatch inGap = new CountDownLatch(1);
        CountDownLatch answered = new CountDownLatch(1);
        List<Integer> written = new CopyOnWriteArrayList<>();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            written.add(seq);
            postJournal(batchId, checkpoint);
            if (seq == 1) {
                // Runs once batch 1 has committed and its business lock is gone: the loop waits here, before batch 2.
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override
                    public void afterCompletion(int status) {
                        inGap.countDown();
                        try {
                            answered.await(20, TimeUnit.SECONDS);
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                    }
                });
            }
            return Map.of();
        };
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<CommitOutcome> commit = pool.submit(() -> as(t, () -> runs.commit(script(run.id(), writer))));
            assertThat(inGap.await(20, TimeUnit.SECONDS)).isTrue();
            try {
                assertThat(batchStatus(run.id(), 1)).isEqualTo("committed");
                as(t, () -> {
                    runs.requestHalt(run.id());
                    assertCode(() -> runs.resume(script(run.id(), writer)), "IMPORT_IN_PROGRESS");
                    return null;
                });
                assertThat(as(t, () -> runs.get(run.id())).haltRequested())
                        .as("the refused resume leaves the halt set")
                        .isTrue();
            } finally {
                answered.countDown();
            }
            assertThat(commit.get(60, TimeUnit.SECONDS)).isEqualTo(CommitOutcome.HALTED);
        } finally {
            pool.shutdownNow();
        }
        assertThat(written).as("the halt stopped the loop before batch 2").containsExactly(1);
        assertThat(batchStatus(run.id(), 2)).isEqualTo("pending");
        assertThat(batchStatus(run.id(), 3)).isEqualTo("pending");
        assertThat(audits("core.import_run.halted")).isEqualTo(1);
        assertThat(audits("core.import_run.resumed")).isZero();

        // The loop has ended and its lock with it, so the operator's resume now goes on.
        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(written).containsExactly(1, 2, 3);
        assertThat(journals()).isEqualTo(3);
    }

    @Test
    void aLoopWhoseClaimConnectionDiesStopsBeforeTheNextBatchAndAResumeGoesOn() {
        // JUSTIFICATION-A3: the test issue #789 asks for, the claim connection killed mid run.
        Run run = readyRun(3);
        List<Integer> written = new CopyOnWriteArrayList<>();
        AtomicBoolean killed = new AtomicBoolean();
        BatchWriter writer = (runId, batchId, seq, checkpoint) -> {
            written.add(seq);
            postJournal(batchId, checkpoint);
            if (seq == 1 && killed.compareAndSet(false, true)) {
                // As bms_app, the role of the loop's own connections: end the session that holds the loop key.
                List<Boolean> ended = JdbcClient.create(TestDatabase.appDataSource())
                        .sql("""
                                SELECT pg_terminate_backend(pid) FROM pg_locks
                                 WHERE locktype = 'advisory' AND granted AND objsubid = 1
                                   AND ((classid::bigint << 32) | objid::bigint)
                                       = hashtextextended('core.imports.loop:' || ?, 0)
                                """)
                        .param(t.tenantId().toString())
                        .query(Boolean.class)
                        .list();
                assertThat(ended).containsExactly(true);
            }
            return Map.of();
        };

        assertThat(as(t, () -> runs.commit(script(run.id(), writer)))).isEqualTo(CommitOutcome.HALTED);
        assertThat(written).as("the lost claim stopped the loop before batch 2").containsExactly(1);
        assertThat(batchStatus(run.id(), 1)).isEqualTo("committed");
        assertThat(batchStatus(run.id(), 2)).isEqualTo("pending");
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committing");
        assertThat(audits("core.import_run.claim_lost")).isEqualTo(1);
        String reason = TestDatabase.owner()
                .sql("""
                        SELECT data -> 'after' ->> 'reason' FROM audit_log
                         WHERE tenant_id = ? AND action = 'core.import_run.claim_lost'
                        """)
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(reason).isEqualTo("claim_connection_lost");

        assertThat(as(t, () -> runs.resume(script(run.id(), writer)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(written).containsExactly(1, 2, 3);
        assertThat(journals()).isEqualTo(3);
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("committed");
    }

    @Test
    void aHaltOfAnImportNotBeingImportedIsRefusedInPlainWords() {
        as(t, () -> {
            Run run = runs.open(operator);
            runs.transition(run.id(), "uploaded");
            runs.transition(run.id(), "in_review");
            assertThatThrownBy(() -> runs.requestHalt(run.id()))
                    .isInstanceOfSatisfying(
                            ApiException.class,
                            e -> assertThat(e.getMessage())
                                    .isEqualTo("Only an import being imported can be stopped; this one is in review.")
                                    .doesNotContain("in_review", "committing"));
            return null;
        });
    }

    // ---------------------------------------------------------------------------------------------
    // Trading tenant guard.
    // ---------------------------------------------------------------------------------------------

    @Test
    void aTradingBusinessIsRefusedWithoutTheOverrideAndAllowedWithItBothAudited() {
        // The business starts trading after the run's dry run: a dry run into a trading business needs the approved
        // override itself (ImportPreviewIT), so the commit's own guard is what this test reaches.
        Run run = readyRun(1);
        as(
                t,
                () -> new TransactionTemplate(transactionManager).execute(s -> {
                    postJournal("lending");
                    return null;
                }));
        as(t, () -> {
            assertCode(() -> runs.commit(script(run.id(), NOTHING)), "TENANT_TRADING");
            return null;
        });
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("ready");
        assertThat(audits("core.import_run.commit_refused")).isEqualTo(1);

        UUID maker = Api.platformUser(Api.email("imports-maker"));
        UUID checker = Api.platformUser(Api.email("imports-checker"));
        as(t, () -> {
            runs.allowTradingTenant(run.id(), maker, "Top-up import of a forgotten tab");
            assertCode(() -> runs.commit(script(run.id(), NOTHING)), "TENANT_TRADING");
            assertCode(() -> runs.approveTradingTenant(run.id(), maker), "self_approval_forbidden");
            assertThat(runs.approveTradingTenant(run.id(), checker).tradingOverrideApproved())
                    .isTrue();
            // The override changed the run after its commit was approved (issue #133): the approval is asked again.
            assertCode(() -> runs.commit(script(run.id(), NOTHING)), "commit_not_approved");
            return null;
        });
        CommitApproval.approved(http, t, runs, run.id());
        assertThat(as(t, () -> runs.commit(script(run.id(), NOTHING)))).isEqualTo(CommitOutcome.COMMITTED);
        assertThat(audits("core.import_run.trading_override_set")).isEqualTo(1);
        assertThat(audits("core.import_run.trading_override_approved")).isEqualTo(1);
        long used = TestDatabase.owner()
                .sql("""
                        SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'core.import_run.status_changed'
                           AND data::text LIKE '%trading_override_used%'
                        """)
                .param(t.tenantId())
                .query(Long.class)
                .single();
        assertThat(used).isEqualTo(1);
    }

    @Test
    void theDatabaseRefusesAnOverrideApprovedByItsMaker() {
        Run run = readyRun(1);
        UUID maker = Api.platformUser(Api.email("imports-self"));
        assertThatThrownBy(() -> TestDatabase.owner()
                        .sql("""
                                UPDATE import_runs SET allow_trading_tenant = true, allow_trading_reason = 'Fabricated',
                                       allow_trading_set_by = ?, allow_trading_approved_by = ?
                                 WHERE id = ?
                                """)
                        .params(maker, maker, run.id())
                        .update())
                .hasMessageContaining("import_runs_checker_not_maker");
    }

    // ---------------------------------------------------------------------------------------------
    // Isolation.
    // ---------------------------------------------------------------------------------------------

    @Test
    void anotherBusinessCannotSeeOrLockTheRun() {
        Run run = readyRun(1);
        TestDatabase.Fixture other = TestDatabase.tenant("imports-other", true);
        as(other, () -> {
            assertCode(() -> runs.get(run.id()), "not_found");
            assertCode(() -> runs.commit(script(run.id(), NOTHING)), "not_found");
            assertCode(() -> runs.requestHalt(run.id()), "not_found");
            assertCode(() -> runs.addBatch(run.id(), 2), "not_found");
            return null;
        });
        assertThat(as(t, () -> runs.get(run.id())).status()).isEqualTo("ready");
    }
}
