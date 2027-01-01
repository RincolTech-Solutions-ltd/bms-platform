package com.rincoltech.bms.core.imports.internal;

import com.rincoltech.bms.core.approvals.ApprovalAction;
import com.rincoltech.bms.core.approvals.Approvals;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.audit.PlatformAuditLog;
import com.rincoltech.bms.core.imports.BatchWriter;
import com.rincoltech.bms.core.imports.CommitReport;
import com.rincoltech.bms.core.imports.ImportForecast;
import com.rincoltech.bms.core.imports.ImportRefs;
import com.rincoltech.bms.core.imports.ImportRuns;
import com.rincoltech.bms.core.imports.ImportTemplate;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.DayWords;
import com.rincoltech.bms.kernel.ImportedRecords;
import com.rincoltech.bms.kernel.LiveRecordProbe;
import com.rincoltech.bms.kernel.TenantContext;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.info.BuildProperties;
import org.springframework.boot.info.GitProperties;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * {@link ImportRuns} over {@code import_runs}, {@code import_batches} and {@code platform_import_settings} (migration V127).
 *
 * <p>The commit is a sequence of transactions, never one: the start (guards, then {@code ready} to {@code committing}),
 * one per batch, and the finish. A batch takes {@code pg_try_advisory_xact_lock} on the business's import key before it
 * reads its own status, so two resumes of one run, or a resume racing a commit, write each batch once; a batch that finds
 * the key taken (a dry run of the business) is answered with {@code IMPORT_IN_PROGRESS} at once, never after a wait (Lead
 * ruling 5 on #869). The writer of each batch is its template's loader, which the service resolves. The kill switch and the
 * halt are read with a fresh snapshot each time (read committed), so an operator's stop is seen within 1,000 rows.
 *
 * <p>The commit loop itself has an owner (issue #779): a commit or a resume first takes {@code pg_try_advisory_lock}, a
 * session lock, on the business's loop key, on a connection of its own that it holds outside every transaction until
 * the loop ends. While that lock is held, a second commit or resume of the business is refused with
 * {@code IMPORT_IN_PROGRESS}, also in the gap between two batches, so an operator's halt can never be cleared under a
 * live loop. The lock is the loop's heartbeat: PostgreSQL drops it when the loop's connection or process dies, so a
 * crashed loop never blocks a resume, and no column is needed.
 *
 * <p>The loop also checks its own claim before each batch (issue #789): if the claim connection died, or its session
 * no longer holds the loop key (an idle timeout, or a NAT or firewall that dropped the idle connection), a resume may
 * already own the business, so the loop writes nothing more, audits {@code core.import_run.claim_lost} and ends
 * {@code HALTED} with the run still {@code committing} and resumable.
 */
@Service
class ImportRunService implements ImportRuns {

    /** Rows between two reads of the kill switch and the halt inside a batch (spec section 5.4). */
    static final int CHECKPOINT_ROWS = 1_000;

    /** The rows a batch registers before the statistics of the tables it fills are first refreshed (V153, #900). */
    static final int STATISTICS_FIRST = 1_000;

    /** How long a batch waits for the statistics locks of both tables together at a doubling (V153). */
    static final int FIRST_WAIT_MS = 2_000;

    /** How long it waits for them when it asks again after a refusal (the Lead on the review of e771a17). */
    static final int RETRY_WAIT_MS = 100;

    /** After a refusal the batch asks again once its rows doubled again, or after this long, whichever is first. */
    static final long RETRY_AFTER_NANOS = java.util.concurrent.TimeUnit.SECONDS.toNanos(30);

    /**
     * A transaction whose batches registered over this many rows is large, counted across a dry run's batches (the Lead
     * on the review of 3d86afa): it takes {@link #LARGE_KEY} (the Lead on the review of 887dc57, #900).
     * Two large batches of different businesses would each need the statistics the other's ANALYZE holds (V153), and
     * the one left without them falls back to the lookups whose time grows with the square of its rows. Only a large
     * transaction refreshes the statistics, so a small one never holds their lock while a large one needs it (the Lead on
     * the review of 668c0ec). A small one keeps the old plans: before V153 a dry run of 25,000 rows took 185 s, so 5,000,
     * a twenty-fifth of the square, should take some 7 s (an estimate, SDD 13.14.1).
     */
    static final int LARGE_BATCH_ROWS = 5_000;

    /**
     * The rows the transaction's batches registered so far, the next doubling and a refusal: a setting local to the
     * transaction (the reviews of 3d86afa and 0c2705e), {@link StatisticsRefresh#saved()}.
     */
    static final String REGISTERED = "app.import_registered";

    /** The platform's large-batch key: one large batch is written at a time, of any business. */
    static final String LARGE_KEY = "hashtextextended('core.imports.large', 0)";

    /** The refusal of a large batch while another business's large batch is being written. */
    static final String IMPORT_BUSY = "import_busy";

    /** The business's import key: the advisory lock every batch takes, the import-retail command's too (#135). */
    static final String LOCK_KEY = "hashtextextended('core.imports:' || current_setting('app.tenant_id'), 0)";

    /** The business's loop key, followed by the business's id: the session lock the whole commit loop holds. */
    private static final String LOOP_KEY = "core.imports.loop:";

    /** True while this session holds the loop key: a bigint advisory key is split over classid and objid. */
    private static final String CLAIM_HELD = """
            SELECT EXISTS (SELECT 1 FROM pg_locks
                            WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid() AND objsubid = 1
                              AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(?, 0))""";

    /**
     * Milliseconds the probe of the claim may wait on the database before the claim counts as lost (issue #792). It is
     * the claim connection's network timeout, not a query timeout: pgjdbc cancels a query on a new socket and never
     * unblocks the read on a black-holed one, while a socket read that times out ends the connection.
     */
    private static final int CLAIM_PROBE_TIMEOUT_MILLIS = 10_000;

    private static final Logger log = LoggerFactory.getLogger(ImportRunService.class);

    private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");

    private static final String RUN_COLUMNS = """
            id, status, version, cutover_at, halt_requested, allow_trading_tenant, allow_trading_set_by,
            allow_trading_approved_by, pre_import_dump_file, committing_at, committed_at,
            pre_import_dump_verified_at, commit_requested_by, commit_approved_by, commit_approved_version, fabricated,
            job_kind, job_started_at, job_finished_at, job_failure_code,
            (SELECT ARRAY[ls ->> 'at', ls ->> 'code'] FROM import_run_loop_stopped(id) AS ls) AS loop_stopped,
            """ + ImportJobs.ALIVE + ",\n" + ImportJobs.LOOP_ALIVE;

    /** The key of a background job's own lock, followed by its token (issue #922, V154). */
    private static final String JOB_KEY = "core.imports.job:";

    private final JdbcClient jdbc;
    private final DataSource dataSource;
    private final TransactionTemplate tx;
    private final AuditLog audit;
    private final PlatformAuditLog platformAudit;
    private final List<LiveRecordProbe> probes;
    private final ObjectMapper mapper;
    private final PreviewService preview;

    private final PlatformTransactionManager transactions;

    /** The maker's request of import_commit (issue #133); the action's approval comes back through {@link #commitApproved}. */
    private final Approvals approvals;

    private final Branches branches;

    /** import_refs, the rows a writer writes and the opening journals (issue #133). */
    private final RefService refs;

    /** The test hook after each committed batch (issue #133); a no-op without a bean. */
    private final CommitSeams seams;

    /** The reconciliation the commit makes as it finishes (issue #134). */
    private final ReconciliationService reconciliations;

    /** The command's runs, one of which a commit takes over once its lease expired (issue #876). */
    private final CommandRunService commandRuns;

    /** The operators' chat hears of a portal loop that stopped by itself, in the stamp's transaction (issue #896). */
    private final Outbox outbox;

    /** The business's slug and time zone, for that notice. */
    private final CurrentTenant tenant;

    /**
     * The application's build and commit: a dry run of another build no longer counts, and a run rehearsed on one build
     * neither starts nor resumes on another (reviews of #869). Null when the server knows neither; it then refuses both.
     */
    private volatile String codeVersion;

    /** How long a dry run into a business that trades, under the approved override, may hold its rows (review of #869). */
    private volatile Duration tradingDryRunLimit;

    /** How long any other dry run may hold the business's rows (review of 1c607ea on #869). */
    private final Duration dryRunLimit;

    ImportRunService(
            JdbcClient jdbc,
            DataSource dataSource,
            PlatformTransactionManager transactions,
            AuditLog audit,
            PlatformAuditLog platformAudit,
            List<LiveRecordProbe> probes,
            ObjectMapper mapper,
            PreviewService preview,
            ObjectProvider<BuildProperties> build,
            ObjectProvider<GitProperties> git,
            @Value("${bms.git-sha:}") String gitSha,
            @Value("${bms.imports.dry-run-limit-while-trading:60s}") Duration tradingDryRunLimit,
            @Value("${bms.imports.dry-run-limit:15m}") Duration dryRunLimit,
            Approvals approvals,
            Branches branches,
            RefService refs,
            ObjectProvider<CommitSeams> seams,
            ReconciliationService reconciliations,
            CommandRunService commandRuns,
            Outbox outbox,
            CurrentTenant tenant) {
        this.outbox = outbox;
        this.tenant = tenant;
        this.reconciliations = reconciliations;
        this.commandRuns = commandRuns;
        this.approvals = approvals;
        this.branches = branches;
        this.refs = refs;
        this.seams = seams.getIfAvailable(() -> new CommitSeams() {});
        this.jdbc = jdbc;
        this.dataSource = dataSource;
        this.transactions = transactions;
        this.tx = new TransactionTemplate(transactions);
        this.audit = audit;
        this.platformAudit = platformAudit;
        this.probes = List.copyOf(probes);
        this.mapper = mapper;
        this.preview = preview;
        this.codeVersion = codeVersion(build.getIfAvailable(), git.getIfAvailable(), gitSha);
        this.tradingDryRunLimit = tradingDryRunLimit;
        this.dryRunLimit = dryRunLimit;
    }

    /**
     * The build's version and time and the commit's SHA (the image's, else the build's {@code git.properties}); null when
     * none of them is known, so a server that cannot tell its build apart never takes another build's dry run for its own.
     */
    static String codeVersion(BuildProperties build, GitProperties git, String imageGitSha) {
        String sha = imageGitSha != null && !imageGitSha.isBlank()
                ? imageGitSha.strip()
                : git == null ? null : git.getCommitId();
        if (build == null && sha == null) {
            return null;
        }
        return (build == null ? "-" : build.getVersion() + "@" + build.getTime()) + "|" + (sha == null ? "-" : sha);
    }

    /** The build this server runs, as a dry run stamps it; null when unknown. Named on a rehearsal (issue #138). */
    String build() {
        return codeVersion;
    }

    /** For a test of the time limit only. */
    void tradingDryRunLimit(Duration limit) {
        this.tradingDryRunLimit = limit;
    }

    /** For a test of a server with no build identity (null) only; answers the identity it had. */
    String buildIdentity(String identity) {
        String had = codeVersion;
        codeVersion = identity;
        return had;
    }

    private void requireKnownBuild() {
        if (codeVersion == null) {
            throw new ApiException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "build_unknown",
                    "Build unknown",
                    "This server cannot tell which build of the import code it runs, so it neither dry runs nor commits"
                            + " an import.");
        }
    }

    // ---------------------------------------------------------------------------------------------
    // The run and its states.
    // ---------------------------------------------------------------------------------------------

    @Override
    public Run open(UUID createdBy) {
        return open(createdBy, false);
    }

    @Override
    public Run open(UUID createdBy, boolean fabricated) {
        return tx.execute(s -> {
            UUID id = UUID.randomUUID();
            jdbc.sql("""
                            INSERT INTO import_runs (id, tenant_id, created_by, fabricated)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?)
                            """).params(id, createdBy, fabricated).update();
            audit.record(AuditLog.Entry.created(
                    "core.import_run.opened", "import_run", id, null, Map.of("status", RunStates.DRAFT)));
            return find(id, false);
        });
    }

    @Override
    public Run get(UUID runId) {
        return tx.execute(s -> find(runId, false));
    }

    @Override
    public List<Run> list() {
        return tx.execute(s -> {
            ImportJobs.Held held = ImportJobs.held(jdbc);
            return jdbc.sql("SELECT " + RUN_COLUMNS
                            + " FROM import_runs WHERE origin = 'framework' ORDER BY created_at DESC, id LIMIT 50")
                    .params(held.runParams())
                    .query(ImportRunService::run)
                    .list();
        });
    }

    @Override
    public Run transition(UUID runId, String status) {
        if (!RunStates.known(status) || RunStates.COMMIT_ONLY.contains(status)) {
            throw invalidTransition(
                    RunStates.known(status)
                            ? "A run is " + RunStates.words(status) + " only through the import itself."
                            : "That is not a state an import can be in.");
        }
        if (RunStates.SIGN_OFF_ONLY.contains(status)) {
            throw invalidTransition("A run is signed off only by the customer's sign-off of its reconciliation.");
        }
        if (RunStates.PURGE_ONLY.contains(status)) {
            throw invalidTransition("A run is purged only by the purge, which deletes its personal data (issue #139).");
        }
        return tx.execute(s -> {
            Run run = find(runId, true);
            if (!RunStates.allowed(run.status(), status)) {
                throw invalidTransition("The import is " + RunStates.words(run.status()) + ", so it cannot be "
                        + RunStates.words(status) + " now.");
            }
            // Ready means every file is read (spec section 3.11): a file not yet parsed, or refused, is parsed again or
            // cancelled first (#128).
            if (RunStates.READY.equals(status)
                    && jdbc.sql("""
                                    SELECT EXISTS (SELECT 1 FROM import_batches WHERE run_id = ? AND status IN ('uploaded', 'failed'))
                                    """).param(runId).query(Boolean.class).single()) {
                throw invalidTransition(
                        "A file of this import is not read yet or was refused; read it again or cancel it.");
            }
            // Ready means a stored dry run of the run as it is now, which did not fail and matched the preview (#132).
            if (RunStates.READY.equals(status)) {
                requireDryRun(runId, false);
                // And every policy decision the run needs, recorded (spec section 3.8, issue #133).
                requirePolicies(runId);
                // And no open issue of the template's ready-blocking codes on a row it keeps (issue #136).
                String blocker = preview.readyBlocker(runId).orElse(null);
                if (blocker != null) {
                    throw new ApiException(
                            HttpStatus.CONFLICT,
                            blocker,
                            "Import not ready",
                            "Rows of this import have the blocking issue " + blocker
                                    + "; leave them out or fix the files first.");
                }
            }
            setStatus(runId, status);
            audit(runId, "core.import_run.status_changed", Map.of("status", run.status()), Map.of("status", status));
            return find(runId, false);
        });
    }

    @Override
    public UUID addBatch(UUID runId, int seq) {
        return tx.execute(s -> {
            Run run = find(runId, true);
            requireBeforeCommit(run);
            UUID id = UUID.randomUUID();
            jdbc.sql("""
                            INSERT INTO import_batches (id, tenant_id, run_id, seq)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?)
                            """).params(id, runId, seq).update();
            return id;
        });
    }

    @Override
    public Run recordPreImportDump(UUID runId, String file, Instant takenAt, String sha256) {
        if (file == null
                || file.isBlank()
                || file.length() > 255
                || takenAt == null
                || sha256 == null
                || !SHA256.matcher(sha256).matches()) {
            throw ApiException.rule(
                    "invalid_pre_import_dump", "The dump needs a file name, the time it was taken and its SHA-256.");
        }
        return tx.execute(s -> {
            requireBeforeCommit(find(runId, true));
            // Another dump is not yet verified (issue #133).
            jdbc.sql("""
                            UPDATE import_runs SET pre_import_dump_file = ?, pre_import_dump_at = ?,
                                   pre_import_dump_sha256 = ?, pre_import_dump_verified_at = NULL,
                                   pre_import_dump_entries = NULL, version = version + 1, updated_at = now()
                             WHERE id = ?
                            """)
                    .params(file.strip(), Timestamp.from(takenAt), sha256, runId)
                    .update();
            audit(runId, "core.import_run.dump_recorded", Map.of(), Map.of("file", file.strip(), "sha256", sha256));
            return find(runId, false);
        });
    }

    // ---------------------------------------------------------------------------------------------
    // The verified dump, the policy decisions and the import_commit approval (issue #133).
    // JUSTIFICATION-A3: issue #133's new operations on the run, each its own method beside the dump's record.
    // ---------------------------------------------------------------------------------------------

    @Override
    public Run verifyPreImportDump(UUID runId, String sha256, int listedEntries) {
        if (sha256 == null || !SHA256.matcher(sha256).matches() || listedEntries <= 0) {
            throw ApiException.rule(
                    "invalid_pre_import_dump",
                    "The check needs the dump's SHA-256 and the number of entries pg_restore listed, above zero.");
        }
        return tx.execute(s -> {
            requireBeforeCommit(find(runId, true));
            String recorded = jdbc.sql("SELECT pre_import_dump_sha256 FROM import_runs WHERE id = ?")
                    .param(runId)
                    .query(String.class)
                    .optional()
                    .orElse(null);
            if (recorded == null) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "pre_import_dump_missing",
                        "No pre-import dump",
                        "Record the dump taken before the import first, then its check.");
            }
            if (!recorded.equals(sha256)) {
                throw ApiException.rule(
                        "pre_import_dump_differs",
                        "The SHA-256 checked is not the one of the dump recorded on the run.");
            }
            jdbc.sql("""
                            UPDATE import_runs SET pre_import_dump_verified_at = now(), pre_import_dump_entries = ?,
                                   version = version + 1, updated_at = now()
                             WHERE id = ?
                            """).params(listedEntries, runId).update();
            audit(runId, "core.import_run.dump_verified", Map.of(), Map.of("entries", listedEntries));
            return find(runId, false);
        });
    }

    @Override
    public Run recordPolicy(UUID runId, String key, PolicyDecision decision) {
        if (key == null || decision == null || decision.option() == null) {
            throw ApiException.rule("policy_option_unknown", "Say which decision was taken.");
        }
        String confirmation =
                decision.confirmation() == null ? "" : decision.confirmation().strip();
        if (decision.confirmedOn() == null
                || confirmation.length() < 3
                || confirmation.length() > 200
                || decision.recordedBy() == null) {
            throw ApiException.rule(
                    "policy_confirmation_required",
                    "Give the day the customer confirmed the decision and the reference of their confirmation.");
        }
        return tx.execute(s -> {
            Run run = find(runId, true);
            if (!List.of(RunStates.DRAFT, RunStates.UPLOADED, RunStates.IN_REVIEW)
                    .contains(run.status())) {
                throw invalidTransition("The import is " + RunStates.words(run.status())
                        + ", so its decisions can no longer be changed.");
            }
            ImportTemplate.Policy policy = preview.policies(runId).stream()
                    .filter(p -> p.key().equals(key))
                    .findFirst()
                    .orElseThrow(() -> ApiException.rule(
                            "policy_unknown", "The template of this import takes no decision " + key + "."));
            if (!policy.options().contains(decision.option())) {
                throw ApiException.rule(
                        "policy_option_unknown",
                        "The decision " + key + " is one of " + String.join(", ", policy.options()) + ".");
            }
            Map<String, Object> stored = new LinkedHashMap<>();
            stored.put("option", decision.option());
            stored.put("confirmed_on", decision.confirmedOn().toString());
            stored.put("confirmation", confirmation);
            stored.put("recorded_by", decision.recordedBy().toString());
            if (policy.exceptionOnly().contains(decision.option())) {
                // The dev lead's exception (spec section 3.8): a platform operator, and the day of the follow-up.
                if (decision.followUpOn() == null) {
                    throw ApiException.rule(
                            "policy_exception_required",
                            "This decision needs the dev lead's exception and the day of its follow-up.");
                }
                requireOperator(decision.exceptionBy(), "policy_exception_required");
                stored.put("exception_by", decision.exceptionBy().toString());
                stored.put("follow_up_on", decision.followUpOn().toString());
            }
            jdbc.sql("""
                            UPDATE import_runs SET policy = policy || jsonb_build_object(CAST(? AS text), CAST(? AS jsonb)),
                                   version = version + 1, updated_at = now()
                             WHERE id = ?
                            """).params(key, mapper.writeValueAsString(stored), runId).update();
            // The confirmation is typed text the purge hashes; the append-only audit, which is never purged, keeps only
            // that it was given and its length, never the text nor an unsalted hash of it (#139, review of #886, MF3).
            Map<String, Object> audited = new LinkedHashMap<>(stored);
            audited.remove("confirmation");
            audited.put("confirmation_given", true);
            audited.put("confirmation_length", confirmation.length());
            audit(runId, "core.import_run.policy_recorded", Map.of(), Map.of("policy", key, "decision", audited));
            return find(runId, false);
        });
    }

    /**
     * Refuses a run that needs a policy decision it has not recorded (spec section 3.8): 409 with the policy's own code,
     * {@code CREDIT_DECISION_MISSING} for the receivable decision. Inside the caller's transaction.
     */
    private void requirePolicies(UUID runId) {
        Set<String> recorded = new HashSet<>(jdbc.sql("SELECT jsonb_object_keys(policy) FROM import_runs WHERE id = ?")
                .param(runId)
                .query(String.class)
                .list());
        List<ImportTemplate.Policy> missing = preview.missingPolicies(runId, recorded);
        if (!missing.isEmpty()) {
            ImportTemplate.Policy first = missing.getFirst();
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    first.missingCode(),
                    "Decision missing",
                    "Rows of this import need the " + first.key().replace('_', ' ')
                            + " decision; record the option the customer confirmed first.");
        }
    }

    @Override
    public UUID requestCommit(UUID runId) {
        requireNoTransaction();
        UUID maker = CurrentPrincipal.require().userId();
        return tx.execute(s -> {
            Run run = find(runId, true);
            if (!RunStates.READY.equals(run.status())) {
                throw invalidTransition("Only an import that is ready can be asked to commit; this one is "
                        + RunStates.words(run.status()) + ".");
            }
            requireCommitPossible(run);
            requirePolicies(runId);
            UUID branch = branches.all().stream()
                    .filter(Branches.Branch::headOffice)
                    .findFirst()
                    .or(() -> branches.all().stream().findFirst())
                    .map(Branches.Branch::id)
                    .orElseThrow(() -> new IllegalStateException("a business without a branch"));
            long files = jdbc.sql(
                            "SELECT count(*) FROM import_batches WHERE run_id = ? AND status IN ('pending', 'parsed')")
                    .param(runId)
                    .query(Long.class)
                    .single();
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("run_id", runId.toString());
            payload.put("batches", files);
            payload.put(
                    ApprovalAction.CHECKER_NOTICE,
                    "This writes " + files + " checked files of customer data into the business's records and opening"
                            + " balances. It cannot be undone except by restoring the dump taken before it.");
            // The request is recorded on the run without a new version, so the request's subject version is the run's.
            jdbc.sql("""
                            UPDATE import_runs SET commit_requested_by = ?, commit_requested_at = now(),
                                   commit_approval_id = NULL, commit_approved_by = NULL, commit_approved_at = NULL,
                                   commit_approved_version = NULL
                             WHERE id = ?
                            """).params(maker, runId).update();
            // The rule is read once and passed (ADR-091); import_commit is not switchable, so it always waits.
            Approvals.Rule rule = approvals.rule(ImportCommitAction.TYPE);
            Approvals.Outcome outcome = approvals.request(
                    new Approvals.ActionRequest(
                            ImportCommitAction.TYPE, branch, runId, run.version(), null, null, payload),
                    rule);
            if (outcome.executed()) {
                throw new IllegalStateException("import_commit ran without a checker");
            }
            audit(
                    runId,
                    "core.import_run.commit_requested",
                    Map.of(),
                    Map.of("approval_id", String.valueOf(outcome.approvalId())));
            return outcome.approvalId();
        });
    }

    /** The run's version under its lock, for the approval of its import_commit request; empty when the business holds no such run. */
    Optional<Integer> version(UUID runId) {
        return jdbc.sql("SELECT version FROM import_runs WHERE id = ? FOR UPDATE")
                .param(runId)
                .query(Integer.class)
                .optional();
    }

    /**
     * The approval of import_commit, inside the approval's transaction (ADR-015): marks the run approved at its next
     * version, which the commit's start requires. The database refuses a checker who is the maker
     * ({@code import_runs_commit_checker_not_maker}). A run no longer ready fails the approval, which stays pending with the
     * error (FR-APR-06).
     */
    void commitApproved(UUID runId, UUID approvalId, UUID maker, UUID checker) {
        Run run = find(runId, true);
        if (!RunStates.READY.equals(run.status())) {
            throw invalidTransition(
                    "The import is " + RunStates.words(run.status()) + ", so it cannot be approved now.");
        }
        jdbc.sql("""
                        UPDATE import_runs SET commit_requested_by = ?, commit_approval_id = ?, commit_approved_by = ?,
                               commit_approved_at = now(), commit_approved_version = version + 1, version = version + 1,
                               updated_at = now()
                         WHERE id = ?
                        """).params(maker, approvalId, checker, runId).update();
        audit(runId, "core.import_run.commit_approved", Map.of(), Map.of("approval_id", approvalId.toString()));
    }

    /** Refuses an id that is not an active platform operator's (review of #736, comment on #133): 403. */
    private void requireOperator(UUID platformUserId, String code) {
        boolean active = platformUserId != null
                && jdbc.sql("SELECT EXISTS (SELECT 1 FROM platform_users WHERE id = ? AND is_active)")
                        .param(platformUserId)
                        .query(Boolean.class)
                        .single();
        if (!active) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN, code, "Platform operator required", "Only an active platform operator may.");
        }
    }

    @Override
    public Run requestHalt(UUID runId) {
        return tx.execute(s -> {
            Run run = find(runId, true);
            if (!RunStates.COMMITTING.equals(run.status())) {
                throw invalidTransition("Only an import being imported can be stopped; this one is "
                        + RunStates.words(run.status()) + ".");
            }
            jdbc.sql(
                            "UPDATE import_runs SET halt_requested = true, version = version + 1, updated_at = now() WHERE id = ?")
                    .param(runId)
                    .update();
            audit(runId, "core.import_run.halt_requested", Map.of(), Map.of("halt_requested", true));
            return find(runId, false);
        });
    }

    // ---------------------------------------------------------------------------------------------
    // The trading tenant override: set by one operator, approved by another.
    // ---------------------------------------------------------------------------------------------

    @Override
    public Run allowTradingTenant(UUID runId, UUID platformUserId, String reason) {
        String why = reason == null ? "" : reason.strip();
        if (why.length() < 5 || why.length() > 500) {
            throw ApiException.rule("reason_required", "Say why this business may be imported into while it trades.");
        }
        return tx.execute(s -> {
            requireBeforeCommit(find(runId, true));
            requireOperator(platformUserId, "operator_required");
            // Setting it again clears an earlier approval: the checker approves the reason now on the run.
            jdbc.sql("""
                            UPDATE import_runs SET allow_trading_tenant = true, allow_trading_reason = ?,
                                   allow_trading_set_by = ?, allow_trading_approved_by = NULL,
                                   version = version + 1, updated_at = now()
                             WHERE id = ?
                            """).params(why, platformUserId, runId).update();
            audit.record(
                    new AuditLog.Entry(
                            "core.import_run.trading_override_set",
                            "import_run",
                            runId,
                            null,
                            Map.of(),
                            // Typed text the purge hashes on the run; the append-only audit, never purged, keeps only
                            // that a reason was given and its length, never an unsalted hash (review of #886, MF3).
                            Map.of("allow_trading_tenant", true, "reason_given", true, "reason_length", why.length())),
                    platformUserId,
                    "platform");
            return find(runId, false);
        });
    }

    @Override
    public Run approveTradingTenant(UUID runId, UUID platformUserId) {
        return tx.execute(s -> {
            Run run = find(runId, true);
            requireBeforeCommit(run);
            requireOperator(platformUserId, "operator_required");
            if (!run.allowTradingTenant()) {
                throw invalidTransition("No trading override is set on this run.");
            }
            if (platformUserId.equals(run.allowTradingSetBy())) {
                throw new ApiException(
                        HttpStatus.FORBIDDEN,
                        "self_approval_forbidden",
                        "Self approval forbidden",
                        "The operator who set the override cannot approve it.");
            }
            jdbc.sql("""
                            UPDATE import_runs SET allow_trading_approved_by = ?, version = version + 1, updated_at = now()
                             WHERE id = ?
                            """).params(platformUserId, runId).update();
            audit.record(
                    new AuditLog.Entry(
                            "core.import_run.trading_override_approved",
                            "import_run",
                            runId,
                            null,
                            Map.of(),
                            Map.of("allow_trading_approved", true)),
                    platformUserId,
                    "platform");
            return find(runId, false);
        });
    }

    // ---------------------------------------------------------------------------------------------
    // The commit.
    // ---------------------------------------------------------------------------------------------

    @Override
    public CommitOutcome commit(UUID runId) {
        return commit(runId, null);
    }

    // JUSTIFICATION-A3: issue #138's rehearsal reuses this commit, with its database guard beside it.
    /**
     * The rehearsal's commit (issue #138, ADR-027 decision 9): this same commit, in the throwaway database the rehearsal
     * restored from last night's backup, without the checker's approval and the pre-import dump, which guard a live
     * database and mean nothing in one that is dropped next. Every other guard holds. Refused with
     * {@code not_a_rehearsal_database} in a database that does not hold the rehearsal's one-time token, the live one first.
     */
    CommitOutcome commitRehearsal(UUID runId, String token) {
        if (token == null || token.isBlank()) {
            throw notRehearsalDatabase();
        }
        return commit(runId, token);
    }

    /**
     * Refuses unless this database holds the rehearsal's token (issue #138): the table {@code bms_rehearsal_marker} is made
     * only by {@code deploy/restore-drill.sh --rehearse-import}, in its throwaway database, never by a migration.
     */
    void requireRehearsalDatabase(String token) {
        boolean marked = token != null
                && token.length() >= 32
                && Boolean.TRUE.equals(jdbc.sql("SELECT to_regclass('public.bms_rehearsal_marker') IS NOT NULL")
                        .query(Boolean.class)
                        .single())
                && jdbc.sql("SELECT count(*) FROM public.bms_rehearsal_marker WHERE token = ?")
                                .param(token)
                                .query(Long.class)
                                .single()
                        == 1;
        if (!marked) {
            throw notRehearsalDatabase();
        }
    }

    private static ApiException notRehearsalDatabase() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "not_a_rehearsal_database",
                "Not a rehearsal database",
                "A rehearsal commits only in the throwaway database deploy/restore-drill.sh --rehearse-import made.");
    }

    private CommitOutcome commit(UUID runId, String rehearsalToken) {
        requireNoTransaction();
        requireKnownBuild();
        try (LoopClaim claim = claimLoop()) {
            begin(runId, rehearsalToken);
            return writeBatches(runId, claim);
        }
    }

    /** The guards and the move to {@code committing}, with the commit's refusals; the loop is already claimed. */
    private void begin(UUID runId, String rehearsalToken) {
        List<String> trading;
        try {
            trading = tx.execute(s -> start(runId, rehearsalToken));
        } catch (DuplicateKeyException e) {
            // import_runs_one_committing: another run of this business is committing.
            throw importInProgress();
        }
        if (!trading.isEmpty()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "TENANT_TRADING",
                    "Business already trades",
                    "The tenant already has live transactions (" + String.join(", ", trading)
                            + "); an import needs the trading override.");
        }
    }

    // JUSTIFICATION-A3: issue #141's portal start and resume: the guards in the request, the batches after.
    @Override
    public void startCommit(UUID runId, UUID platformUserId, Consumer<Work> background) {
        requireNoTransaction();
        requireKnownBuild();
        LoopClaim claim = claimLoop();
        try {
            tx.executeWithoutResult(s -> requireOperator(platformUserId, "operator_required"));
            begin(runId, null);
        } catch (RuntimeException e) {
            claim.close();
            throw e;
        }
        handOff(runId, claim, background);
    }

    @Override
    public void startResume(UUID runId, UUID platformUserId, Consumer<Work> background) {
        requireNoTransaction();
        requireKnownBuild();
        LoopClaim claim = claimLoop();
        try {
            tx.executeWithoutResult(s -> requireOperator(platformUserId, "operator_required"));
            prepareResume(runId);
        } catch (RuntimeException e) {
            claim.close();
            throw e;
        }
        handOff(runId, claim, background);
    }

    /**
     * Gives the batches and the loop claim to the caller's thread; the work gives the claim back when it ends, and closing
     * the work gives it back if it never ran (issue #897). A background that throws or fails to start its thread (an Error
     * too) gives it back here, in the finally.
     */
    private void handOff(UUID runId, LoopClaim claim, Consumer<Work> background) {
        boolean handed = false;
        // The loop's own token, locked by the claim's session before it is written, as a background job's is (#922,
        // startJob): a loop whose process dies reads as stopped by itself, interrupted (V156, issue #896).
        UUID token = UUID.randomUUID();
        try {
            claim.holdJob(token);
            // clock_timestamp(), read after the lock was taken, never the transaction's start: a read's look at the
            // locks that missed this lock is earlier than this time (#927, ImportJobs.LOOP_ALIVE).
            tx.executeWithoutResult(s -> jdbc.sql("""
                            UPDATE import_runs SET loop_token = ?, loop_started_at = clock_timestamp(), loop_stopped_at = NULL,
                                   loop_stopped_code = NULL
                             WHERE id = ?
                            """).params(token, runId).update());
            background.accept(new Work() {
                @Override
                public CommitOutcome get() {
                    try (claim) {
                        // Stamped in the finally, for an Error too, as a background job's end is (#922): null when the
                        // loop ended as asked (committed, the stop button, the kill switch).
                        String[] code = {ImportJobs.FAILED};
                        try {
                            CommitOutcome outcome = writeBatches(runId, claim);
                            code[0] = claim.lost;
                            return outcome;
                        } catch (RuntimeException e) {
                            code[0] = ImportJobs.code(runId, "commit loop", e);
                            throw e;
                        } finally {
                            loopEnded(runId, token, code[0]);
                        }
                    }
                }

                @Override
                public void close() {
                    claim.close();
                }
            });
            handed = true;
        } finally {
            if (!handed) {
                claim.close();
            }
        }
    }

    // JUSTIFICATION-A3: issue #896 stamps how a portal loop ended and tells the operators, as the purge does for #886.
    /**
     * The end of a portal commit or resume loop (issue #896, V156), while its claim is still held. {@code code} null (it
     * ended as asked): its token is cleared. Otherwise, in one transaction, the run is stamped stopped by itself with the
     * time and the code and the operators' chat is told through the outbox, as the purge tells it of a missed warning
     * (#886): ids, the slug, the day, the time and a fixed sentence for the code, never a message. Both name the loop's
     * token, so a loop that lost its claim never marks a run a newer resume owns, and the notice is keyed by the token, so
     * a loop is announced once. A stamp that cannot be written is logged by its class only and not thrown over the loop's
     * own failure: the claim's close then drops the token's lock and the run reads interrupted.
     */
    private void loopEnded(UUID runId, UUID token, String code) {
        try {
            tx.executeWithoutResult(s -> {
                if (code == null) {
                    jdbc.sql("UPDATE import_runs SET loop_token = NULL WHERE id = ? AND loop_token = ?")
                            .params(runId, token)
                            .update();
                    return;
                }
                Optional<Instant> at = jdbc.sql("""
                                UPDATE import_runs SET loop_token = NULL, loop_stopped_at = now(), loop_stopped_code = ?
                                 WHERE id = ? AND loop_token = ? AND status = 'committing'
                                RETURNING loop_stopped_at
                                """)
                        .params(code, runId, token)
                        .query((rs, n) -> rs.getTimestamp(1).toInstant())
                        .optional();
                if (at.isEmpty()) {
                    // A run no longer committing (committed before the reconciliation failed) keeps no stop.
                    jdbc.sql("UPDATE import_runs SET loop_token = NULL WHERE id = ? AND loop_token = ?")
                            .params(runId, token)
                            .update();
                    return;
                }
                CurrentTenant.Profile business = tenant.profile();
                java.time.ZonedDateTime local = at.get()
                        .atZone(business.timezone() == null ? BusinessClock.DEFAULT_ZONE : business.timezone())
                        .truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
                Map<String, String> params = new LinkedHashMap<>();
                params.put("run", runId.toString());
                params.put("business", business.slug());
                params.put("day", DayWords.of(local.toLocalDate()));
                // The business's time with its zone, so no operator reads it as their own (review of 09d09be).
                params.put("time", local.toLocalTime() + " " + local.getZone().getId());
                params.put("reason", stopSentence(code));
                outbox.enqueue(new Outbox.Message(
                        Outbox.TELEGRAM,
                        Outbox.OPERATOR_CHAT,
                        COMMIT_STOPPED,
                        params,
                        COMMIT_STOPPED + ":" + runId + ":" + token));
            });
        } catch (RuntimeException e) {
            // Only a RuntimeException is caught: an Error here (out of memory, say) goes up in place of the loop's own
            // throwable and the stamp's transaction rolls back; the claim's close then drops the token's lock, so
            // the run still reads interrupted (review of c93bd8e).
            log.warn(
                    "import commit loop of run {} not stamped: {}",
                    runId,
                    e.getClass().getSimpleName());
        }
    }

    /** The template of the operators' notice of a loop that stopped by itself (issue #896). */
    static final String COMMIT_STOPPED = "imports.commit_stopped";

    /** The fixed sentence of the notice for a stop's code: written here, never taken from the exception (#896). */
    static String stopSentence(String code) {
        return switch (code) {
            case ImportJobs.FAILED -> "a file failed with an unexpected error";
            case "claim_not_held", "claim_connection_lost" -> "it lost its hold on the business (" + code + ")";
            case IMPORT_BUSY -> "another large import was being written (import_busy)";
            default -> "a file was refused with code " + code;
        };
    }

    // JUSTIFICATION-A3: issue #922 starts the check and the dry run as startCommit starts a commit: claimed, then
    // handed on.
    /**
     * A background check or dry run (issue #922, {@link ImportJobs}): in the caller's thread the business's loop is claimed
     * (409 {@code IMPORT_IN_PROGRESS} at once while any check, dry run, commit or resume of it is alive), the run's state
     * checked for the kind and the job recorded on the run with a token of its own, whose lock the claim's session takes;
     * then the work (the check, given a probe of the claim to call before it writes, or the dry run under this claim when
     * {@code check} is null) goes to {@code background}. It holds the claim until it ends and always stamps how it ended,
     * {@code failed} for an {@link Error} too; a background that throws gives the claim back here, and the run reads
     * interrupted, as one whose stamp could not be written.
     */
    void startJob(UUID runId, UUID by, String kind, Consumer<Runnable> check, Consumer<Runnable> background) {
        requireNoTransaction();
        boolean dry = check == null;
        if (dry) {
            requireKnownBuild();
        }
        // A check or dry run whose claim was lost (an idle or network timeout ended its connection) writes nothing: a
        // new one may already own the business, as the commit loop's probe decides before each batch (review of
        // 3d86d31; the dry run's stored report, review of 761939f).
        startJob(
                runId,
                by,
                kind,
                dry ? this::requireDryRunPossible : run -> ValidationService.requireOpen(run.status()),
                Map.of("kind", kind),
                claim -> dry ? () -> dryRunClaimed(runId, by, claim) : () -> check.accept(claim::requireHeld),
                background);
    }

    // JUSTIFICATION-A3: issue #874 starts the sign-off in the background the way #922 starts the check, not a new way.
    /**
     * The customer's sign-off in the background (issue #874, {@link ImportJobs#startSignOff}): the same claim, token lock and
     * stamped outcome as a check, for a run that is {@code committed}. {@code intent} is the audit row's detail of what the
     * signer asked for, never the typed name; {@code work} is given the probe of the claim to call before it writes.
     */
    void startSignOffJob(
            UUID runId, UUID by, Map<String, Object> intent, Consumer<Runnable> work, Consumer<Runnable> background) {
        requireNoTransaction();
        startJob(
                runId,
                by,
                ImportJobs.SIGN_OFF,
                run -> {
                    if (!RunStates.COMMITTED.equals(run.status())) {
                        throw ReconciliationService.notCommitted(run.status());
                    }
                },
                intent,
                claim -> () -> work.accept(claim::requireHeld),
                background);
    }

    private void startJob(
            UUID runId,
            UUID by,
            String kind,
            Consumer<Run> require,
            Map<String, Object> started,
            java.util.function.Function<LoopClaim, Runnable> claimed,
            Consumer<Runnable> background) {
        LoopClaim claim = claimLoop();
        UUID token = UUID.randomUUID();
        try {
            claim.holdJob(token);
            tx.executeWithoutResult(s -> {
                require.accept(find(runId, true));
                // clock_timestamp() after the lock, as handOff's loop_started_at (#927, ImportJobs.ALIVE).
                jdbc.sql("""
                                UPDATE import_runs SET job_kind = ?, job_by = ?, job_started_at = clock_timestamp(), job_finished_at = NULL,
                                       job_failure_code = NULL, job_token = ?
                                 WHERE id = ?
                                """).params(kind, by, token, runId).update();
                // Who started it, in the request: the work runs as the system on its own thread (#922).
                audit(runId, "core.import_run.job_started", Map.of(), started);
            });
        } catch (RuntimeException e) {
            claim.close();
            throw e;
        }
        Runnable work = claimed.apply(claim);
        boolean handed = false;
        try {
            background.accept(() -> {
                try (claim) {
                    String[] code = {ImportJobs.FAILED};
                    try {
                        code[0] = ImportJobs.outcome(runId, kind, work);
                    } finally {
                        // Written for an Error too, so it never reads interrupted while this process lives; committed
                        // before the claim's close gives the token's lock back, the order a read relies on (#927).
                        tx.executeWithoutResult(
                                s -> jdbc.sql("""
                                        UPDATE import_runs SET job_finished_at = now(), job_failure_code = ?
                                         WHERE id = ? AND job_token = ? AND job_finished_at IS NULL
                                        """).params(code[0], runId, token).update());
                    }
                }
            });
            handed = true;
        } finally {
            if (!handed) {
                claim.close();
            }
        }
    }

    /**
     * The guards and the move to {@code committing}, in one transaction. Returns the areas that trade when the guard
     * refuses, so the refusal's audit row commits before the caller throws; empty when the run moved on.
     */
    private List<String> start(UUID runId, String rehearsalToken) {
        boolean rehearsal = rehearsalToken != null;
        if (rehearsal) {
            requireRehearsalDatabase(rehearsalToken);
        }
        Run run = find(runId, true);
        if (RunStates.COMMITTING.equals(run.status())) {
            throw importInProgress();
        }
        if (!RunStates.READY.equals(run.status())) {
            throw invalidTransition(
                    "Only an import that is ready can start; this one is " + RunStates.words(run.status()) + ".");
        }
        requireCommitPossible(run, rehearsal);
        // The run cannot change once ready, so this holds; checked again so no path commits without its dry run (#132),
        // and only with the writers the dry run rehearsed (Lead ruling 4 on #869).
        requireDryRun(runId, true);
        // Every policy decision the run needs (spec section 3.8, issue #133), as ready checked it.
        requirePolicies(runId);
        List<String> trading = tradingAreas();
        if (!trading.isEmpty() && !run.tradingOverrideApproved()) {
            audit(
                    runId,
                    "core.import_run.commit_refused",
                    Map.of(),
                    Map.of("code", "TENANT_TRADING", "areas", trading));
            return trading;
        }
        // The maker's import_commit, approved by a different user, for the run as it is now (issue #133, ADR-015); a
        // rehearsal's throwaway database has no checker to ask (issue #138).
        if (!rehearsal && !run.commitApproved()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "commit_not_approved",
                    "Commit not approved",
                    run.commitApprovedBy() == null
                            ? "The import's commit needs a request and a second person's approval first."
                            : "The import changed after its commit was approved; ask for the approval again.");
        }
        // A run of the command a killed process left committing past its lease is taken over (issue #876); a live one
        // keeps the business's one committing run, and this one is refused below.
        commandRuns.takeOverExpired(runId);
        setStatus(runId, RunStates.COMMITTING);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("status", RunStates.COMMITTING);
        if (!trading.isEmpty()) {
            after.put("trading_override_used", true);
            after.put("areas", trading);
        }
        if (rehearsal) {
            after.put("rehearsal", true);
        }
        audit(runId, "core.import_run.status_changed", Map.of("status", RunStates.READY), after);
        return List.of();
    }

    /** The areas in which the business already trades, by every {@link LiveRecordProbe}; empty when it does not. */
    private List<String> tradingAreas() {
        return probes.stream()
                .filter(LiveRecordProbe::hasLiveRecords)
                .map(LiveRecordProbe::area)
                .sorted()
                .toList();
    }

    @Override
    public CommitOutcome resume(UUID runId) {
        requireNoTransaction();
        requireKnownBuild();
        // A live commit loop owns the business's loop lock, inside a batch and between two: going on now would clear
        // the operator's halt under it, and the halt would be lost (reviews of #736, issue #779).
        try (LoopClaim claim = claimLoop()) {
            prepareResume(runId);
            return writeBatches(runId, claim);
        }
    }

    /** The resume's guards and the cleared halt, in one transaction; the loop is already claimed. */
    private void prepareResume(UUID runId) {
        tx.executeWithoutResult(s -> {
            Run run = find(runId, true);
            if (!RunStates.COMMITTING.equals(run.status())) {
                throw invalidTransition(
                        "Only an import being imported can go on; this one is " + RunStates.words(run.status()) + ".");
            }
            requireCommitPossible(run);
            // A resume goes on with a commit that was approved (Lead ruling 8 on #872); the run's version
            // moves with its own commit, so the approval is required, not its version.
            if (run.commitApprovedBy() == null) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "commit_not_approved",
                        "Commit not approved",
                        "This import's commit has no second person's approval, so it does not go on.");
            }
            // The run's own commits make its dry run's stamp differ now, so the build and the writers are checked
            // again: a resume goes on only on the build, and with the writers, the dry run rehearsed for the
            // batches left (Lead ruling 4 and the review of d8d1e5b on #869).
            requireSameWriters(runId);
            // A dry run of the batches left, taken for a new build, must not have failed and must have matched the
            // preview, as ready requires (review of 1c607ea on #869); on the normal path ready already did.
            Optional<DryRun> dry = storedDryRun(runId);
            if (dry.map(d -> d.report().failure() != null).orElse(false)) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "dry_run_failed",
                        "Dry run failed",
                        "The last dry run of this import stopped at a batch; fix the cause and run it again.");
            }
            if (dry.map(d -> !d.previewMatches()).orElse(false)) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "preview_differs",
                        "Preview differs",
                        "The balances of the last dry run differ from the preview's; the import does not go on.");
            }
            // The trading guard is not asked again: it was passed when the run started, and the batches this run
            // already committed are the business's records now.
            // A resume clears the stop a loop stamped or left behind (V156, issue #896); the portal's takes a new
            // token.
            jdbc.sql("""
                            UPDATE import_runs SET halt_requested = false, version = version + 1, updated_at = now(),
                                   loop_token = NULL, loop_stopped_at = NULL, loop_stopped_code = NULL
                             WHERE id = ?
                            """).param(runId).update();
            audit(runId, "core.import_run.resumed", Map.of(), Map.of("halt_requested", false));
        });
    }

    // ---------------------------------------------------------------------------------------------
    // The dry run and the stored reports (issue #132).
    // ---------------------------------------------------------------------------------------------

    // JUSTIFICATION-A3: issue #132's dry run, the commit's batch code inside one outer transaction rolled back.
    /**
     * The stamp of a run's inputs: an MD5 over the application's version and commit, the cutover moment and policy
     * decisions, every batch (status, file, mapping version, parse, rows), every issue (status, version, resolution),
     * every resolution, every staged row's review columns and typed values, and the last batch any run of the business
     * committed. Anything a commit reads from the staging area, another build of the templates' code, and another run's
     * commit into the business change it; the dry run's own writes are rolled back and never do. Every part is written with
     * a marker for NULL, so no two different inputs give the same text.
     */
    private static final String STAMP = """
            SELECT md5(concat_ws('#', ?,
                     (SELECT concat_ws('|', coalesce(cutover_at::text, '-'), policy::text) FROM import_runs WHERE id = ?),
                     coalesce((SELECT string_agg(concat_ws('|', b.id, b.seq, b.status, coalesce(b.source_sha256, '-'),
                                                  coalesce(b.mapping_id::text, '-'), coalesce(b.mapping_source, '-'),
                                                  coalesce(b.template_key, '-'), coalesce(b.template_version::text, '-'),
                                                  coalesce(b.parsed_at::text, '-'), coalesce(b.row_count::text, '-')),
                                        ',' ORDER BY b.seq, b.id)
                                 FROM import_batches b WHERE b.run_id = ?), '-'),
                     coalesce((SELECT string_agg(concat_ws('|', i.id, i.status, i.version,
                                                  coalesce(i.resolution_id::text, '-'), i.ask_customer), ',' ORDER BY i.id)
                                 FROM import_issues i JOIN import_batches b ON b.id = i.batch_id WHERE b.run_id = ?), '-'),
                     coalesce((SELECT string_agg(r.id::text, ',' ORDER BY r.id)
                                 FROM import_issue_resolutions r WHERE r.run_id = ?), '-'),
                     coalesce((SELECT string_agg(concat_ws('|', w.id, coalesce(w.excluded_by::text, '-'),
                                                  coalesce(w.linked_row_id::text, '-'),
                                                  coalesce(w.linked_member_id::text, '-'), coalesce(w.source_ref, '-'),
                                                  coalesce(md5(w.normalised::text), '-')), ',' ORDER BY w.id)
                                 FROM import_rows w JOIN import_batches b ON b.id = w.batch_id WHERE b.run_id = ?), '-'),
                     coalesce((SELECT max(c.committed_at)::text FROM import_batches c WHERE c.status = 'committed'), '-')))
            """;

    private String stamp(UUID runId) {
        return jdbc.sql(STAMP)
                .params(rehearsal(writersIdentity(runId)), runId, runId, runId, runId, runId)
                .query(String.class)
                .single();
    }

    /**
     * The identity of the writers the commit would resolve for the run's batches (Lead ruling 4 on #869), part of the stamp:
     * a template or loader changed since the dry run makes it stop counting. A run with a batch read without a mapping has
     * none; its dry run is refused, so it never has a stamp to compare.
     */
    /** What a dry run rehearses: a first line naming the build, then the writers' lines, one per batch. */
    private String rehearsal(String writers) {
        return "build " + codeVersion + "\n" + writers;
    }

    private String writersIdentity(UUID runId) {
        try {
            return preview.writers(runId).identity();
        } catch (ApiException e) {
            return "no writers: " + e.code();
        }
    }

    @Override
    public DryRun dryRun(UUID runId, UUID by) {
        requireNoTransaction();
        if (by == null) {
            throw new IllegalArgumentException("a dry run needs who runs it");
        }
        requireKnownBuild();
        try (LoopClaim claim = claimLoop()) {
            return dryRunClaimed(runId, by, claim);
        }
    }

    /**
     * The dry run under the business's loop claim its caller holds: the request's, or a background job's (#922). The
     * claim is probed before the report is stored, so a dry run whose claim was lost never overwrites a newer one's.
     */
    private DryRun dryRunClaimed(UUID runId, UUID by, LoopClaim claim) {
        // The dry run's time is stored with its report for the run's metrics (issue #140).
        long started = System.nanoTime();
        String[] inputs = new String[2];
        List<CommitReport> parts = new ArrayList<>();
        String[] failure = new String[1];
        // The business's commit loop is held for the whole dry run, as a commit holds it, and each batch takes the
        // business's import key with pg_try_advisory_xact_lock (Lead ruling 5 on #869). A commit or resume of the
        // business meanwhile is answered at once with IMPORT_IN_PROGRESS, and so is this dry run while one runs:
        // neither ever waits on the other until a statement timeout.
        {
            // The trading guard of the commit, asked before the dry run holds any row (review of d8d1e5b on #869): the
            // writers' postings lock the business's ledger and stock rows until the outer rollback, so a business that
            // trades is dry run only under the approved override, and then within a time limit, past which every
            // statement of the dry run is refused and its staff's postings wait no longer.
            boolean trading = Boolean.TRUE.equals(tx.execute(s -> {
                Run run = find(runId, false);
                requireDryRunPossible(run);
                List<String> areas = tradingAreas();
                // A run being imported passed the guard when it started, and its own batches are the business's
                // records now; it is dry run again only for a resume on a new build, within the limit all the same.
                if (!areas.isEmpty() && !run.tradingOverrideApproved() && !RunStates.COMMITTING.equals(run.status())) {
                    // As the commit's start refuses it, but with nothing audited: the dry run writes nothing.
                    throw new ApiException(
                            HttpStatus.CONFLICT,
                            "TENANT_TRADING",
                            "Business already trades",
                            "The tenant already has live transactions (" + String.join(", ", areas)
                                    + "); a dry run of an import into it needs the approved trading override.");
                }
                return !areas.isEmpty();
            }));
            // Every dry run is bounded, so one into a business whose staff begin to post while it runs still ends
            // (review of 1c607ea); one into a business already trading, more tightly.
            TransactionTemplate outerTx = new TransactionTemplate(transactions);
            long limitSeconds = Math.max(1, (trading ? tradingDryRunLimit : dryRunLimit).toSeconds());
            outerTx.setTimeout(Math.toIntExact(limitSeconds));
            long deadline = System.nanoTime() + Duration.ofSeconds(limitSeconds).toNanos();
            outerTx.executeWithoutResult(outer -> {
                // Rolled back whatever happens inside: the dry run writes nothing (spec section 3.6).
                outer.setRollbackOnly();
                requireDryRunPossible(find(runId, false));
                // The writers the commit resolves, never a caller's (Lead ruling 4 on #869). They are read before any
                // batch, with the run's personal values, so a failure here is the dry run's, never a batch's.
                PreviewService.Writers writers = preview.writers(runId);
                inputs[0] = stamp(runId);
                inputs[1] = rehearsal(writers.identity());
                PreviewService.RunPrivacy privacy = preview.privacy(runId);
                for (PendingBatch batch : ordered(pending(runId), writers)) {
                    try {
                        CommitReport part = writeBatch(runId, batch, writers, limitSeconds, privacy);
                        if (part != null) {
                            parts.add(part);
                        }
                    } catch (ApiException e) {
                        if ("IMPORT_IN_PROGRESS".equals(e.code()) || IMPORT_BUSY.equals(e.code())) {
                            // The business's import key is taken, or the platform's large-batch key (#900): answered
                            // at once, nothing stored (Lead ruling 5).
                            throw e;
                        }
                        failure[0] = refused(batch.seq(), e);
                        break;
                    } catch (RuntimeException e) {
                        // As a real run, the first batch that fails stops it; the report names the batch and the kind
                        // of failure, never the message, which may quote a row. The outer transaction is rolled back.
                        failure[0] = System.nanoTime() - deadline >= 0
                                ? "batch " + batch.seq() + " stopped at the time limit of a dry run"
                                        + (trading ? " into a trading business" : "") + " (" + limitSeconds + "s)"
                                : "batch " + batch.seq() + " failed ("
                                        + e.getClass().getSimpleName() + ")";
                        break;
                    }
                }
            });
        }
        CommitReport.Builder whole = new CommitReport.Builder(null);
        parts.forEach(whole::add);
        if (failure[0] != null) {
            whole.fail(failure[0]);
        }
        CommitReport report = whole.build(CommitReport.DRY_RUN);
        boolean matches = sameBalances(preview.preview(runId).balances(), report.balances());
        DryRun stored = tx.execute(s -> {
            claim.requireHeld();
            requireDryRunPossible(find(runId, true));
            if (!inputs[0].equals(stamp(runId))) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "run_changed",
                        "Import changed",
                        "A file, mapping or review decision of this import changed while the dry run ran; run it again.");
            }
            jdbc.sql("""
                            UPDATE import_runs SET dry_run_report = CAST(? AS jsonb), dry_run_at = now(), dry_run_by = ?,
                                   dry_run_stamp = ?, dry_run_preview_matches = ?, dry_run_writer = ?, dry_run_ms = ?,
                                   version = version + 1, updated_at = now()
                             WHERE id = ?
                            """)
                    .params(
                            mapper.writeValueAsString(report),
                            by,
                            inputs[0],
                            matches,
                            inputs[1],
                            MetricsService.millisSince(started),
                            runId)
                    .update();
            return storedDryRun(runId).orElseThrow();
        });
        // The run, the counts and the outcome only: never a file name, an anomaly or a value.
        log.info(
                "import run {} dry run: {} batches, {} anomalies, {} journals, failed {}, preview matches {}",
                runId,
                parts.size(),
                report.anomalies().size(),
                report.journals().size(),
                failure[0] != null,
                matches);
        return stored;
    }

    @Override
    public Optional<DryRun> dryRunReport(UUID runId) {
        TenantContext.require();
        return tx.execute(s -> {
            find(runId, false);
            return storedDryRun(runId);
        });
    }

    @Override
    public CommitReport commitReport(UUID runId) {
        TenantContext.require();
        return tx.execute(s -> {
            find(runId, false);
            CommitReport.Builder whole = new CommitReport.Builder(null);
            // A batch committed before V142 stored no part; no run was committed then (no writer existed).
            jdbc.sql("""
                            SELECT report::text FROM import_batches
                             WHERE run_id = ? AND status = 'committed' AND report IS NOT NULL ORDER BY dependency_rank, seq
                            """)
                    .param(runId)
                    .query(String.class)
                    .list()
                    .forEach(part -> whole.add(mapper.readValue(part, CommitReport.class)));
            return whole.build(CommitReport.COMMIT);
        });
    }

    /** The stored dry run of a run, inside the caller's transaction, with whether it still counts. */
    private Optional<DryRun> storedDryRun(UUID runId) {
        String now = stamp(runId);
        return jdbc.sql("""
                        SELECT dry_run_report::text AS report, dry_run_at, dry_run_by, dry_run_stamp, dry_run_preview_matches,
                               dry_run_writer
                          FROM import_runs WHERE id = ? AND dry_run_report IS NOT NULL
                        """)
                .param(runId)
                .query((rs, n) -> new DryRun(
                        mapper.readValue(rs.getString("report"), CommitReport.class),
                        instant(rs, "dry_run_at"),
                        rs.getObject("dry_run_by", UUID.class),
                        rs.getBoolean("dry_run_preview_matches"),
                        rs.getString("dry_run_writer"),
                        rs.getString("dry_run_stamp").equals(now)))
                .optional();
    }

    /**
     * Refuses a run whose writers are not those its dry run rehearsed (Lead ruling 4 on #869): the build must be the one
     * the dry run ran on, and every batch left to write must be written by the template, version, class, entity set and
     * loader the dry run wrote it with. Only the batches left are compared, so a resume after some batches committed is
     * checked too (review of d8d1e5b: a loader's class name alone does not tell two builds apart).
     */
    private void requireSameWriters(UUID runId) {
        String rehearsed = jdbc.sql("SELECT dry_run_writer FROM import_runs WHERE id = ?")
                .param(runId)
                .query(String.class)
                .optional()
                .orElse(null);
        List<String> lines = rehearsed == null ? List.of() : List.of(rehearsed.split("\n"));
        List<String> now = List.of(rehearsal(preview.writers(runId).identity()).split("\n"));
        boolean same = !lines.isEmpty()
                && lines.getFirst().equals(now.getFirst())
                && lines.containsAll(now.subList(1, now.size()));
        if (!same) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "dry_run_writer_differs",
                    "Not the rehearsed writer",
                    "The build, a template or a loader of this import changed since its dry run; run the dry run again"
                            + " on this build, or, once it commits, resume it only on the build it was rehearsed on.");
        }
    }

    /**
     * Refuses a run that may not be made ready or committed: no dry run that counts, a failed one, one the preview did not
     * match, or, at the commit, one whose writers are not those the dry run rehearsed.
     */
    private void requireDryRun(UUID runId, boolean writers) {
        if (writers) {
            requireSameWriters(runId);
        }
        DryRun dry = storedDryRun(runId).orElse(null);
        if (dry == null || !dry.current()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "dry_run_required",
                    "Dry run required",
                    "Run the dry run of this import first: there is none, or a file, mapping or review decision changed"
                            + " after it.");
        }
        if (dry.report().failure() != null) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "dry_run_failed",
                    "Dry run failed",
                    "The last dry run of this import stopped at a batch; fix the cause and run it again.");
        }
        if (!dry.previewMatches()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "preview_differs",
                    "Preview differs",
                    "The balances of the dry run differ from the preview's; the import is not ready.");
        }
    }

    private void requireDryRunPossible(Run run) {
        // In review; or being imported, for the batches it has left, so a resume after a new deploy has a dry run on
        // the build that resumes it (Lead on #869). The loop claim keeps a live commit out meanwhile.
        if (!RunStates.IN_REVIEW.equals(run.status()) && !RunStates.COMMITTING.equals(run.status())) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "run_not_open",
                    "Import not open",
                    "Only an import in review, or one being imported for the files it has left, can be dry run; this"
                            + " one is " + RunStates.words(run.status()) + ".");
        }
        if (jdbc.sql(
                        "SELECT EXISTS (SELECT 1 FROM import_batches WHERE run_id = ? AND status IN ('uploaded', 'failed'))")
                .param(run.id())
                .query(Boolean.class)
                .single()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "batch_not_parsed",
                    "File not read",
                    "A file of this import is not read yet or was refused; read it again or cancel it first.");
        }
    }

    /**
     * Whether the preview's predicted balances are the dry run's (review of #869): stock quantity and value, receivables,
     * loan principal, loans and principal by arrears bucket, all per branch and summed per key, and each journal's branch,
     * kind, debit and credit, journal by journal; in any order, a zero the same as none.
     */
    static boolean sameBalances(ImportForecast.Balances predicted, ImportForecast.Balances written) {
        return figures(predicted).equals(figures(written));
    }

    private static Map<String, String> figures(ImportForecast.Balances b) {
        Map<String, BigDecimal> sums = new TreeMap<>();
        b.stock().forEach(s -> {
            sum(sums, "stock|" + s.branch() + "|qty", s.qty());
            sum(sums, "stock|" + s.branch() + "|value", BigDecimal.valueOf(s.valueMinor()));
        });
        b.receivables().forEach(r -> sum(sums, "receivable|" + r.branch(), BigDecimal.valueOf(r.amountMinor())));
        b.loanPrincipal().forEach(l -> sum(sums, "loan|" + l.branch(), BigDecimal.valueOf(l.amountMinor())));
        b.arrears().forEach(a -> {
            String key = "arrears|" + a.branch() + "|" + a.bucket();
            sum(sums, key + "|loans", BigDecimal.valueOf(a.loans()));
            sum(sums, key + "|principal", BigDecimal.valueOf(a.principalMinor()));
        });
        // Each journal on its own, never summed: two of 500 are not one of 1000 (review of d8d1e5b). Equal journals are
        // counted, so the comparison is of the two lists in any order; a journal of zeros is the same as none.
        b.journals().stream()
                .filter(j -> j.debitMinor() != 0 || j.creditMinor() != 0)
                .forEach(j -> sum(
                        sums,
                        "journal|" + j.branch() + "|" + j.kind() + "|" + j.debitMinor() + "|" + j.creditMinor(),
                        BigDecimal.ONE));
        Map<String, String> out = new TreeMap<>();
        sums.forEach((key, value) -> {
            if (value.signum() != 0) {
                out.put(key, value.stripTrailingZeros().toPlainString());
            }
        });
        return out;
    }

    private static void sum(Map<String, BigDecimal> sums, String key, BigDecimal value) {
        if (value != null) {
            sums.merge(key, value, BigDecimal::add);
        }
    }

    private List<PendingBatch> pending(UUID runId) {
        return jdbc.sql("""
                        SELECT id, seq FROM import_batches WHERE run_id = ? AND status IN ('pending', 'parsed') ORDER BY seq
                        """)
                .param(runId)
                .query((rs, n) -> new PendingBatch(rs.getObject("id", UUID.class), rs.getInt("seq")))
                .list();
    }

    /** The batches in the template's dependency order (spec section 3.7, issue #133): its entity sets, then their number. */
    private static List<PendingBatch> ordered(List<PendingBatch> batches, PreviewService.Writers writers) {
        return batches.stream()
                .sorted(Comparator.comparingInt((PendingBatch b) -> writers.rank(b.id()))
                        .thenComparingInt(PendingBatch::seq))
                .toList();
    }

    /**
     * Claims the business's commit loop: {@code pg_try_advisory_lock} on the loop key, on a connection of its own, in
     * autocommit so it never sits idle in a transaction. Refused with {@code IMPORT_IN_PROGRESS} when another loop of the
     * business holds it, on this instance or another.
     */
    private LoopClaim claimLoop() {
        String key = LOOP_KEY + TenantContext.require();
        Connection connection = DataSourceUtils.getConnection(dataSource);
        boolean claimed;
        try {
            connection.setAutoCommit(true);
            try (PreparedStatement claim =
                    connection.prepareStatement("SELECT pg_try_advisory_lock(hashtextextended(?, 0))")) {
                claim.setString(1, key);
                try (ResultSet rs = claim.executeQuery()) {
                    claimed = rs.next() && rs.getBoolean(1);
                }
            }
        } catch (SQLException e) {
            DataSourceUtils.releaseConnection(connection, dataSource);
            throw new DataAccessResourceFailureException("The import's commit loop could not be claimed", e);
        }
        if (!claimed) {
            DataSourceUtils.releaseConnection(connection, dataSource);
            // A commit, a resume, a dry run or a check (#922) of the business holds the loop: said plainly (Lead on
            // #869).
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "IMPORT_IN_PROGRESS",
                    "Import in progress",
                    "Another import of this business is being checked, dry run or committed; try again when it ends.");
        }
        return new LoopClaim(connection, key);
    }

    /** The claimed loop; closing it unlocks the loop key and gives the connection back. */
    private final class LoopClaim implements AutoCloseable {

        private final Connection connection;
        private final String key;
        /** Closed once only: a background that throws after its thread took the work must not give the connection twice. */
        private final AtomicBoolean closed = new AtomicBoolean();

        /** The key of the background job this claim holds (issue #922), or null. */
        private String jobKey;

        /** Why the commit loop found this claim lost before a batch, or null (issue #896). */
        private volatile String lost;

        LoopClaim(Connection connection, String key) {
            this.connection = connection;
            this.key = key;
        }

        /**
         * Asks the claim's own session whether it still holds the loop key. Null while it does; otherwise why the
         * claim is lost: {@code claim_connection_lost} when the probe fails, {@code claim_not_held} when it answers no.
         */
        String lostReason() {
            return probeClaim(connection, key, CLAIM_PROBE_TIMEOUT_MILLIS);
        }

        /** Refuses with the reason of {@link #lostReason()} when the claim is lost: a background job writes nothing then. */
        void requireHeld() {
            String lost = lostReason();
            if (lost != null) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        lost,
                        "Claim lost",
                        "This import lost its hold on the business; start it again.");
            }
        }

        /**
         * Takes, on the claim's session, the lock of a background job's own token (issue #922): the job reads running only
         * while it is held, and {@link #close} gives it back with the loop key (review of 3d86d31: a backend pid is reused
         * by the pooled session's next claim, a token never is).
         */
        void holdJob(UUID token) {
            try (PreparedStatement s = connection.prepareStatement("SELECT pg_advisory_lock(hashtextextended(?, 0))")) {
                s.setString(1, JOB_KEY + token);
                s.execute();
                jobKey = JOB_KEY + token;
            } catch (SQLException e) {
                throw new DataAccessResourceFailureException("The import job's lock could not be taken", e);
            }
        }

        @Override
        public void close() {
            if (!closed.compareAndSet(false, true)) {
                return;
            }
            try (PreparedStatement unlock =
                    connection.prepareStatement("SELECT pg_advisory_unlock(hashtextextended(?, 0))"
                            + (jobKey == null ? "" : ", pg_advisory_unlock(hashtextextended(?, 0))"))) {
                unlock.setString(1, key);
                if (jobKey != null) {
                    unlock.setString(2, jobKey);
                }
                unlock.execute();
            } catch (SQLException e) {
                // A session that could not unlock must not go back to the pool still holding the loop: end it.
                log.warn(
                        "import commit loop not unlocked, closing its connection: {}",
                        e.getClass().getSimpleName());
                try {
                    connection.abort(Runnable::run);
                } catch (SQLException ignored) {
                    // The connection is being thrown away either way.
                }
            } finally {
                DataSourceUtils.releaseConnection(connection, dataSource);
            }
        }
    }

    // JUSTIFICATION-A3: the probe body moved out of LoopClaim, static so issue #792's stalled read test can reach it.
    /**
     * The probe of {@link LoopClaim#lostReason()}: every read on the connection is bounded by {@code timeoutMillis}
     * through its network timeout, and the previous network timeout is put back afterwards, on every path. A timeout
     * that cannot be put back means the connection is closed or broken (a read that times out ends it), so the claim
     * counts as {@code claim_connection_lost} whatever the probe read.
     */
    static String probeClaim(Connection connection, String key, int timeoutMillis) {
        int previous;
        try {
            previous = connection.getNetworkTimeout();
            connection.setNetworkTimeout(Runnable::run, timeoutMillis);
        } catch (SQLException e) {
            return "claim_connection_lost";
        }
        String reason;
        boolean restored = false;
        try (PreparedStatement probe = connection.prepareStatement(CLAIM_HELD)) {
            probe.setString(1, key);
            try (ResultSet rs = probe.executeQuery()) {
                reason = rs.next() && rs.getBoolean(1) ? null : "claim_not_held";
            }
        } catch (SQLException e) {
            reason = "claim_connection_lost";
        } finally {
            try {
                connection.setNetworkTimeout(Runnable::run, previous);
                restored = true;
            } catch (SQLException e) {
                // Closed or broken: the session and its loop key may be gone; the close of the claim discards it.
            }
        }
        return restored ? reason : "claim_connection_lost";
    }

    private CommitOutcome writeBatches(UUID runId, LoopClaim claim) {
        // The writers the service resolves from the batches' templates (Lead ruling 4 on #869), and the run's personal
        // values, read once for every batch's report (review of #869). The batches go in the template's dependency
        // order (issue #133), so a resume continues from the first batch of that order not committed.
        PreviewService.Writers writers = tx.execute(s -> preview.writers(runId));
        List<PendingBatch> pending = ordered(tx.execute(s -> pending(runId)), writers);
        PreviewService.RunPrivacy privacy = tx.execute(s -> preview.privacy(runId));
        for (PendingBatch batch : pending) {
            // Without the claim a resume may already own the business: write nothing more, leave the run resumable.
            String lost = claim.lostReason();
            if (lost != null) {
                // A portal loop stamps it as its stop (issue #896).
                claim.lost = lost;
                log.warn("import commit loop lost its claim before batch {}: {}", batch.seq(), lost);
                tx.executeWithoutResult(s -> audit(
                        runId,
                        "core.import_run.claim_lost",
                        Map.of(),
                        Map.of("batch_seq", batch.seq(), "reason", lost)));
                return CommitOutcome.HALTED;
            }
            try {
                tx.executeWithoutResult(s -> writeBatch(runId, batch, writers, 0, privacy));
            } catch (Halted e) {
                tx.executeWithoutResult(s -> audit(
                        runId,
                        "core.import_run.halted",
                        Map.of(),
                        Map.of("batch_seq", batch.seq(), "reason", e.reason)));
                return CommitOutcome.HALTED;
            } catch (RuntimeException e) {
                // The batch rolled back as a whole and the run stays committing, so it can go on once fixed. The audit
                // says which batch failed and the kind of failure, never the message, which may quote the row's data.
                throw audited(
                        e,
                        () -> tx.executeWithoutResult(s -> audit(
                                runId,
                                "core.import_run.batch_failed",
                                Map.of(),
                                Map.of(
                                        "batch_seq",
                                        batch.seq(),
                                        "error",
                                        e.getClass().getSimpleName()))));
            }
            // The batch is committed: a process killed here resumes from the next batch (test hook, issue #133).
            seams.afterBatch(runId, batch.seq());
        }
        boolean finished = Boolean.TRUE.equals(tx.execute(s -> {
            Run run = find(runId, true);
            long left = jdbc.sql(
                            "SELECT count(*) FROM import_batches WHERE run_id = ? AND status IN ('pending', 'parsed')")
                    .param(runId)
                    .query(Long.class)
                    .single();
            // A concurrent resume may have finished the run first.
            if (!RunStates.COMMITTING.equals(run.status()) || left != 0) {
                return false;
            }
            setStatus(runId, RunStates.COMMITTED);
            // A halt pressed during the last batch, which ended before its next checkpoint, means nothing now.
            jdbc.sql("UPDATE import_runs SET halt_requested = false WHERE id = ? AND halt_requested")
                    .param(runId)
                    .update();
            audit(
                    runId,
                    "core.import_run.status_changed",
                    Map.of("status", RunStates.COMMITTING),
                    Map.of("status", RunStates.COMMITTED));
            return true;
        }));
        // The reconciliation is generated after the commit and stored (issue #134, spec section 3.9), in its own
        // transaction: the commit is done whatever it finds.
        if (finished) {
            reconciliations.afterCommit(runId);
        }
        return CommitOutcome.COMMITTED;
    }

    // JUSTIFICATION-A3: issue #132 makes the batch's commit report its part and serve the dry run, one code for both.
    /**
     * Writes one batch: the commit's code, and the dry run's inside its outer transaction ({@code dryRun}: the kill switch
     * and the halt, which guard writes, do not stop it). Returns the batch's part of the run's report, also stored on the
     * batch with its counts; null for a batch already committed.
     */
    private CommitReport writeBatch(
            UUID runId,
            PendingBatch batch,
            PreviewService.Writers writers,
            long dryRunLimitSeconds,
            PreviewService.RunPrivacy privacy) {
        long started = System.nanoTime();
        // A dry run's batch has its limit in seconds; a committed batch has none here (0).
        boolean dryRun = dryRunLimitSeconds > 0;
        BatchWriter writer = writers.of(batch.id());
        // Never a wait (Lead ruling 5 on #869). A dry run holds the key to its end, so a commit that waited would fail
        // at the statement timeout as a failed batch; whoever finds the key taken is answered at once instead.
        if (!jdbc.sql("SELECT pg_try_advisory_xact_lock(" + LOCK_KEY + ")")
                .query(Boolean.class)
                .single()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "IMPORT_IN_PROGRESS",
                    "Import in progress",
                    "Another import is being written for this business; try again when it ends.");
        }
        Map<String, Object> row = jdbc.sql(
                        "SELECT status, source_filename, row_count FROM import_batches WHERE id = ? FOR UPDATE")
                .param(batch.id())
                .query()
                .singleRow();
        if ("committed".equals(row.get("status"))) {
            return null;
        }
        // Large is counted over the transaction (the Lead on the review of 3d86afa): a dry run's outer one holds every
        // batch, a commit's holds one. The rows registered by its earlier batches, plus this batch's rows: when they
        // pass the threshold the key is taken here, before anything is written. Otherwise StatisticsRefresh takes it
        // once the running total passes the threshold, after the rows so far (the late refusal, SDD 13.14.1).
        String earlier = jdbc.sql("SELECT coalesce(current_setting('" + REGISTERED + "', true), '')")
                .query(String.class)
                .single();
        long prior = StatisticsRefresh.registeredIn(earlier);
        boolean large = row.get("row_count") instanceof Integer rows && prior + rows > LARGE_BATCH_ROWS;
        if (large) {
            takeLargeKey();
        }
        if (!dryRun) {
            stopIfRequested(runId);
        }
        // Each statement of a committed batch has at most 10 minutes (spec section 3.7, issue #133). A dry run keeps
        // its own limit, the outer transaction's timeout, and its statements have that limit too (60 seconds into a
        // trading business; Lead ruling 4 and the Lead's note on the review of 8e570b0, #872). In both, nothing the
        // batch writes may send a message, start a task or raise an approval: V143's triggers refuse it while
        // app.import_commit is on, until the transaction ends.
        String statementLimit = dryRun ? dryRunLimitSeconds + "s" : "10min";
        jdbc.sql("SELECT set_config('statement_timeout', ?, true)")
                .param(statementLimit)
                .query()
                .singleRow();
        jdbc.sql("SET LOCAL app.import_commit = 'on'").update();
        // A batch fills tables that were near empty when its statements were first prepared (the foreign key checks'
        // too); a plan cached then would scan them on every row from then on, which the big file test measured as a
        // batch four times as long for twice the rows (issue #880). Each statement is planned for the table as it is.
        jdbc.sql("SET LOCAL plan_cache_mode = force_custom_plan").update();
        // And every event the batch publishes is an imported record's: its listeners send nothing (Lead ruling 3).
        ImportedRecords.markTransaction();
        String file = row.get("source_filename") == null
                ? "batch " + batch.seq()
                : RowValidator.shortName((String) row.get("source_filename"));
        RowCheckpoint checkpoint = new RowCheckpoint(
                runId, batch.id(), writers.source(batch.id()), !dryRun, file, privacy, earlier, large);
        Map<String, Object> counts = writer.write(runId, batch.id(), batch.seq(), checkpoint);
        jdbc.sql("SELECT set_config('" + REGISTERED + "', ?, true)")
                .param(checkpoint.statistics.saved())
                .query()
                .singleRow();
        // No journal but the registered opening journals (Lead ruling 6 on #872): checked at the batch's end, in both.
        refs.requireOnlyOpeningJournals(runId, batch.id());
        CommitReport part = checkpoint.part(counts, (Integer) row.get("row_count"));
        jdbc.sql("""
                        UPDATE import_batches SET status = 'committed', committed_at = now(), counts = CAST(? AS jsonb),
                               report = CAST(? AS jsonb), dependency_rank = ?, commit_ms = ?
                         WHERE id = ?
                        """)
                .params(
                        mapper.writeValueAsString(counts == null ? Map.of() : counts),
                        mapper.writeValueAsString(part),
                        writers.setRank(batch.id()),
                        MetricsService.millisSince(started),
                        batch.id())
                .update();
        return part;
    }

    /**
     * Takes the platform's large-batch key to the end of the transaction, never waiting: refused with {@code import_busy}
     * while another large import, of any business, holds it (#900).
     */
    private void takeLargeKey() {
        if (!jdbc.sql("SELECT pg_try_advisory_xact_lock(" + LARGE_KEY + ")")
                .query(Boolean.class)
                .single()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    IMPORT_BUSY,
                    "Import busy",
                    "Another large import is being written; try again in a few minutes.");
        }
    }

    /**
     * Runs the audit of a failed batch and returns the batch's failure to throw. When the audit fails too (a lost
     * connection fails both), its error is added to the failure as suppressed, so the cause is never replaced.
     */
    static RuntimeException audited(RuntimeException failure, Runnable audit) {
        try {
            audit.run();
        } catch (RuntimeException auditFailure) {
            failure.addSuppressed(auditFailure);
        }
        return failure;
    }

    // JUSTIFICATION-A3: the Lead on #902 asks for a fixed sentence per code, proven by a unit test.
    /** A fixed plain sentence for a refusal's code, written here, never taken from the exception (Lead on #902). */
    static final Map<String, String> REFUSAL_SENTENCES =
            Map.of("plan_limit_reached", "the plan's limit refused this batch; move the business to a plan with room");

    /**
     * A dry run's failure for a batch a coded refusal stopped (issue #885): the batch, the refusal's code and the fixed
     * sentence for it, or {@code refused with code <code>}. Never the exception's message, which may quote a row.
     */
    static String refused(int seq, ApiException e) {
        String sentence = e.code() == null ? null : REFUSAL_SENTENCES.get(e.code());
        return "batch " + seq + " failed ("
                + (sentence == null ? "refused with code " + e.code() : e.code() + ": " + sentence) + ")";
    }

    /** Throws {@link Halted} when the kill switch is off or the run's halt is set, read with a fresh snapshot. */
    private void stopIfRequested(UUID runId) {
        String reason =
                jdbc.sql("""
                        SELECT CASE WHEN NOT s.commit_enabled THEN 'kill_switch'
                                    WHEN r.halt_requested THEN 'halt_requested' END
                          FROM import_runs r CROSS JOIN platform_import_settings s
                         WHERE r.id = ? AND s.id = 1
                        """).param(runId).query(String.class).optional().orElse(null);
        if (reason != null) {
            throw new Halted(reason);
        }
    }

    // JUSTIFICATION-A3: the Lead on the review of 668c0ec (#900) asks the waits proven exactly, with a test clock.
    /**
     * When a transaction refreshes the statistics of the tables its batches fill (V153, issue #900). Nothing happens
     * until the rows its batches registered pass {@link #LARGE_BATCH_ROWS}: then the large-batch key is taken, unless
     * the batch took it before writing, and the statistics are refreshed, waiting {@link #FIRST_WAIT_MS}, and again each
     * time the rows double: five times for 100,000 rows. After a refusal it asks again, waiting only
     * {@link #RETRY_WAIT_MS}, once the rows have doubled again or {@link #RETRY_AFTER_NANOS} have passed (the Lead on
     * the reviews of e771a17 and 3d86afa).
     */
    static final class StatisticsRefresh {

        private final Runnable takeKey;
        private final java.util.function.IntPredicate refresh;
        private final java.util.function.LongSupplier clock;
        private boolean keyed;
        private long registered;
        private long refreshAt = STATISTICS_FIRST;
        private boolean refused;
        private long refusedAt;

        /**
         * {@code saved}: what the transaction's earlier batches left ({@link #saved()}, empty for its first), so the
         * rows, the next doubling and a refusal carry across a dry run's batches (the review of 0c2705e);
         * {@code keyed}: whether it holds the key already. {@code refresh} takes the wait in ms and answers whether it
         * refreshed; {@code clock} gives nanoseconds, of this JVM, which runs the whole transaction.
         */
        StatisticsRefresh(
                String saved,
                boolean keyed,
                Runnable takeKey,
                java.util.function.IntPredicate refresh,
                java.util.function.LongSupplier clock) {
            if (!saved.isEmpty()) {
                String[] s = saved.split(" ");
                registered = Long.parseLong(s[0]);
                refreshAt = Long.parseLong(s[1]);
                refused = Boolean.parseBoolean(s[2]);
                refusedAt = Long.parseLong(s[3]);
            }
            this.keyed = keyed;
            this.takeKey = takeKey;
            this.refresh = refresh;
            this.clock = clock;
        }

        /** The rows the transaction's batches registered, from what they left. */
        static long registeredIn(String saved) {
            return saved.isEmpty() ? 0 : Long.parseLong(saved.substring(0, saved.indexOf(' ')));
        }

        /** What the next batch of the transaction starts from. */
        String saved() {
            return registered + " " + refreshAt + " " + refused + " " + refusedAt;
        }

        long registered() {
            return registered;
        }

        void registered(int n) {
            registered += n;
            if (registered <= LARGE_BATCH_ROWS) {
                return;
            }
            if (!keyed) {
                takeKey.run();
                keyed = true;
            }
            boolean retry = refused && clock.getAsLong() - refusedAt >= RETRY_AFTER_NANOS;
            if (registered < refreshAt && !retry) {
                return;
            }
            refused = !refresh.test(refused ? RETRY_WAIT_MS : FIRST_WAIT_MS);
            refusedAt = clock.getAsLong();
            if (registered >= refreshAt) {
                refreshAt = registered * 2;
            }
        }
    }

    // JUSTIFICATION-A3: issue #132 makes the checkpoint the report's sink as well as the guard.
    /**
     * The guard a writer calls after each row, and the sink of the batch's part of the report. Every text a writer gives it
     * (a source's name, an anomaly's file and message, a journal's branch, kind, status and entry number, a branch or bucket
     * of a balance, a note, the checksum) is kept as {@link CommitReport#HIDDEN} when it holds a personal value of any
     * staged row of the run (review of #869).
     */
    private final class RowCheckpoint implements BatchWriter.Checkpoint {

        private final UUID runId;
        private final UUID batchId;
        private final PreviewService.BatchSource source;
        private final boolean stops;
        private final String file;
        private final PreviewService.RunPrivacy privacy;
        private final CommitReport.Builder part;
        private long rows;

        /** The statistics refresh: no lock is taken until the transaction's rows pass the threshold (V153). */
        private final StatisticsRefresh statistics;

        private Map<String, String> policy;

        RowCheckpoint(
                UUID runId,
                UUID batchId,
                PreviewService.BatchSource source,
                boolean stops,
                String file,
                PreviewService.RunPrivacy privacy,
                String saved,
                boolean keyed) {
            this.runId = runId;
            this.batchId = batchId;
            this.source = source;
            this.stops = stops;
            this.file = file;
            this.privacy = privacy;
            this.part = new CommitReport.Builder(file);
            this.statistics = new StatisticsRefresh(
                    saved, keyed, ImportRunService.this::takeLargeKey, refs::refreshStatistics, System::nanoTime);
        }

        @Override
        public void rowWritten() {
            if (++rows % CHECKPOINT_ROWS == 0 && stops) {
                stopIfRequested(runId);
            }
        }

        // JUSTIFICATION-A3: issue #133's framework side of the commit, delegated to RefService in the batch's tx.
        @Override
        public List<ImportRefs.StagedRow> rows(int afterLine, int limit) {
            if (source == null) {
                throw new IllegalStateException("the batch has no source to read rows from");
            }
            return refs.rows(batchId, source, afterLine, limit);
        }

        @Override
        public List<ImportRefs.StagedRow> linkedEarlier() {
            if (source == null) {
                return List.of();
            }
            return preview.linkedEarlier(batchId, source.set()).stream()
                    .map(r -> new ImportRefs.StagedRow(
                            r.line(),
                            r.typed(),
                            r.validationRef(),
                            ImportRefs.Status.NEW,
                            Map.of(),
                            r.linkedMemberId()))
                    .toList();
        }

        @Override
        public void register(String sourceRef, String targetType, UUID targetId) {
            refs.register(runId, batchId, sourceRef, targetType, targetId);
            registered(1);
        }

        @Override
        public void registerAll(List<BatchWriter.Registration> records) {
            refs.registerAll(runId, batchId, records);
            registered(records.size());
        }

        private void registered(int n) {
            statistics.registered(n);
        }

        @Override
        public String openingJournal(ImportRefs.Opening opening) {
            RefService.Posted posted = refs.openingJournal(runId, batchId, opening);
            journal(
                    opening.branchCode() == null ? opening.branchId().toString() : opening.branchCode(),
                    opening.kind(),
                    posted.debitMinor(),
                    posted.creditMinor(),
                    posted.status(),
                    posted.entryNo());
            return posted.status();
        }

        @Override
        public Optional<String> policy(String key) {
            if (policy == null) {
                Map<String, String> read = new LinkedHashMap<>();
                jdbc.sql("SELECT key, value ->> 'option' FROM import_runs, jsonb_each(policy) WHERE id = ?")
                        .param(runId)
                        .query((rs, n) -> read.put(rs.getString(1), rs.getString(2)))
                        .list();
                policy = read;
            }
            return Optional.ofNullable(policy.get(key));
        }

        @Override
        public void counts(String source, int read, int written, int existing, int skipped) {
            part.counts(safe(source), read, written, existing, skipped);
        }

        @Override
        public void anomaly(int line, String message) {
            part.anomaly(safe(file), line, safe(message));
        }

        @Override
        public void anomaly(String other, int line, String message) {
            part.anomaly(safe(other), line, safe(message));
        }

        @Override
        public void journal(
                String branch, String kind, long debitMinor, long creditMinor, String status, String entryNo) {
            part.journal(safe(branch), safe(kind), debitMinor, creditMinor, safe(status), safeOrNull(entryNo));
        }

        @Override
        public void stock(String branch, BigDecimal qty, long valueMinor) {
            part.stock(safe(branch), qty, valueMinor);
        }

        @Override
        public void receivable(String branch, long amountMinor) {
            part.receivable(safe(branch), amountMinor);
        }

        @Override
        public void loanPrincipal(String branch, long amountMinor) {
            part.loanPrincipal(safe(branch), amountMinor);
        }

        @Override
        public void arrears(String branch, String bucket, int loans, long principalMinor) {
            part.arrears(safe(branch), safe(bucket), loans, principalMinor);
        }

        @Override
        public void note(String note) {
            part.note(safe(note));
        }

        @Override
        public void checksum(String line) {
            part.checksum(safeOrNull(line));
        }

        private String safe(String text) {
            String s = String.valueOf(text);
            return privacy.holds(s) ? CommitReport.HIDDEN : s;
        }

        private String safeOrNull(String text) {
            return text == null ? null : safe(text);
        }

        /** The batch's part: one line of the table from the writer's counts unless it gave its files' own lines. */
        CommitReport part(Map<String, Object> counts, Integer rowCount) {
            if (!part.hasCounts()) {
                Map<String, Object> c = counts == null ? Map.of() : counts;
                part.counts(
                        safe(file),
                        number(c.get("read"), rowCount == null ? 0 : rowCount),
                        number(c.get("written"), 0),
                        number(c.get("existing"), 0),
                        number(c.get("skipped"), 0));
            }
            return part.build(CommitReport.COMMIT);
        }
    }

    private static int number(Object value, int otherwise) {
        return value instanceof Number n ? Math.toIntExact(n.longValue()) : otherwise;
    }

    /** Stops a batch and rolls it back; the run stays committing. */
    private static final class Halted extends RuntimeException {

        final String reason;

        Halted(String reason) {
            super("import halted: " + reason, null, false, false);
            this.reason = reason;
        }
    }

    private record PendingBatch(UUID id, int seq) {}

    // ---------------------------------------------------------------------------------------------
    // The kill switch.
    // ---------------------------------------------------------------------------------------------

    @Override
    public boolean commitEnabled() {
        return jdbc.sql("SELECT commit_enabled FROM platform_import_settings WHERE id = 1")
                .query(Boolean.class)
                .single();
    }

    @Override
    public void setCommitEnabled(boolean enabled, UUID platformUserId, String reason) {
        String why = reason == null ? "" : reason.strip();
        if (why.length() < 5 || why.length() > 300) {
            throw ApiException.rule("reason_required", "Say why the import commit is switched on or off.");
        }
        tx.executeWithoutResult(s -> {
            requireOperator(platformUserId, "operator_required");
            Boolean previous = jdbc.sql("SELECT platform_set_import_commit_enabled(?, ?)")
                    .params(enabled, platformUserId)
                    .query(Boolean.class)
                    .single();
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("before", Map.of("commit_enabled", previous));
            data.put("after", Map.of("commit_enabled", enabled));
            data.put("reason", why);
            platformAudit.record("platform.imports.commit_enabled_changed", platformUserId, null, data);
        });
    }

    // ---------------------------------------------------------------------------------------------
    // Helpers.
    // ---------------------------------------------------------------------------------------------

    /**
     * The run; the locks are looked at first, in a statement of their own (issue #927, {@link ImportJobs#HELD}). Assumes
     * READ COMMITTED, the isolation of every caller here, so the rows' statement takes its snapshot after that look; in
     * a REPEATABLE READ transaction whose snapshot predates the look, a job that ended between the two reads interrupted.
     */
    private Run find(UUID runId, boolean forUpdate) {
        ImportJobs.Held held = ImportJobs.held(jdbc);
        return jdbc.sql("SELECT " + RUN_COLUMNS + " FROM import_runs WHERE id = ?" + (forUpdate ? " FOR UPDATE" : ""))
                .params(held.runParams(runId))
                .query(ImportRunService::run)
                .optional()
                .orElseThrow(ApiException::notFound);
    }

    private void setStatus(UUID runId, String status) {
        jdbc.sql("UPDATE import_runs SET status = ?, " + RunStates.stampColumn(status)
                        + " = now(), version = version + 1, updated_at = now() WHERE id = ?")
                .params(status, runId)
                .update();
    }

    private void requireBeforeCommit(Run run) {
        if (!List.of(RunStates.DRAFT, RunStates.UPLOADED, RunStates.IN_REVIEW, RunStates.READY)
                .contains(run.status())) {
            throw invalidTransition(
                    "The import is " + RunStates.words(run.status()) + ", so it can no longer be changed.");
        }
    }

    private void requireCommitPossible(Run run) {
        requireCommitPossible(run, false);
    }

    /** The kill switch, then, except in a rehearsal's throwaway database (issue #138), the verified pre-import dump. */
    private void requireCommitPossible(Run run, boolean rehearsal) {
        if (!commitEnabled()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "imports_disabled",
                    "Imports are switched off",
                    "The platform's import commit is switched off; ask the operator.");
        }
        if (rehearsal) {
            return;
        }
        if (run.preImportDumpFile() == null) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "pre_import_dump_missing",
                    "No pre-import dump",
                    "Record the verified dump taken before the import; without it there is no way back.");
        }
        // Recorded and verified (issue #133, spec section 3.11): a dump nobody listed may not restore.
        if (!run.preImportDumpVerified()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "pre_import_dump_unverified",
                    "Pre-import dump not verified",
                    "Check the dump with pg_restore --list and record the check; an unchecked dump is no way back.");
        }
    }

    private void audit(UUID runId, String action, Map<String, Object> before, Map<String, Object> after) {
        audit.record(new AuditLog.Entry(action, "import_run", runId, null, before, after));
    }

    private static void requireNoTransaction() {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("An import commit takes one transaction per batch; call it outside one");
        }
        TenantContext.require();
    }

    private static ApiException importInProgress() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "IMPORT_IN_PROGRESS",
                "Import in progress",
                "Another import is being committed for this business; wait for it or stop it.");
    }

    private static ApiException invalidTransition(String detail) {
        return new ApiException(HttpStatus.CONFLICT, "invalid_status_transition", "Invalid status transition", detail);
    }

    private static Run run(ResultSet rs, int n) throws SQLException {
        return new Run(
                rs.getObject("id", UUID.class),
                rs.getString("status"),
                rs.getInt("version"),
                instant(rs, "cutover_at"),
                rs.getBoolean("halt_requested"),
                rs.getBoolean("allow_trading_tenant"),
                rs.getObject("allow_trading_set_by", UUID.class),
                rs.getObject("allow_trading_approved_by", UUID.class),
                rs.getString("pre_import_dump_file"),
                instant(rs, "committing_at"),
                instant(rs, "committed_at"),
                rs.getTimestamp("pre_import_dump_verified_at") != null,
                rs.getObject("commit_requested_by", UUID.class),
                rs.getObject("commit_approved_by", UUID.class),
                (Integer) rs.getObject("commit_approved_version"),
                rs.getBoolean("fabricated"),
                ImportJobs.read(rs),
                // V156 (#896): the same rule as the platform report's, one SQL function for both, called once per row
                // so the time and the code come from one reading of pg_locks (review of 09d09be); its interrupted is
                // set aside for a loop whose lock was held at the read's earlier look (#927).
                loopStopped(rs.getArray("loop_stopped"), rs.getBoolean("loop_alive")));
    }

    /**
     * The row's {@code import_run_loop_stopped}, except {@code interrupted} for a loop that was alive when the read looked at
     * the locks (issue #927): the function looks at pg_locks after the row's snapshot was taken, so a loop that stamped
     * its end and gave its lock back in between reads interrupted there. The next read holds its stamp.
     */
    private static LoopStopped loopStopped(java.sql.Array value, boolean aliveAtTheLook) throws SQLException {
        String[] atAndCode = value == null ? null : (String[]) value.getArray();
        return atAndCode == null
                        || atAndCode[1] == null
                        || (aliveAtTheLook && ImportJobs.INTERRUPTED.equals(atAndCode[1]))
                ? null
                : new LoopStopped(atAndCode[0] == null ? null : Instant.parse(atAndCode[0]), atAndCode[1]);
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp t = rs.getTimestamp(column);
        return t == null ? null : t.toInstant();
    }
}
