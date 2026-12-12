# ADR-158: A count by someone who may not commit waits for the owner

## Status

Accepted (issue #1069, the owner's requirements of 12 Dec 2026 added to pull request #1071). Builds on ADR-157 and keeps its
decisions; changes who holds `retail.stocktake.see_expected` (decision 1 of ADR-157 named the owner alone by default). Adds the
permission `retail.stocktake.count`, the count states `waiting` and `sent_back`, and three routes (migration `V165`).

## Context

Before this, saving a count (`POST /retail/stocktakes`) needed `retail.stocktake.commit`, held by the tenant administrator and
the storekeeper. A count was recorded as a **draft** (its counts and the app's number at the time, nothing moved) and the same
person, or anyone with commit at the branch, then **committed** it (Save the count), which wrote the adjustments. Unfinished
drafts were listed for committers (issue #728) and could be thrown away (issue #656). So the draft already did half of what the
owner now asks: it holds a count without touching stock, and a committer finishes it. What was missing:

- Anyone without commit could not save a count at all, so staff and managers could not count for the owner.
- The draft list is for finishing one's own work, not for approving someone else's: it names no counter, no differences, and has
  no way to answer a line or send the count back.
- Branch managers and supervisors did not see the app's number while counting (ADR-157 gave it to the owner alone).

The owner asked (12 Dec): managers and supervisors see the app's number, sales and till staff stay blind; anyone who may count
saves the count as Waiting for the owner, without touching stock; only a holder of commit approves, line by line (Use the count
or Keep the app number), or sends it back with a note; managers and supervisors never approve; the audit names who counted and
who approved.

## Decision

1. **Counting and committing are two permissions.** `retail.stocktake.count` (not money moving) now guards
   `POST /retail/stocktakes`. It is held by `tenant_admin`, `retail_storekeeper`, `branch_manager`, `retail_supervisor` and
   `retail_sales`. `retail.stocktake.commit` is unchanged and stays with `tenant_admin` and `retail_storekeeper` only, so a
   manager or a supervisor counts but never approves. `branch_manager` also gets `retail.stock.read`, which it lacked, so a
   manager can open Count stock.
2. **Who sees the number while counting.** `retail.stocktake.see_expected` is given to `branch_manager` and `retail_supervisor`
   as well as `tenant_admin`. Sales and the till stay blind.
3. **A count by someone without commit waits.** The server decides from the caller's permissions at the branch: with commit the
   count is a draft and everything works as before (review, Save the count, Finish it, Throw it away, a count kept on the phone
   committed on arrival). Without commit it is saved with the status `waiting`: the counts and the app's number at the time are
   kept, stock and the books are not touched, and a count kept on the phone and sent with `commit` waits too. A waiting count
   holds its items like a draft does (a quantity correction of them, and the closing of the branch, are refused while it waits).
4. **Approve is the existing commit.** `POST /retail/stocktakes/{id}/commit` accepts a draft or a waiting count. Its body gains
   `keep_app_number`, the product ids the approver keeps at the app's number: each moves nothing, is marked
   `kept_app_number` on its line, and needs no big-drop tick. Every other line is taken from the count, measured against the
   app's number when it was counted, as every commit is. On the owner's screen a big drop (more than half of what the app
   holds) starts with no answer, so the owner chooses for it before Approve sends anything; a big drop taken from the count is
   sent as ticked.
5. **Send back ends the count with a note.** `POST /retail/stocktakes/{id}/send-back` with a required `note` (1 to 300
   characters) sets `sent_back`, `sent_back_by`, `sent_back_at` and `sent_back_note`. Stock never changes. A count sent back is
   final, like a committed or a thrown-away one (the update guard says so); the counter counts again in a new count.
6. **Two lists.** `GET /retail/stocktakes/waiting` (commit at the branch, or every branch where the caller commits) gives the
   owner the waiting counts, oldest first: branch, who counted (id and name), when, how many items and how many differ.
   `GET /retail/stocktakes/mine` (count at the branch) gives the counter their own waiting counts and any sent back since
   their last count there, with the note. Both show on Count stock: the owner's list above the sheet, opening one count to
   answer; the counter's notices at the top.
7. **The audit is the existing trail plus the counter.** `retail.stocktake.created` records the status; `retail.stocktake.committed`
   (the actor is who approved) records the status it came from (`waiting` or `draft`), `counted_by` and how many lines were kept
   at the app's number; `retail.stocktake.sent_back` records who sent it back, the counter and the note. The line keeps the old
   (`expected_qty`) and new (`counted_qty`) numbers and the difference written (`committed_variance_qty`).

## Consequences

**Better:** staff and managers count for the owner without the right to change stock; the owner sees each difference with the
counter's name and answers it line by line; the commit, its checks and its postings are the ones already proven, not a second
path; the draft flow of committers is untouched.

**Worse:** the route `POST /retail/stocktakes` changed permission, so a client or a test that sent only
`retail.stocktake.commit` must also send `retail.stocktake.count` (every seeded role that commits now holds both). Sales staff
can now count, which is wider than before, though nothing they count moves stock until the owner approves. A waiting count
blocks a quantity correction of its items until it is answered.

**Watch for:** a counter who later gains commit and approves their own waiting count (no rule forbids it today, since a
committer's own counts never wait); waiting counts left unanswered for long (the list is capped at 50, oldest first, so the
oldest are always shown).
