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
8. **Blind means every count route, not only the count sheet** (review of pull request #1071). The app's number
   (`expected_qty`) and the differences (`variance_qty`, `committed_variance_qty`) of a count are sent only to someone who
   holds `retail.stocktake.see_expected` or `retail.stocktake.commit` at its branch: on `POST /retail/stocktakes`,
   `GET /retail/stocktakes/{id}` and the commit and send-back answers. For anyone else they are left out, and
   `GET /retail/stocktakes/mine` leaves out how many lines differ. Offline, a counter without either permission never sees the
   review worked out on the phone, which shows what the phone's copy of the sheet holds: the count goes straight to the owner,
   kept on the phone until it is back online.
9. **Sales staff keep My stock** (decision recorded in the review of pull request #1071). "Blind" covers the count screen and
   the count routes only. A seller who holds `retail.stock.read` still reads quantities on My stock, as before this change;
   hiding them there would be a separate decision.
10. **Branch managers read stock** (decision recorded in the review of pull request #1071). Giving `branch_manager`
    `retail.stock.read` (decision 1) is accepted: the owner said on 12 Dec that managers already see stock on My stock and in
    the daily sales, so it widens nothing the owner had not meant them to see.
11. **A count's difference is applied once.** Every count measures its difference against the app's number when it was
    counted. When two counts hold the same item and one is saved (committed or approved) after the other was recorded, saving
    the other would take its difference on top, and the item would move twice. So the commit refuses, with 409
    `stock_moved_since_count` naming the items and listing their `product_ids`, any line taken from the count whose item
    another count at the branch took from its count and saved after this one was recorded. It is asked under the balance
    locks the commit already takes, so two approvals at the same moment are ordered. The owner's screen sets each item named
    to Keep the app number and asks for Approve again, so the rest of the count is saved without counting it all again. A
    line another count kept at the app's number does not count, since it moved nothing. Recording a count reads each app's
    number under the same balance lock (made at 0 for an item the branch never held), taken in product order as the commit
    takes them, and dates the count after the locks;
    a commit is dated when it is written, not when its transaction began (both `clock_timestamp()`). So a count recorded while
    another count of the item is being saved either waits for it and measures against its result, or is recorded first and
    its own approval is refused. On a committer's own review, which has no Keep the app number, the items named go back to
    the count sheet empty, with a line saying so, to be counted again. The refused review is thrown away; one opened with
    Finish it puts its other counts on the sheet first (where the sheet has none of its own), so nothing counted is lost.
12. **Only one answer wins.** Approve and Send back both lock the count first and act only on a waiting count, so two approvers
    at once, or an approval racing a send back, end with one success and one 409 (`stocktake_committed` or
    `stocktake_not_waiting`), and stock moves once at most.
13. **The owner's list is for the whole business.** The owner's screen asks for the waiting counts with no branch, so it lists
    every branch where they may approve, each row naming its branch (`branch_name`), and it shows on My stock as well as on
    Count stock. The list holds the oldest 50 and says so when more are waiting.
14. **Approve says what it does, not a final number.** A line taken from the count reads "Takes away 2 from today's stock" or
    "Adds 3 to today's stock", since sales and deliveries recorded after the count stay in the stock; a line kept reads
    "Today's stock does not change."
15. **The count's one action is in reach.** On a phone, the count sheet's primary action (Review the count, or Send to the
    owner, with the live number counted) is the shared sticky ActionBar at the bottom of the screen, outside the lists, with the
    reasons it refuses said inside the bar; a Review link sits beside Counted items at the top.

## Consequences

**Better:** a blind counter reads no app number on any count route; two counts of one item never move it twice; staff and managers count for the owner without the right to change stock; the owner sees each difference with the
counter's name and answers it line by line; the commit, its checks and its postings are the ones already proven, not a second
path; the draft flow of committers is untouched.

**Worse:** the route `POST /retail/stocktakes` changed permission, so a client or a test that sent only
`retail.stocktake.commit` must also send `retail.stocktake.count` (every seeded role that commits now holds both). Sales staff
can now count, which is wider than before, though nothing they count moves stock until the owner approves. A waiting count
blocks a quantity correction of its items until it is answered.

**Watch for:** recording a count now takes the balance lock of every counted item, so a count of a thousand items waits
behind a sale of one of them, and the other way round, for as long as either takes. Recording a count of an item the branch
has never held makes its balance row at 0 so there is a row to lock; the row holds no stock. A counter who later gains commit and approves their own waiting count (no rule forbids it today, since a
committer's own counts never wait); waiting counts left unanswered for long (the list is capped at 50, oldest first, so the
oldest are always shown).
