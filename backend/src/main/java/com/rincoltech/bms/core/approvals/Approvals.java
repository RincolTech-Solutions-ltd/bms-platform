package com.rincoltech.bms.core.approvals;

import java.util.Map;
import java.util.UUID;

/**
 * Requests an action that needs a checker (FR-APR-01). Called by the module that owns the action,
 * inside its own transaction, after its own validation. Below the tenant's threshold (when the
 * action allows one) the action executes at once; otherwise a pending request is stored and the
 * action has no effect until a checker approves it.
 */
public interface Approvals {

    Outcome request(ActionRequest request);

    /**
     * As {@link #request(ActionRequest)}, for a request the platform raises (a payment the provider reported reversed): the maker is the tenant's
     * non-login system user, who holds no permission, or a person the caller names who asked the platform to raise it again (and who
     * then, as the maker, can never decide it); the maker's permission is not asked. It never executes
     * at once (an action with a threshold is refused here), the checker is a person, and a request for the same action and
     * subject that is still pending is returned as it is instead of being refused, so raising it again is idempotent.
     */
    Outcome requestAsSystem(java.util.UUID makerUserId, ActionRequest request);

    /**
     * Ends the request of this action still pending on this subject as {@code stale}, with a note the checker reads on the
     * request, because the facts it stood on no longer hold (the provider says a payment it called reversed is completed
     * again). Nothing is executed. Returns whether a pending request was ended.
     */
    boolean markStale(String actionType, java.util.UUID subjectId, String note);

    /**
     * Issue #1811: as {@link #markStale}, for a subject the caller changed or cancelled themselves: the audit entry names the
     * caller, not the maker as the system. Issue #1835: the approvers, and whoever asked, hear once that it no longer waits; the caller, who did it, does not,
     * and the note is kept on the request only for a maker who is somebody else (the audit entry always has it).
     */
    boolean endAsChanged(String actionType, java.util.UUID subjectId, String note);

    /**
     * Issue #918: ends the request of this action still pending on this subject whose expiry has passed as {@code expired}
     * now, as the nightly run would (FR-APR-07), so a module that allows one request per subject can take a new one before
     * that run. Returns whether one was ended.
     */
    boolean expireOverdue(String actionType, java.util.UUID subjectId);

    /**
     * Issue #819 (ADR-124): the branch of a request of this action still pending whose payload's top-level {@code field} is
     * {@code value}, in the caller's transaction; empty when there is none. A module asks it only of its own action type
     * (an expense waiting for an administrator names its receipt photo in its payload).
     */
    java.util.Optional<java.util.UUID> pendingWith(String actionType, String field, String value);

    /**
     * Issue #1811: the requests of this action that wait for a checker now, by the subject they are about, for a page that says so on
     * the record itself; a subject with none is absent, and a request past its expiry waits no longer. A module asks it only of its
     * own action type, for subjects the caller may already read.
     */
    java.util.Map<UUID, UUID> waiting(String actionType, java.util.Collection<UUID> subjectIds);

    /** Issue #1835: as {@link #waiting}, every subject of this action with a request that waits now, for a list that filters on it. */
    java.util.Set<UUID> waitingSubjects(String actionType);

    /**
     * Issue #1835: the last answer to the requests of this action on this subject, when it was a refusal and the subject is still
     * what was refused ({@code subjectVersion}); empty once it was asked for again or changed. For a page that says on the record
     * who refused it and why, to people who may read the record.
     */
    java.util.Optional<Refusal> refused(String actionType, UUID subjectId, int subjectVersion);

    /** @param byName the full name of whoever refused it, or {@code null} when the person is gone */
    record Refusal(String byName, java.time.Instant at, String note) {}

    /**
     * Issue #1835: why the caller's own last request of this action on this subject was closed without an answer; empty when the
     * last request is somebody else's or ended otherwise, and when the caller closed it themselves. For the record's own page.
     */
    java.util.Optional<Closed> closed(String actionType, UUID subjectId);

    record Closed(java.time.Instant at, String note) {}

    /**
     * Issue #1811: what the caller may do with a request that waits: exactly the {@code can_decide} and {@code can_cancel} of the
     * approvals queue, so a page never offers an approval the queue would refuse. {@code approverAvailable} says whether anybody
     * active in the business may decide it now, so a page promises no approval that nobody can give. All false for a request that
     * no longer waits.
     */
    Reader reader(UUID approvalId);

    record Reader(boolean canDecide, boolean canCancel, boolean approverAvailable) {}

    /**
     * Issue #1740 (ADR-249): a request a module made earlier, found by its id: what it is about, and the body its maker is
     * answered with, which says so once the request no longer waits. A module asks it only of its own requests.
     */
    java.util.Optional<Asked> asked(UUID approvalId);

    /** @param subjectId the record the request is about, or will make once approved */
    record Asked(UUID subjectId, ApprovalWaiting waiting) {}

    /**
     * Issue #1850: whether the caller has anything to do with asking: they may send something that the business's rules put to a
     * second person, or a request of theirs still waits (the rule was switched off since). For the menu, which offers the page
     * of their own requests only then.
     */
    boolean callerAsks();

    /**
     * As {@link #request(ActionRequest)}, weighed against the rule the caller already read to decide to ask (ADR-091), so the rule
     * is read once: a switch saved between the caller's read and this call cannot run at once an action the caller will answer as
     * waiting. The request then waits for a checker as the caller decided.
     */
    Outcome request(ActionRequest request, Rule decided);

    /**
     * ADR-091: the bound business's rule for an action type: whether it asks now and from what amount. A module that decides for
     * itself whether to ask (a return, a write-off, a void) reads this, so the switch on the approval rules is kept everywhere.
     */
    Rule rule(String actionType);

    /**
     * @param on whether the action asks for a second person at all; always true for an action that is not switchable
     * @param thresholdMinor the amount from which it asks; 0 means every one asks
     */
    record Rule(boolean on, long thresholdMinor) {

        public boolean asks(long amountMinor) {
            return on && amountMinor >= thresholdMinor;
        }
    }

    /**
     * @param subjectVersion the subject's {@code version} now, checked again on approval
     * @param amountMinor the amount the queue and the checker see, or {@code null}
     * @param thresholdMinor the amount weighed against the tenant's threshold: the same as {@code amountMinor} unless
     *     the action weighs a running total (a waiver weighs everything waived on the loan with it)
     * @param payload the snapshot executed on approval (FR-APR-08); JSON-compatible values only
     */
    record ActionRequest(
            String actionType,
            UUID branchId,
            UUID subjectId,
            Integer subjectVersion,
            Long amountMinor,
            Long thresholdMinor,
            String currency,
            Map<String, Object> payload) {

        public ActionRequest(
                String actionType,
                UUID branchId,
                UUID subjectId,
                Integer subjectVersion,
                Long amountMinor,
                String currency,
                Map<String, Object> payload) {
            this(actionType, branchId, subjectId, subjectVersion, amountMinor, amountMinor, currency, payload);
        }
    }

    /** @param approvalId the pending request, or {@code null} when the action executed at once */
    record Outcome(boolean executed, UUID approvalId) {}
}
