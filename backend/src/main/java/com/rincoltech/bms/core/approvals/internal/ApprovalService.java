package com.rincoltech.bms.core.approvals.internal;

import com.rincoltech.bms.core.approvals.ApprovalAction;
import com.rincoltech.bms.core.approvals.ApprovalWaiting;
import com.rincoltech.bms.core.approvals.Approvals;
import com.rincoltech.bms.core.approvals.RequestSupersededException;
import com.rincoltech.bms.core.approvals.internal.ApprovalController.ApprovalPage;
import com.rincoltech.bms.core.approvals.internal.ApprovalController.ApprovalResponse;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.TenantModules;
import com.rincoltech.bms.core.tenancy.TenantSettings;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Principal.BranchScope;
import com.rincoltech.bms.kernel.PushNotice;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * The approval mechanism (FR-APR-01 to FR-APR-08). Requests carry a payload snapshot; the checker
 * is never the maker (the service refuses, and the database CHECK
 * {@code approval_checker_is_not_maker} would refuse too); approval executes the snapshot exactly
 * once, in the transaction that records the decision.
 */
@Service
class ApprovalService implements Approvals {

    private static final Logger log = LoggerFactory.getLogger(ApprovalService.class);
    static final Duration VALIDITY = Duration.ofDays(7);
    private static final int DEFAULT_LIMIT = 50;
    private static final int MAX_LIMIT = 200;
    private static final TypeReference<Map<String, Object>> MAP = new TypeReference<>() {};
    private static final String COLUMNS = """
            r.id, r.action_type, r.subject_type, r.subject_id, r.branch_id, r.amount_minor, r.currency,
            r.payload::text AS payload, r.subject_version, r.status, r.requested_by, u.full_name AS requested_by_name,
            r.requested_at, r.expires_at, r.decided_by, r.decided_at, r.decision_note, r.execution_error
            """;

    private final Map<String, ApprovalAction> actions;
    private final JdbcClient jdbc;
    private final ObjectMapper mapper;
    private final TenantSettings settings;
    private final AuditLog audit;
    private final BusinessClock clock;
    private final TransactionTemplate transactions;
    private final ApplicationEventPublisher events;
    private final TenantModules modules;

    ApprovalService(
            List<ApprovalAction> actions,
            JdbcClient jdbc,
            ObjectMapper mapper,
            TenantSettings settings,
            AuditLog audit,
            BusinessClock clock,
            PlatformTransactionManager transactionManager,
            ApplicationEventPublisher events,
            TenantModules modules) {
        this.events = events;
        this.modules = modules;
        this.actions =
                actions.stream().collect(Collectors.toUnmodifiableMap(ApprovalAction::actionType, Function.identity()));
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.settings = settings;
        this.audit = audit;
        this.clock = clock;
        this.transactions = new TransactionTemplate(transactionManager);
    }

    // ---- Maker ----------------------------------------------------------------------------

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Outcome request(ActionRequest request) {
        return request(request, rule(action(request.actionType())));
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Outcome request(ActionRequest request, Rule decided) {
        Principal maker = CurrentPrincipal.require();
        ApprovalAction action = action(request.actionType());
        if (!maker.may(action.makerPermission(), request.branchId())) {
            throw denied();
        }
        checkAmount(request);
        // ADR-091: the rule is read once, by the caller when it decided to ask (so a switch saved a moment later never
        // turns a
        // request it answered as waiting into one that ran), else here. Switched off, the action runs at once.
        boolean off = !decided.on();
        if (off
                || (action.thresholdApplies()
                        && request.thresholdMinor() != null
                        && request.thresholdMinor() < decided.thresholdMinor())) {
            action.execute(new ApprovalAction.Execution(
                    null, request.branchId(), request.subjectId(), request.payload(), maker.userId(), null));
            audit.record(new AuditLog.Entry(
                    off ? "core.approval.executed_switched_off" : "core.approval.executed_below_threshold",
                    action.subjectType(),
                    request.subjectId(),
                    request.branchId(),
                    Map.of(),
                    summary(request)));
            return new Outcome(true, null);
        }
        UUID id = insert(maker.userId(), action, request);
        audit.record(AuditLog.Entry.created(
                "core.approval.requested", "core.approval_request", id, request.branchId(), summary(request)));
        return new Outcome(false, id);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Outcome requestAsSystem(UUID makerUserId, ActionRequest request) {
        ApprovalAction action = action(request.actionType());
        if (action.thresholdApplies()) {
            throw new IllegalArgumentException("a system request never executes below a threshold");
        }
        checkAmount(request);
        // The caller holds the subject's row lock, so two raisers meet here one after the other; a request already
        // waiting is
        // the answer. (A duplicate insert would abort the whole transaction in PostgreSQL, so it is looked for first.)
        Optional<UUID> waiting = jdbc.sql("""
                        SELECT id FROM approval_requests
                         WHERE action_type = ? AND subject_id = ? AND status = 'pending'
                        """)
                .params(action.actionType(), request.subjectId())
                .query(UUID.class)
                .optional();
        if (waiting.isPresent()) {
            return new Outcome(false, waiting.get());
        }
        UUID id = insert(makerUserId, action, request);
        // The platform's own user is a "system" actor; a person who asked on the platform's behalf is named as
        // themselves.
        String kind = jdbc.sql("SELECT kind FROM users WHERE id = ?")
                .param(makerUserId)
                .query(String.class)
                .optional()
                .map(k -> "system".equals(k) ? "system" : "staff")
                .orElse("system");
        audit.record(
                AuditLog.Entry.created(
                        "core.approval.requested", "core.approval_request", id, request.branchId(), summary(request)),
                makerUserId,
                kind);
        return new Outcome(false, id);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public java.util.Optional<UUID> pendingWith(String actionType, String field, String value) {
        return jdbc.sql("""
                        SELECT branch_id FROM approval_requests
                         WHERE action_type = ? AND status = 'pending' AND payload ->> ? = ?
                         ORDER BY requested_at, id LIMIT 1
                        """).params(actionType, field, value).query(UUID.class).optional();
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Map<UUID, UUID> waiting(String actionType, Collection<UUID> subjectIds) {
        Map<UUID, UUID> out = new HashMap<>();
        if (subjectIds.isEmpty()) {
            return out;
        }
        jdbc.sql("""
                        SELECT subject_id, id FROM approval_requests
                         WHERE action_type = :type AND subject_id IN (:subjects) AND status = 'pending' AND expires_at > :now
                        """)
                .param("type", actionType)
                .param("subjects", subjectIds)
                .param("now", Timestamp.from(clock.now()))
                .query(rs -> {
                    out.put(rs.getObject("subject_id", UUID.class), rs.getObject("id", UUID.class));
                });
        return out;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Set<UUID> waitingSubjects(String actionType) {
        return new HashSet<>(jdbc.sql(
                        "SELECT subject_id FROM approval_requests WHERE action_type = ? AND status = 'pending' AND expires_at > ?")
                .params(actionType, Timestamp.from(clock.now()))
                .query(UUID.class)
                .list());
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<Refusal> refused(String actionType, UUID subjectId, int subjectVersion) {
        return jdbc.sql("""
                        SELECT r.status, r.subject_version, r.decided_at, r.decision_note, u.full_name
                          FROM approval_requests r LEFT JOIN users u ON u.id = r.decided_by
                         WHERE r.action_type = ? AND r.subject_id = ? ORDER BY r.requested_at DESC, r.id DESC LIMIT 1
                        """)
                .params(actionType, subjectId)
                .query((rs, n) -> "rejected".equals(rs.getString("status"))
                                && Integer.valueOf(subjectVersion)
                                        .equals(rs.getObject("subject_version", Integer.class))
                        ? Optional.of(new Refusal(
                                rs.getString("full_name"),
                                rs.getTimestamp("decided_at").toInstant(),
                                rs.getString("decision_note")))
                        : Optional.<Refusal>empty())
                .optional()
                .flatMap(r -> r);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<Closed> closed(String actionType, UUID subjectId) {
        UUID me = CurrentPrincipal.require().userId();
        return jdbc.sql("""
                        SELECT requested_by, status, decided_at, decision_note FROM approval_requests
                         WHERE action_type = ? AND subject_id = ? ORDER BY requested_at DESC, id DESC LIMIT 1
                        """)
                .params(actionType, subjectId)
                .query((rs, n) -> "stale".equals(rs.getString("status"))
                                && me.equals(rs.getObject("requested_by", UUID.class))
                                && rs.getString("decision_note") != null
                        ? Optional.of(
                                new Closed(rs.getTimestamp("decided_at").toInstant(), rs.getString("decision_note")))
                        : Optional.<Closed>empty())
                .optional()
                .flatMap(c -> c);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Reader reader(UUID approvalId) {
        Principal principal = CurrentPrincipal.require();
        return find(approvalId)
                .map(r -> {
                    boolean mine = canDecide(principal, r);
                    return new Reader(mine, canCancel(principal, r), mine || waits(r) && somebodyMayDecide(r));
                })
                .orElse(new Reader(false, false, false));
    }

    /** Whether an active member of staff, neither the maker nor in conflict, holds what a checker needs in the request's branch: as at sign-in, a role given for a closed branch counts for nothing. */
    private boolean somebodyMayDecide(Row r) {
        ApprovalAction action = actions.get(r.actionType());
        if (action == null) {
            return false;
        }
        Set<String> needed = new HashSet<>(action.extraCheckerPermissions(r.payload()));
        needed.add(action.checkerPermission());
        Set<UUID> excluded = new HashSet<>(action.conflictedDeciders(r.subjectId(), r.payload()));
        excluded.add(r.requestedBy());
        return jdbc.sql("""
                        SELECT EXISTS (
                          SELECT 1 FROM users u
                           WHERE u.kind = 'staff' AND u.status = 'active' AND u.id NOT IN (:excluded)
                             AND (SELECT count(DISTINCT rp.permission_key)
                                    FROM user_role_assignments a
                                    JOIN role_permissions rp ON rp.role_key = a.role_key AND rp.permission_key IN (:needed)
                                   WHERE a.tenant_id = u.tenant_id AND a.user_id = u.id AND a.revoked_at IS NULL
                                     AND (a.branch_id IS NULL
                                          OR (a.branch_id = CAST(:branch AS uuid)
                                              AND EXISTS (SELECT 1 FROM branches b WHERE b.id = a.branch_id AND b.status = 'active')))) = :count)
                        """)
                .param("excluded", excluded)
                .param("needed", needed)
                .param("branch", r.branchId())
                .param("count", needed.size())
                .query(Boolean.class)
                .single();
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<Asked> asked(UUID approvalId) {
        return jdbc.sql("""
                        SELECT subject_id, action_type, amount_minor, currency, nullif(status, 'pending') AS ended
                          FROM approval_requests WHERE id = ?
                        """)
                .param(approvalId)
                .query((rs, n) -> new Asked(
                        rs.getObject("subject_id", UUID.class),
                        new ApprovalWaiting(
                                approvalId,
                                rs.getString("action_type"),
                                rs.getObject("amount_minor", Long.class),
                                rs.getString("currency"),
                                rs.getString("ended"))))
                .optional();
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean markStale(String actionType, UUID subjectId, String note) {
        return !endStale(actionType, subjectId, note, false).isEmpty();
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean endAsChanged(String actionType, UUID subjectId, String note) {
        List<Row> ended = endStale(actionType, subjectId, note, true);
        ended.forEach(this::tellItEnded);
        return !ended.isEmpty();
    }

    /**
     * Issue #1835: the approvers, the same audience as when it began to wait, hear that it no longer does, and whoever asked
     * that it was not answered. Each once, the request being the event; never whoever changed it, who was told on the page.
     */
    private void tellItEnded(Row row) {
        UUID by = CurrentPrincipal.require().userId();
        String label = action(row.actionType()).label();
        events.publishEvent(new PushNotice(
                "core.approval_ended",
                row.id().toString(),
                new PushNotice.AllBut(
                        checkers(action(row.actionType()), row.branchId(), row.requestedBy(), row.payload()), by),
                Map.of("action_label", label, "path", "/staff/approvals")));
        if (!row.requestedBy().equals(by)) {
            tellAsker(row);
        }
    }

    private void tellAsker(Row row) {
        ApprovalAction action = action(row.actionType());
        events.publishEvent(new PushNotice(
                "core.approval_request_ended",
                row.id().toString(),
                new PushNotice.Users(Set.of(row.requestedBy())),
                Map.of("action_label", action.label(), "path", action.page(row.subjectId()))));
    }

    /** Who is told of a request: whoever may decide such a one in its branch, without the maker. */
    private static PushNotice.Audience checkers(
            ApprovalAction action, UUID branchId, UUID makerId, Map<String, Object> payload) {
        return new PushNotice.Holders(
                action.checkerPermission(), branchId, makerId, action.extraCheckerPermissions(payload));
    }

    private List<Row> endStale(String actionType, UUID subjectId, String note, boolean byCaller) {
        List<Row> pending = jdbc.sql(
                        "SELECT " + COLUMNS
                                + " FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by"
                                + " WHERE r.action_type = ? AND r.subject_id = ? AND r.status = 'pending' FOR UPDATE OF r SKIP LOCKED")
                .params(actionType, subjectId)
                .query(this::map)
                .list();
        for (Row row : pending) {
            // Issue #1835: who changed it themselves needs no reason, so their own request is not listed to them as
            // closed.
            boolean own = byCaller
                    && row.requestedBy().equals(CurrentPrincipal.require().userId());
            setStatus(row, "stale", null, own ? null : note, clock.now());
            Map<String, Object> after = new LinkedHashMap<>();
            after.put("status", "stale");
            after.put("action_type", row.actionType());
            after.put("subject_id", row.subjectId());
            after.put("note", note);
            AuditLog.Entry entry = new AuditLog.Entry(
                    "core.approval.stale",
                    "core.approval_request",
                    row.id(),
                    row.branchId(),
                    Map.of("status", row.status()),
                    after);
            if (byCaller) {
                audit.record(entry);
            } else {
                audit.record(entry, row.requestedBy(), "system");
            }
        }
        return pending;
    }

    private static void checkAmount(ActionRequest request) {
        if ((request.amountMinor() == null) != (request.currency() == null)) {
            throw new IllegalArgumentException("amount and currency go together");
        }
    }

    private UUID insert(UUID makerId, ApprovalAction action, ActionRequest request) {
        UUID id = UUID.randomUUID();
        Instant now = clock.now();
        try {
            jdbc.sql("""
                            INSERT INTO approval_requests (id, tenant_id, branch_id, action_type, subject_type, subject_id,
                                                           amount_minor, currency, payload, subject_version, status,
                                                           requested_by, requested_at, expires_at)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, CAST(? AS jsonb), ?,
                                    'pending', ?, ?, ?)
                            """)
                    .params(
                            id,
                            request.branchId(),
                            action.actionType(),
                            action.subjectType(),
                            request.subjectId(),
                            request.amountMinor(),
                            request.currency(),
                            mapper.writeValueAsString(request.payload()),
                            request.subjectVersion(),
                            makerId,
                            Timestamp.from(now),
                            Timestamp.from(now.plus(VALIDITY)))
                    .update();
        } catch (DuplicateKeyException e) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "approval_already_pending",
                    "Approval already pending",
                    "A request for this action on this subject is already waiting for a checker.");
        }
        // The checkers with a device hear that a decision waits for them (ADR-050); the maker is never one of them.
        events.publishEvent(new PushNotice(
                "core.approval_waiting",
                id.toString(),
                checkers(action, request.branchId(), makerId, request.payload()),
                Map.of("action_label", action.label(), "path", "/staff/approvals")));
        return id;
    }

    @Override
    @Transactional(readOnly = true)
    public Rule rule(String actionType) {
        return rule(action(actionType));
    }

    /**
     * ADR-091: the stored switch, else the action's default for its stored amount; an action that is not switchable always asks.
     * The amount is the stored threshold of an action that has one, else 0.
     */
    Rule rule(ApprovalAction action) {
        long threshold = action.thresholdApplies() ? settings.approvalThresholdMinor(action.actionType()) : 0;
        return ruleAt(action, threshold, settings.approvalSwitches().get(action.actionType()));
    }

    /** The rule of an action at a given amount and stored switch (null when none was saved). */
    static Rule ruleAt(ApprovalAction action, long thresholdMinor, Boolean stored) {
        if (!action.switchable()) {
            return new Rule(true, thresholdMinor);
        }
        return new Rule(stored != null ? stored : action.onByDefault(thresholdMinor), thresholdMinor);
    }

    /** The registered actions, for the approval rules (ADR-091). */
    java.util.Collection<ApprovalAction> actions() {
        return actions.values();
    }

    /** The registered actions of the modules the business uses now. */
    java.util.stream.Stream<ApprovalAction> inUse() {
        return actions.values().stream()
                .filter(a -> modules.isEnabled(ApprovalRulesService.moduleOf(a)))
                .filter(ApprovalAction::offered);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean callerAsks() {
        Principal principal = CurrentPrincipal.require();
        Map<String, Boolean> switches = settings.approvalSwitches();
        return inUse().filter(a -> principal.permissions().contains(a.makerPermission()))
                        .anyMatch(a -> ruleAt(
                                        a,
                                        a.thresholdApplies() ? settings.approvalThresholdMinor(a.actionType()) : 0,
                                        switches.get(a.actionType()))
                                .on())
                || !mine().items().isEmpty();
    }

    @Transactional
    ApprovalResponse cancel(UUID approvalId) {
        Principal principal = CurrentPrincipal.require();
        Row row = lockVisible(principal, approvalId);
        if (!row.requestedBy().equals(principal.userId())) {
            throw denied();
        }
        // Issue #1850: one's own request in a branch one no longer works at is not listed, so it is not cancelled
        // either.
        if (!seesBranch(principal, row)) {
            throw ApiException.notFound();
        }
        requirePending(row, true);
        jdbc.sql("""
                        UPDATE approval_requests SET status = 'cancelled', decided_at = ?, updated_at = now(),
                               version = version + 1 WHERE id = ?
                        """).params(Timestamp.from(clock.now()), approvalId).update();
        audit.record(transition(row, "core.approval.cancelled", "cancelled"));
        return get(approvalId);
    }

    // ---- Checker --------------------------------------------------------------------------

    private enum Decided {
        APPROVED,
        EXPIRED,
        STALE
    }

    /** What a request is about, for the sentence that says it changed (issue #1835); by the subject types of the actions. */
    private static final Map<String, String> SUBJECT_WORDS = Map.ofEntries(
            Map.entry("lending.loan", "The loan"),
            Map.entry("lending.loan_transaction", "The loan"),
            Map.entry("lending.savings_account", "The savings account"),
            Map.entry("lending.savings_transaction", "The savings account"),
            Map.entry("lending.investment", "The investment"),
            Map.entry("lending.investment_transaction", "The investment"),
            Map.entry("lending.collateral", "The collateral"),
            Map.entry("core.unallocated_receipt", "The held payment"),
            Map.entry("core.payment_statement_row", "The statement line"),
            Map.entry("core.payment_intent", "The payment or its account"),
            Map.entry("core.import_run", "The import"),
            Map.entry("retail.sale", "The sale"),
            Map.entry("retail.sale_return", "The return"),
            Map.entry("retail.purchase_order", "The order"));

    /** Thrown inside the approval transaction when the action itself fails; rolls it back. */
    private static final class ExecutionFailed extends RuntimeException {
        ExecutionFailed(String message, Throwable cause) {
            super(message, cause);
        }
    }

    /**
     * FR-APR-06: executes in the decision's transaction. An expired request becomes
     * {@code expired}, a changed subject makes it {@code stale}, and both states are committed
     * before the error is returned. A failed execution rolls the decision back, records the error
     * on the still pending request, and returns it.
     */
    ApprovalResponse approve(UUID approvalId, String note) {
        Principal checker = CurrentPrincipal.require();
        Decided decided;
        try {
            decided = transactions.execute(status -> decide(checker, approvalId, note));
        } catch (RequestSupersededException e) {
            transactions.executeWithoutResult(status -> supersede(checker, approvalId, e));
            throw e;
        } catch (ExecutionFailed e) {
            transactions.executeWithoutResult(status -> {
                // Only while still pending: the purge of an import run cancels its requests meanwhile (#887).
                int recorded = jdbc.sql("UPDATE approval_requests SET execution_error = ?, updated_at = now()"
                                + " WHERE id = ? AND status = 'pending'")
                        .params(e.getMessage(), approvalId)
                        .update();
                if (recorded == 0) {
                    return;
                }
                audit.record(new AuditLog.Entry(
                        "core.approval.execution_failed",
                        "core.approval_request",
                        approvalId,
                        null,
                        Map.of(),
                        Map.of("error", e.getMessage())));
            });
            throw ApiException.rule(
                    "approval_execution_failed", "The action failed and stays pending: " + e.getMessage());
        }
        return switch (decided) {
            case APPROVED -> transactions.execute(status -> get(approvalId));
            case EXPIRED ->
                throw ApiException.rule("approval_expired", "The request expired and can no longer be approved.");
            case STALE ->
                throw ApiException.rule(
                        "subject_changed",
                        transactions.execute(status -> find(approvalId)
                                .map(r -> !action(r.actionType()).askAgainWhenChanged()
                                        ? r.decisionNote()
                                        : r.decisionNote() + " Ask "
                                                + (r.requestedByName() == null ? "whoever asked" : r.requestedByName())
                                                + " to send it again.")
                                .orElseThrow(ApiException::notFound)));
        };
    }

    /** The action found the facts changed: the request ends as stale, with the reason, so the maker can ask again. */
    private void supersede(Principal checker, UUID approvalId, RequestSupersededException e) {
        Row row = lockVisible(checker, approvalId);
        if (!"pending".equals(row.status())) {
            return;
        }
        setStatus(row, "stale", null, e.getMessage(), clock.now());
        tellAsker(row);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("status", "stale");
        after.put("action_type", row.actionType());
        after.put("subject_id", row.subjectId());
        after.put("reason", e.code());
        after.put("note", e.getMessage());
        audit.record(new AuditLog.Entry(
                "core.approval.stale",
                "core.approval_request",
                row.id(),
                row.branchId(),
                Map.of("status", row.status()),
                after));
    }

    private static ApiException tryAgain() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "try_again",
                "Try again",
                "Another change to the same record was in progress. Nothing was changed; try again.");
    }

    private Decided decide(Principal checker, UUID approvalId, String note) {
        Row row = lockVisible(checker, approvalId);
        ApprovalAction action = action(row.actionType());
        if (!action.mayDecide(checker, row.branchId(), row.payload())) {
            throw denied();
        }
        if (!"pending".equals(row.status())) {
            throw notPending(row.status(), false);
        }
        Instant now = clock.now();
        if (!now.isBefore(row.expiresAt())) {
            setStatus(row, "expired", null, null, now);
            audit.record(transition(row, "core.approval.expired", "expired"));
            return Decided.EXPIRED;
        }
        refuseMakerAndConflicts(checker, row, action);
        Optional<Integer> current;
        try {
            // An action may lock its subject here, so what is compared is what is executed (issue #1811).
            current = action.subjectVersion(row.subjectId());
        } catch (org.springframework.dao.PessimisticLockingFailureException e) {
            throw tryAgain();
        }
        if (current.isEmpty() || (row.subjectVersion() != null && !current.get().equals(row.subjectVersion()))) {
            setStatus(
                    row,
                    "stale",
                    null,
                    SUBJECT_WORDS.getOrDefault(row.subjectType(), "The record")
                            + " changed after approval was asked for, so "
                            + action.notCarriedOut(row.subjectId(), row.payload()),
                    now);
            audit.record(transition(row, "core.approval.stale", "stale"));
            tellAsker(row);
            return Decided.STALE;
        }
        try {
            action.execute(new ApprovalAction.Execution(
                    row.id(), row.branchId(), row.subjectId(), row.payload(), row.requestedBy(), checker.userId()));
        } catch (RequestSupersededException e) {
            throw e;
        } catch (ApiException e) {
            // ADR-091: one stale policy for the actions the approval rules govern. What was asked no longer passes as
            // it
            // stands (a 4xx refusal), so the request goes stale with the reason and the maker asks again, rather than
            // failing
            // on every approval until it expires. The lending actions keep FR-APR-06: pending, with the error shown.
            if (action.governedByRules() && e.status().is4xxClientError() && !transientRefusal(e)) {
                throw RequestSupersededException.because(e);
            }
            throw new ExecutionFailed(e.code() + ": " + e.getMessage(), e);
        } catch (org.springframework.dao.PessimisticLockingFailureException e) {
            // Another transaction held what this one needed (a status check of the same payment): nothing was changed
            // and
            // nothing is recorded against the request; the checker simply tries again.
            throw tryAgain();
        } catch (RuntimeException e) {
            log.error("approval {} execution failed", approvalId, e);
            throw new ExecutionFailed("internal_error", e);
        }
        setStatus(row, "approved", checker.userId(), note, now);
        audit.record(transition(row, "core.approval.approved", "approved"));
        return Decided.APPROVED;
    }

    @Transactional
    ApprovalResponse reject(UUID approvalId, String note) {
        if (note == null || note.isBlank()) {
            throw ApiException.validation(
                    List.of(new FieldProblem("note", "required", "A note is required to reject.")));
        }
        Principal checker = CurrentPrincipal.require();
        Row row = lockVisible(checker, approvalId);
        ApprovalAction action = action(row.actionType());
        if (!action.mayDecide(checker, row.branchId(), row.payload())) {
            throw denied();
        }
        requirePending(row, false);
        refuseMakerAndConflicts(checker, row, action);
        setStatus(row, "rejected", checker.userId(), note.trim(), clock.now());
        audit.record(transition(row, "core.approval.rejected", "rejected"));
        action.rejected(
                new ApprovalAction.Execution(
                        row.id(), row.branchId(), row.subjectId(), row.payload(), row.requestedBy(), checker.userId()),
                note.trim());
        return get(approvalId);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean expireOverdue(String actionType, UUID subjectId) {
        List<Row> overdue = jdbc.sql("SELECT " + COLUMNS
                        + " FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by"
                        + " WHERE r.action_type = ? AND r.subject_id = ? AND r.status = 'pending' AND r.expires_at <= ?"
                        + " FOR UPDATE OF r")
                .params(actionType, subjectId, Timestamp.from(clock.now()))
                .query(this::map)
                .list();
        for (Row row : overdue) {
            setStatus(row, "expired", null, null, clock.now());
            audit.record(transition(row, "core.approval.expired", "expired"));
        }
        return !overdue.isEmpty();
    }

    /** Marks every pending request past its expiry as expired (nightly, FR-APR-07). */
    @Transactional(propagation = Propagation.MANDATORY)
    int expireOverdue() {
        List<Row> overdue = jdbc.sql(
                        "SELECT " + COLUMNS + " FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by"
                                + " WHERE r.status = 'pending' AND r.expires_at <= ? FOR UPDATE OF r")
                .param(Timestamp.from(clock.now()))
                .query(this::map)
                .list();
        for (Row row : overdue) {
            setStatus(row, "expired", null, null, clock.now());
            audit.record(transition(row, "core.approval.expired", "expired"));
        }
        return overdue.size();
    }

    // ---- Queue (FR-APR-05) ----------------------------------------------------------------

    /**
     * Requests the principal may decide (the action's checker permission in the request's branch)
     * or made, newest first. {@code branchIds} narrows to the branches asked for (FR-BR-04).
     */
    @Transactional(readOnly = true)
    ApprovalPage list(
            List<String> statuses, List<String> actionTypes, List<UUID> branchIds, Integer limit, String cursor) {
        Principal principal = CurrentPrincipal.require();
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Map<String, Object> params = new LinkedHashMap<>();
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS
                + " FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by WHERE (r.requested_by = :me");
        params.put("me", principal.userId());
        int i = 0;
        for (ApprovalAction action : actions.values()) {
            Optional<BranchScope> scope = principal.scopeOf(action.checkerPermission());
            if (scope.isEmpty()
                    || (!scope.get().all() && scope.get().branchIds().isEmpty())) {
                continue;
            }
            sql.append(" OR (r.action_type = :type").append(i);
            params.put("type" + i, action.actionType());
            if (!scope.get().all()) {
                sql.append(" AND r.branch_id IN (:branches").append(i).append(")");
                params.put("branches" + i, List.copyOf(scope.get().branchIds()));
            }
            sql.append(")");
            i++;
        }
        sql.append(")");
        List<UUID> seeable = principal.branchFilter("core.approvals.read", branchIds);
        if (seeable != null) {
            if (seeable.isEmpty()) {
                return new ApprovalPage(List.of(), null);
            }
            sql.append(" AND r.branch_id IN (:seeable)");
            params.put("seeable", seeable);
        }
        Timestamp now = Timestamp.from(clock.now());
        params.put("now", now);
        if (statuses != null && !statuses.isEmpty()) {
            // A pending request past its expiry is shown as expired even before the nightly job.
            sql.append(" AND (CASE WHEN r.status = 'pending' AND r.expires_at <= :now THEN 'expired' ELSE r.status END)"
                    + " IN (:statuses)");
            params.put("statuses", statuses);
        }
        if (actionTypes != null && !actionTypes.isEmpty()) {
            sql.append(" AND r.action_type IN (:actionTypes)");
            params.put("actionTypes", actionTypes);
        }
        Optional<Cursor.Key> after = Cursor.decodeKey(cursor);
        if (after.isPresent()) {
            sql.append(" AND (r.requested_at, r.id) < (:afterAt, :afterId)");
            params.put("afterAt", Timestamp.from(after.get().at()));
            params.put("afterId", after.get().id());
        }
        sql.append(" ORDER BY r.requested_at DESC, r.id DESC LIMIT :limit");
        params.put("limit", size + 1);
        List<Row> rows =
                jdbc.sql(sql.toString()).params(params).query(this::map).list();
        boolean more = rows.size() > size;
        List<Row> page = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        page.getLast().requestedAt() + "|" + page.getLast().id())
                : null;
        return new ApprovalPage(
                page.stream().map(r -> response(principal, r, false)).toList(), next);
    }

    /**
     * Issue #1850: the caller's own requests that wait now, newest first, in the branches they still work at. Read by any member of
     * staff, so nothing but their own may ever come out of it; no payload, as in every list.
     */
    @Transactional(readOnly = true)
    ApprovalPage mine() {
        Principal principal = CurrentPrincipal.require();
        return new ApprovalPage(
                jdbc
                        .sql("SELECT " + COLUMNS + """
                                  FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by
                                 WHERE r.requested_by = ? AND r.status = 'pending' AND r.expires_at > ?
                                 ORDER BY r.requested_at DESC, r.id DESC LIMIT ?
                                """)
                        .params(principal.userId(), Timestamp.from(clock.now()), MAX_LIMIT)
                        .query(this::map)
                        .list()
                        .stream()
                        .filter(r -> seesBranch(principal, r))
                        .map(r -> response(principal, r, false))
                        .toList(),
                null);
    }

    /**
     * Issue #1835: the caller's own requests that were closed without an answer, because what they were about changed: the newest of
     * the last days, with the reason, until they ask for the same record again. What was closed by themselves has no reason and is left
     * out. Read by any member of staff, so nothing but their own may ever come out of it.
     */
    @Transactional(readOnly = true)
    ApprovalPage closed() {
        Principal principal = CurrentPrincipal.require();
        return new ApprovalPage(
                jdbc
                        .sql("SELECT " + COLUMNS + """
                                  FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by
                                 WHERE r.requested_by = ? AND r.status = 'stale' AND r.decided_at > ? AND r.decision_note IS NOT NULL
                                   AND NOT EXISTS (SELECT 1 FROM approval_requests n
                                                    WHERE n.action_type = r.action_type AND n.subject_id = r.subject_id
                                                      AND n.requested_by = r.requested_by AND n.requested_at > r.requested_at)
                                 ORDER BY r.decided_at DESC, r.id DESC LIMIT ?
                                """)
                        .params(principal.userId(), Timestamp.from(clock.now().minus(VALIDITY)), DEFAULT_LIMIT)
                        .query(this::map)
                        .list()
                        .stream()
                        .map(r -> response(principal, r, false))
                        .toList(),
                null);
    }

    @Transactional(readOnly = true)
    ApprovalResponse get(UUID approvalId) {
        Principal principal = CurrentPrincipal.require();
        return find(approvalId)
                .filter(r -> visible(principal, r))
                .map(r -> response(principal, r, true))
                .orElseThrow(ApiException::notFound);
    }

    // ---- Helpers --------------------------------------------------------------------------

    record Row(
            UUID id,
            String actionType,
            String subjectType,
            UUID subjectId,
            UUID branchId,
            Long amountMinor,
            String currency,
            Map<String, Object> payload,
            Integer subjectVersion,
            String status,
            UUID requestedBy,
            String requestedByName,
            Instant requestedAt,
            Instant expiresAt,
            UUID decidedBy,
            Instant decidedAt,
            String decisionNote,
            String executionError) {}

    private ApprovalResponse response(Principal principal, Row r, boolean withPayload) {
        boolean pending = waits(r);
        String status = "pending".equals(r.status()) && !pending ? "expired" : r.status();
        ApprovalAction action = actions.get(r.actionType());
        // The notice and the action's decider-only keys can name what the checker decides on (a loan of another branch
        // and its payoff), so only one who may decide reads them; the notice is worked out again (a quote) only on the
        // detail of a pending request, never per row.
        boolean readsNotice = action != null && action.mayDecide(principal, r.branchId(), r.payload());
        Map<String, Object> payload = r.payload();
        if (withPayload && !readsNotice && payload != null) {
            payload = new java.util.LinkedHashMap<>(payload);
            payload.keySet()
                    .removeAll(
                            action != null ? action.deciderOnlyPayloadKeys() : Set.of(ApprovalAction.CHECKER_NOTICE));
        }
        String notice = !readsNotice
                ? null
                : pending && withPayload
                        ? action.checkerNotice(r.subjectId(), r.payload()).orElse(null)
                        : r.payload() != null && r.payload().get(ApprovalAction.CHECKER_NOTICE) instanceof String s
                                ? s
                                : null;
        return new ApprovalResponse(
                r.id(),
                r.actionType(),
                r.subjectType(),
                r.subjectId(),
                r.branchId(),
                r.amountMinor(),
                r.currency(),
                status,
                r.requestedBy(),
                r.requestedByName(),
                r.requestedAt(),
                r.expiresAt(),
                r.decidedBy(),
                r.decidedAt(),
                r.decisionNote(),
                r.executionError(),
                withPayload ? payload : null,
                notice,
                canDecide(principal, r),
                canCancel(principal, r));
    }

    private boolean waits(Row r) {
        return "pending".equals(r.status()) && clock.now().isBefore(r.expiresAt());
    }

    private boolean canDecide(Principal principal, Row r) {
        ApprovalAction action = actions.get(r.actionType());
        return waits(r)
                && action != null
                && !r.requestedBy().equals(principal.userId())
                && action.mayDecide(principal, r.branchId(), r.payload())
                && !action.conflictedDeciders(r.subjectId(), r.payload()).contains(principal.userId());
    }

    private boolean canCancel(Principal principal, Row r) {
        return waits(r) && r.requestedBy().equals(principal.userId()) && seesBranch(principal, r);
    }

    /** Whether the person still works at the request's branch; a request of the whole business has none. */
    private static boolean seesBranch(Principal principal, Row r) {
        return r.branchId() == null || principal.canSeeBranch(r.branchId());
    }

    private boolean visible(Principal principal, Row r) {
        if (r.requestedBy().equals(principal.userId())) {
            return true;
        }
        ApprovalAction action = actions.get(r.actionType());
        return action != null && principal.may(action.checkerPermission(), r.branchId());
    }

    /** A request the principal may not see is indistinguishable from a missing one. */
    private Row lockVisible(Principal principal, UUID approvalId) {
        return jdbc.sql(
                        "SELECT " + COLUMNS
                                + " FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by WHERE r.id = ? FOR UPDATE OF r")
                .param(approvalId)
                .query(this::map)
                .optional()
                .filter(r -> visible(principal, r))
                .orElseThrow(ApiException::notFound);
    }

    private Optional<Row> find(UUID approvalId) {
        return jdbc.sql("SELECT " + COLUMNS
                        + " FROM approval_requests r LEFT JOIN users u ON u.id = r.requested_by WHERE r.id = ?")
                .param(approvalId)
                .query(this::map)
                .optional();
    }

    private void refuseMakerAndConflicts(Principal checker, Row row, ApprovalAction action) {
        if (row.requestedBy().equals(checker.userId())) {
            throw ApiException.rule("self_approval_forbidden", "The checker cannot be the maker of the request.");
        }
        if (action.conflictedDeciders(row.subjectId(), row.payload()).contains(checker.userId())) {
            throw ApiException.rule("approver_conflict", "You took part in this subject and cannot decide it.");
        }
    }

    /** @param own whoever asked is answered, who cancels it; otherwise whoever decides it */
    private void requirePending(Row row, boolean own) {
        if (!"pending".equals(row.status())) {
            throw notPending(row.status(), own);
        }
        if (!clock.now().isBefore(row.expiresAt())) {
            throw ApiException.rule("approval_expired", "The request expired.");
        }
    }

    private void setStatus(Row row, String status, UUID decidedBy, String note, Instant at) {
        jdbc.sql("""
                        UPDATE approval_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?,
                               updated_at = now(), version = version + 1 WHERE id = ?
                        """)
                .params(status, decidedBy, Timestamp.from(at), note, row.id())
                .update();
    }

    private AuditLog.Entry transition(Row row, String action, String status) {
        return new AuditLog.Entry(
                action,
                "core.approval_request",
                row.id(),
                row.branchId(),
                Map.of("status", row.status()),
                Map.of("status", status, "action_type", row.actionType(), "subject_id", row.subjectId()));
    }

    private static Map<String, Object> summary(ActionRequest request) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("action_type", request.actionType());
        m.put("subject_id", request.subjectId());
        m.put("amount_minor", request.amountMinor());
        m.put("currency", request.currency());
        return m;
    }

    private ApprovalAction action(String actionType) {
        ApprovalAction action = actions.get(actionType);
        if (action == null) {
            throw ApiException.rule("unknown_action_type", "No module handles action type " + actionType + ".");
        }
        return action;
    }

    /** A refusal worth trying again (a concurrent write, a lock, too many requests): it leaves the request pending. */
    private static boolean transientRefusal(ApiException e) {
        return e.status() == HttpStatus.TOO_MANY_REQUESTS || TRANSIENT.contains(e.code());
    }

    private static final java.util.Set<String> TRANSIENT =
            java.util.Set.of("version_conflict", "idempotency_in_progress", "lock_timeout");

    /** Two people answered at the same moment (issue #1850): the one who came second is told what the first one did. */
    private static ApiException notPending(String status, boolean own) {
        String said = switch (status) {
            case "approved" ->
                own
                        ? "This request was approved before you cancelled it, so it was not cancelled."
                        : "This request is already approved.";
            case "rejected" ->
                own
                        ? "This request was refused before you cancelled it, so it was not carried out."
                        : "This request is already refused, so it was not carried out.";
            case "cancelled" ->
                own
                        ? "This request is already cancelled."
                        : "Whoever asked cancelled this request, so it was not carried out.";
            default -> "This request is closed, so it was not carried out.";
        };
        return new ApiException(HttpStatus.CONFLICT, "invalid_status_transition", "Invalid status transition", said);
    }

    private static ApiException denied() {
        return new ApiException(
                HttpStatus.FORBIDDEN,
                "permission_denied",
                "Permission denied",
                "You do not have permission to perform this action.");
    }

    private Row map(ResultSet rs, int n) throws SQLException {
        return new Row(
                rs.getObject("id", UUID.class),
                rs.getString("action_type"),
                rs.getString("subject_type"),
                rs.getObject("subject_id", UUID.class),
                rs.getObject("branch_id", UUID.class),
                rs.getObject("amount_minor", Long.class),
                rs.getString("currency"),
                mapper.readValue(rs.getString("payload"), MAP),
                rs.getObject("subject_version", Integer.class),
                rs.getString("status"),
                rs.getObject("requested_by", UUID.class),
                rs.getString("requested_by_name"),
                instant(rs.getTimestamp("requested_at")),
                instant(rs.getTimestamp("expires_at")),
                rs.getObject("decided_by", UUID.class),
                instant(rs.getTimestamp("decided_at")),
                rs.getString("decision_note"),
                rs.getString("execution_error"));
    }

    private static Instant instant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
