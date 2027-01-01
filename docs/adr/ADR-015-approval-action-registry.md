# ADR-015: Maker-checker actions are registered by the modules that own them

## Status

Accepted (2026-09-29). Implements FR-APR-01 to FR-APR-08 and chapter 8 section 8.4 in MVP
increment 1 (issue #7).

## Context

Chapter 8 section 8.4 lists thirteen action types that need a second person; all but three belong
to the lending vertical (disbursement, reversal, waiver, write-off, restructure, savings and
investment withdrawals, collateral release, member transfer, credit refund). Chapter 6 drafted
`approval_requests.action_type` as a CHECK list of those thirteen values. ADR-001 and ADR-002 say
the core never names a vertical: a core table whose constraint enumerates lending actions, and a
core service that switches on them, would make the core change with every vertical action and
would not work for the retail vertical.

The mechanism also has to be built and proven in increment 1, before any of the listed actions
exists (the first, the manual journal, arrives in increment 2).

## Decision

- An action that needs a checker is a Spring bean implementing `core.approvals.ApprovalAction`,
  declared by the module that owns the action: its `action_type`, `subject_type`, maker and
  checker permissions, whether the tenant threshold applies, how to read the subject's current
  version, which users may not decide it besides the maker (FR-APR-03), and how to execute a
  stored payload. The approvals module collects the beans and never names one.
- The module's own endpoint validates, then calls `Approvals.request(...)` in its transaction.
  Below the threshold (when allowed) the action executes at once and is audited; otherwise a
  pending request stores the payload snapshot and the subject version, and nothing else happens.
- `approval_requests.action_type` is checked for shape only
  (`^[a-z][a-z0-9_]{2,62}$`); the registry refuses an unknown type at request and decision time.
  The chapter 8 table remains the list of action types and their permissions, and each module's
  bean must match its row.
- Approval executes the stored payload in the transaction that records the decision. An expired
  request becomes `expired` and a changed subject makes it `stale`; both are committed before the
  error is returned. A failure of the action rolls the decision back and records the error on the
  still pending request (FR-APR-06). The checker is never the maker: the service refuses, and the
  database CHECK `approval_checker_is_not_maker` refuses too.
- Every approval route declares `core.approvals.read`; the checker permission of the action type
  is then required in the request's branch (a route can declare only one fixed permission,
  FR-IAM-03). The queue shows what the user may decide in their branches plus what they made.
- Increment 1 proves the mechanism with a test-only action type registered in the test sources;
  production has no action registered until increment 2.

## Consequences

**Better:**

- A vertical adds a checker action without touching the core's schema or code.
- The core stays free of lending vocabulary, as ADR-001 requires.

**Worse:**

- The database no longer rejects a misspelt action type; only the registry does.
- A module that is switched off or removed leaves requests whose type no bean handles; such a
  request cannot be decided (`unknown_action_type`) until the module returns.

**Watch for:**

- Each new action bean needs its row in chapter 8 section 8.4 and a test that its permissions
  match; review item 13 of the spec review (the subject type of each action) is decided when
  each action is built.
- Threshold splitting (review item 14) is not addressed; revisit before disbursements.

## Addendum of 2026-10-22 (issue #264, review of #270): the nightly arrears run keeps the loan's version

The nightly arrears run (FR-ARR-01) moves DPD, arrears and item statuses every night. It writes them
without raising `lending_loans.version`, and writes nothing when nothing moved. A version raised every
night would make every pending approval on an overdue loan (a reversal, a write-off, a waiver) stale
overnight and refuse it at its decision (FR-APR-08). This is safe because each registered action
checks its own facts again when it executes, under the loan's row lock; the version guards against
a person's change that the checker has not seen, and the night's recompute is not one. A money event
(repayment, reversal, write-off, waiver) still raises the version.

A consequence the checker should know: a pending write-off (or waiver) executes on the loan's balance at
execution time, which the overnight recompute may have moved since the request; the decision screen
shows the balance at decision time, and that is what is written off.

## Addendum of 2027-01-01 (issue #1838): the version is read under the lock the action takes

`subjectVersion` runs in the approval's transaction right before `execute`. Read without a lock, a change
that commits between the two was carried out on the approval of what it replaced: a loan written off after
a repayment the checker never saw, a sale voided after it moved. So every action that reads a version reads
it `FOR UPDATE` and takes its locks in the order `execute` takes them (the payment order before the loan, the
account or the receipt), which adds no new order and so no new deadlock. The request itself is locked first, as
before; whatever holds the subject and ends a request skips one that is being decided. Left without a lock,
because `execute` refuses every such change itself. Under its own locks: the void of a return (its version moves only
when it is voided), the allocation and the refund of a held payment (it moves only when it is settled), a stock
correction and a statement fee. Without a lock: a statement line, which takes none, a unique key refuses a second mark.
An expense has no record before it is approved, so there is nothing that could change.

A request that ends because its subject changed keeps the reason in `decision_note` (issue #1835): the checker
reads it, and whoever asked reads it, on the record's own page (`ApprovalAction.page`) or on Approvals, for 7 days or
until they ask for the same record again. Neither is told to ask again in general, since the thing may be done already:
an expense is a new record each time, a receipt may be settled, a fee posted. Only an action that says so
(`askAgainWhenChanged`: it is about one record, which refuses to be done twice) names whom to ask, and only to the checker.
The kept reason itself says what happened and never what to do, and no savings or bank balance, for every action: a refusal
written for a form carries its fact beside its advice (`ApiException.withFact`), and `RequestSupersededException.because`
keeps the fact. A refusal without a declared fact loses its sentences with an amount, which may be a balance, and those that invite doing
it again. `ApprovalReasonGuardTest` proves both, and that no declared fact uses the words again, another, enter, choose or
pick; it cannot know advice in other words, so whoever adds a refusal on the approval path reads it as the reason it may become.
The reason never says that nothing was done: a renewal takes its interest and fee when it is asked for, so
`ApprovalAction.notCarriedOut` lets it say what stays, and its checker is not told to have it sent again. No other action moves
money when it is asked for: bringing in a loan records the loan, outside the books, and a reversal the provider reported marks the
payment as under review; the rest only store the request.
When whoever asked made the change, no reason is kept on the request, only in the audit entry. Reading one's own closed
requests needs no permission (`GET /approvals/closed`), because most who ask do not hold `core.approvals.read`.

## Addendum of 2027-01-01 (issue #1850): one's own requests need no permission

`core.approvals.read` opens the queue of what others asked. Somebody who may only ask was told to cancel a request on a page
they could not open. So three routes ask for a signed-in member of staff and nothing else, and give only what that person asked
for: `/approvals/mine` (what waits), `/approvals/closed` and the cancel. The person is the principal, never a parameter; the
business is kept apart by row level security, and a branch they no longer work at by the server, in the list and in the cancel.
The queue, one request with its payload, approve and reject keep the permission.

The cancel and the decision lock the request before they read its status, so one waits for the other and finds what it did; the
second is told in words (`invalid_status_transition`).

`/me` says in `asks_approval` whether the menu lists the page. It asks the registry (`Approvals.callerAsks`), so a new action
needs nothing more, and `core.identity` now depends on `core.approvals`, which depends on no module that depends on identity.
