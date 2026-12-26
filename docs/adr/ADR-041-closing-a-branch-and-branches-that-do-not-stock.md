# ADR-041: Closing a branch keeps its history; a branch can be marked as not stocking

## Status

Proposed (2026-10-20, issue #329; not yet accepted by the product owner). Builds on ADR-017 and ADR-020. The migration is `V61`, the first free number after `V60`. Amended by ADR-089
(`POST /branches` also takes `stocks_goods`, so a branch that keeps no goods is created as one).
Amended 2026-12-26 (issue #1582): a closed branch is left out of every stock total by default; see the amendment at the end.

## Context

A shop owner has a shop that has not sold since August and a head office that only keeps accounts. The closed shop still
appears in the branch picker and in the stock list, and the head office appears wherever stock can be received, so stock
is sometimes added there by mistake. The platform already had half of the answer: `branches.status` accepts `active` and
`inactive`, `POST /branches/{id}/deactivate` sets `inactive` (refused while loans, savings or investments are open),
`Branches.findActive` and `/me` leave an inactive branch out, and the retail stock reads keep an inactive branch that still
holds a balance as a column so totals agree with the valuation. What was missing: a way back, a check of what the owner
is closing over, a stock list that leaves a closed shop out by default, a way to say that a branch keeps no goods, and a
screen.

## Decision

- **Closed is the existing `inactive` status; no new status value.** The owner's word is "closed"; the stored value and
  every existing check on `status = 'active'` stay as they are. The API and screens say closed. `deactivate` becomes
  `POST /branches/{id}/close` and a new `POST /branches/{id}/reopen` reverses it. Both need `If-Match` and are audited
  (`core.branch.closed`, `core.branch.reopened`). The head office cannot be closed. Reopening is subject to the plan's
  branch limit like creating a branch.
- **Nothing is deleted, moved or posted by closing.** History, closing stock and sales stay and remain in reports
  (the stock-by-location report and the valuation keep a closed branch that holds stock, flagged `closed`). The default
  stock list (`GET /retail/stock/all-branches`) leaves closed branches out; `include_closed=true` adds the ones that hold
  stock, and the response says how many were left out (`closed_branches`) so the screen offers a Show closed switch.
- **A warning, not a block, over stock and transfers on the road.** If the branch holds stock or has a transfer that is
  dispatched and not received, closing is refused with 422 `branch_close_needs_reason`, in plain words with the stock
  value, until the administrator sends a `reason`. The reason is kept on the branch (`closed_reason`) and in the audit row
  with the figures shown. Nothing is written off or moved automatically. The check is supplied by the module that keeps
  the goods through the port `core.tenancy.BranchClosingCheck` (retail implements it), so the core names no vertical.
- **Not stocking is a branch flag, `branches.stocks_goods` (default true).** A branch that keeps no goods is refused for
  sales (and their price resolution), restocks, purchase orders and goods receipts, transfers into it (and the receipt
  of a transfer), stock-takes (made or committed) and the restock side of a customer return, with 422
  `branch_not_stocking`, enforced on the server in `RetailBranchContext` (`resolveStocking`, `requireStocks`,
  `requireStocksReceiving`). It stays in cash book and administrator scope exactly as before: only goods are refused.
  Goods can still **leave** it: a branch that keeps no goods may be the source of a transfer and may report usage and
  damage, so stock that ends up there (an old balance, or a void of a sale made before the flag was set) is never
  stranded, and the flag need not be switched back to move it. Voids stay allowed, because the sale exists.
  Marking a branch as not stocking is refused (422 `branch_still_has_stock`) while it holds stock, has a transfer on
  the road or has a stock-take started and not committed, because the stock would arrive where nothing can take it in;
  move it first.
- **Concurrency.** Every retail write that names a branch reads the branch row `FOR SHARE` in its own transaction
  (`Branches.lockBranch`), and a close or a not-stocking change holds it `FOR UPDATE`. A write that is checking the
  branch therefore queues behind the change and sees it, and the change waits for a write already past its check, so
  goods cannot land in a branch that has just stopped keeping them and a sale cannot commit at a branch that has just
  closed. Read only requests read the branch plainly. A rename or a new location takes no explicit lock and relies on the version
  check of its own update, so it never holds up a sale; only a change of the flag, a close and a reopen take the lock. A
  request that waits for the row longer than its lock timeout (5 seconds with an `Idempotency-Key`) gets 409 `lock_timeout`
  ("Try again in a moment") and saved nothing.
- **A closed branch may still receive a transfer already on the road to it** (the goods are physically there). The ledger
  normally refuses an entry for an inactive branch; the two entries of a transfer receipt (the receipt and the shortage)
  alone carry a flag (`EntryRequest.allowClosedBranch`, set through `Posting.closedBranchOk`) so the ledger checks that the
  branch exists, not that it is open. The stock then sits in the closed branch, outside the default stock list but in the valuation, and the Branches screen
  shows what a closed branch still holds. The importer refuses a balance row for a branch that keeps no goods and reports
  it like any other refused row.
  `/me` reports `stocks_goods` per branch so the sale, restock and transfer forms skip it, and the default branch avoids it.
- **Permission: the existing `core.branches.manage`** (tenant administrator only, chapter 8). Reads stay `core.branches.read`.
  No permission is added.
- **A Branches screen under Business set-up** lists the branches in plain words with Close, Reopen and the stocking
  switch, a Show closed filter and a Closed badge.

## Consequences

**Better:**
- One status vocabulary; every existing `findActive` caller already treats a closed branch correctly.
- Reversible and audited; the owner sees the stock value before agreeing.
- A head office that keeps no goods can no longer receive stock by mistake, whatever the screen.

**Worse, and to watch:**
- A tenant that already has an inactive branch holding stock will see its default all-branches stock total drop after
  deploy (the branch is now left out unless asked for); the valuation does not change. The stock list says how many
  closed shops are hidden, and the release note says so.
- A closed branch's stock stays on its books until the owner moves it or writes it off before closing; the default stock
  total no longer includes it, while the valuation still does. The warning says so.
- The migration adds three columns to `branches` (expand only). The real `V` number must be set at merge.

## Amendment (2026-12-26, issue #1582): a closed branch is left out of stock totals by default

**Why.** A client closed a shop long ago and threw its stock away without recording it. The stock stayed on that branch's books,
and the valuation, the owner dashboard and the other totals over all shops kept counting it, so the owner's stock totals were wrong.
The product owner decided on 26 Dec 2026 to change one point of the decision above.

**What changes.** A closed branch (`inactive`) is left out of every stock total over all shops unless closed branches are asked
for with `include_closed=true`:

- `GET /retail/reports/valuation` leaves out a closed branch's branch line, its item rows and its part of every total, and says
  how many closed branches in scope hold stock and were left out (`closed_branches`, as My stock counts them; one that holds no
  stock and only an inventory balance is not counted). Stock value offers
  Show closed shops, which asks with `include_closed=true` and shows those shops flagged "(closed)". This replaces "the
  valuation keeps a closed branch that holds stock, flagged `closed`" in the decision above. The value of a past day (`as_of`)
  leaves out only the branches already closed at the end of that day, in the business's time zone: closing a branch later never
  changes what the stock was worth before. A reopened branch is counted for every day, as its earlier closing is not kept.
- The owner dashboard's stock value and out of stock and low counts (`GET /retail/reports/dashboard`, which also takes
  `include_closed`), the low stock count on the retail home, the owner's brief facts, the stock lists of Sales analysis, Stock
  health's cover, reorder, dead stock and slow movers, What my stock is worth (business evaluation) and Item by shop's stock
  columns, one item's page (`GET /retail/stock/items/{product_id}`, `include_closed`) and Stock by location
  (`GET /retail/reports/stock-by-location`, `include_closed`). My stock in All shops already left closed branches out unless
  asked (`/retail/stock/all-branches`, `/retail/stock/summary`).
- An item with sizes and colours (`GET /retail/product-families/{family_id}`): its stock in all, per branch and per size is that
  of the open branches, so it agrees with My stock. That answer, one item's page and Stock by location say how many closed
  branches were left out (`closed_branches`), and their screens say "1 closed shop with stock is not counted."
- **Sales count, stock does not.** Where one list reads both, the two sides have a filter each: an item a closed branch sold is
  not a slow mover and not in Items not sold (Sales analysis, its Export and the brief), while the quantity beside an item is that
  of the open branches. What my stock is worth works the days of stock out of the open branches' stock and the same branches'
  sales; a closed branch keeps its card for its profit, has no days of stock, and `stock_covers` says what the stock covers beside
  `covers`, which is what the sales cover. This report and Item by shop have no `include_closed`.
- The Export of Stock value follows the screen: closed branches only while Show closed shops is ticked (`include_closed: yes`),
  each marked (closed). Without them the file is headed All open shops and says how many closed shops with stock it does not
  count.
- A closed shop keeps its line on the owner dashboard for its sales. The line carries `branch_name`, `branch_code` and `closed`,
  so the screen names it although `/me` leaves it out.
- The figures' `covers` say "All open shops" when a closed shop was left out (`Branches.withoutClosed`, then
  `Branches.cover`, as issue #1401 has it).

**What does not change.** Nothing is deleted, moved or written off: the closing stock stays recorded on the closed branch, and
`include_closed=true` shows it. Its sales, profit, credit and history stay in every sales and profit report, and the stock-take
differences of past days (Daily profit, Stock health's shrinkage) still count it. Two reads keep a closed branch's stock on purpose:
the owner's data copy (its Overview and Shops at a glance show every shop in columns of its own and total them, ADR-202), because a
copy leaves nothing out; and the one-product read `GET /retail/products/{product_id}`, which warns, before an item is switched off,
of stock left anywhere.

**Issue #1401, for stock totals only.** Issue #1401 made every total over all shops include closed branches and name their part.
For stock totals that is undone: a closed branch is not counted unless asked for, and the `covers` line says so. For money totals
(sales, profit, what buyers owe, what is owed to suppliers) issue #1401 stands.

**Consequence, said plainly.** Closing stock left out of the totals is not shown as a loss anywhere. The inventory account still
holds it, so the valuation of open shops no longer agrees with the inventory account over every branch, and the difference is the
hidden closing stock. A real loss is recorded with a write-off (a damage or usage report, or a stock count, before or after
closing), which posts it to profit; hiding a closed shop records nothing.

**Better:** the owner's stock totals are what the open shops hold. **Worse:** stock forgotten on a closed shop no longer shows in
the totals, so it can stay unnoticed; the "N closed shops with stock left out" line on Stock value and My stock is what tells them.

