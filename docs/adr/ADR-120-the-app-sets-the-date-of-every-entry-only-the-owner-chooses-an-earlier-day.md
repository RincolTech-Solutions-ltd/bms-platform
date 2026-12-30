# ADR-120: The app sets the date of every entry; only the owner chooses an earlier day, with a reason

## Status

Proposed (issue #811, 3 Nov 2026; FR-RET-85). Amends ADR-022 (the cash book, whose records took any business date up to
today), the date fields of Buy stock (FR-RET-06) and Move stock (issue #84), and ADR-115 decision 8 (issue #799: sales
staff opened any day of this month; an earlier day is now the owner's only, decision 2). Adds the permission `retail.entry.backdate`
in migration `V131`, the next number after `V130` on main; renumbered at merge if needed. Leaves ADR-067 (offline sales)
unchanged. Amended for expenses and savings by ADR-137 (issue #1007): anyone who records them may also choose any of the last 7 days, with no reason, never a banked day or a day before the first live day; the owner keeps every earlier day. Amended for savings by ADR-130 (issue #957): an undated savings save within a short grace after midnight (30 minutes by default) whose form
was shown before it is saved for the form's day, with no backdate asked.

## Context

The owner compared the old app with BMS screen by screen on 3 Nov 2026. In the old app the date and time of every entry were
set by the app, as a sale's still is in BMS. In BMS, expenses, savings, banking, withdrawals, advances and their repayments,
Buy stock and Move stock showed a date box that took any day up to today. Anyone recording one of them could therefore date it
into a day whose cash was already counted and banked, which changes that day's figures without anyone noticing. The owner
asked, months ago, that the app set the date, and that only the owner may put an entry on an earlier day.

## Decision

1. **The server dates the entry.** On `POST /retail/expenses`, `/savings`, `/bankings`, `/withdrawals`, `/advances`,
   `/advances/{advance_id}/repayments`, `/purchases` and `/transfers` (and the sales staff's `POST /retail/savings/sales-staff`,
   which keeps its own refusal of a day before this month, and the Edit routes of issue #830, `POST /retail/expenses/{id}/replace`
   and `POST /retail/purchases/{id}/replace`, whose new entry is dated like any other), a date left out is today on the business clock in the
   tenant's time zone. `purchased_on` is no longer required. A future date is refused as before.
2. **An earlier day is the owner's.** A date before today is taken only from a holder of the new permission
   `retail.entry.backdate` at every branch the entry dates on that day: the entry's branch; for a repayment, the branch that
   receives the money (the advance's own branch is not written to on that day); every branch the lines of a purchase stock;
   the source of a transfer, and its destination when the move completes at once (with the two-step transfer of ADR-033 the
   destination is written at the receipt, dated the day of the receipt, so a dispatch is checked at the source only). Anyone
   else gets 403 `date_not_today` naming the date field, and nothing is written. The time of a banking (`banked_at`) and of a
   withdrawal (`withdrawn_at`) is part of the date: a time on an earlier day follows the same rule and, when the business date
   itself is today, is the earlier day the audit row of decision 3 records. The check is one shared component,
   `retail.stock.EntryDates`, which every service calls before it writes.
3. **With a reason, audited.** The holder sends `date_reason` (3 to 300 characters, else 422 on `date_reason`); a reason never
   stands in for the permission. The entry's transaction writes the audit row `retail.entry.backdated` with the entry type,
   the date, the day it was entered and the reason, next to the entry's own created row.
4. **Who holds it.** The tenant admin holds `retail.entry.backdate`, as every retail permission; no other seeded role does. It
   is a permission rather than the Owner flag of ADR-062 so that it is scoped by branch, shows in the permission matrix and
   `/me` like every other, and can be given or not given per person on the Users screen. The owner and the administrators do
   everything (ADR-062 context), so the owner level is the administrators' column.
5. **The forms.** The PWA shows the date box only to a holder at the form's branch (for Buy stock, at every branch of its
   lines; for Move stock, at the source and, for a move that completes at once, the chosen destination). For anyone else the box is gone and the request carries no date, so a draft kept from an earlier day cannot bring
   its date back. An earlier day shows "Why an earlier date" and the form does not save until a reason is typed; today sends
   no date.
6. **Approvals.** An expense that waits for approval (ADR-091) keeps the date and reason checked when the maker asked; the
   approver is not asked for the permission again, and the audit row is written when the expense is recorded.
7. **Not changed.** Sales are dated by the server online and keep the time they were made offline (ADR-067). The receipt date
   of a goods receipt, a supplier payment's `paid_on` and imports of the old app's history are outside this decision.
   Amended by issue #812 (ADR-067 decision 13): an expense, savings, banking, withdrawal, Buy stock, Move stock or usage or damage kept on
   the phone offline carries `offline.occurred_at` and is dated the day it was made, as an offline sale is, without this
   check, since the phone dated it and the person did not choose it; one made more than 7 days ago needs
   `retail.entry.backdate` at every branch it touches, as decision 2 does, and is otherwise refused; so does a cash book
   entry or a delivery paid in cash or by mobile money that lands on a day whose till was closed (its cash banked). A time sent with an offline banking or withdrawal is not used.
8. **Today is read once, after the locks** (added 29 December 2026, issue #1637). A purchase, a banking, a withdrawal, savings and an
   expense, their voids and the Edit of an expense or a purchase first take the locks they wait on: the day's, the savings' or the
   bank's; for a purchase the items, the purchase number and the stock. Then they read the clock once and give that reading to
   every rule. Read twice, midnight could fall between, and an entry of today was refused as one of yesterday. Read before a
   lock, the day could be over by the time it was used. So a save that waited past midnight is an entry of the new day, and one
   that named the old day as its date is judged as an earlier day.
   - The day's lock is needed before the day is known, so a save with no date locks today and tomorrow, in that order, and savings
     also the day before, for the day of their form (ADR-130). Locking the second day later, after the bank's lock, could make two saves wait for each other.
   - The lock of the entry's key comes before all of these, and the row that keeps what the key became (ADR-249) is written last,
     under that lock, so it waits for nobody.
   - An item new to a shop gets its stock row while the purchase takes its locks, in the same shop and item order as the others,
     so every wait for stock is before the reading and a purchase and a sale of the same items cannot wait for each other. Its
     average cost still starts at the cost of that purchase (ADR-079). A purchase that is refused leaves no row.
   - The Edit of a purchase locks the items and the stock rows of the old and the new purchase as one set in that order, before the
     void (issue #1698). The old set first and then the new one is out of order, and a sale of an item of each could deadlock with it.
   - The Edit of a sale takes its locks in the order of every sale: the buyer, the sale it edits, the stock, the sale number, and
     then the journal's numbering, which its void needs first (issue #1716). The number of the corrected sale is therefore taken
     before the void; with it after, an edit and any other sale of the business could each wait for the other. The buyer (a credit
     sale's, while customer accounts are on) comes before the sale because a payment on account and its reversal lock the buyer and
     then the buyer's sales (issue #1723). The edit reads the sale once to learn its buyer, and again with the locks held. A refused edit uses up no number, since the
     number is given back with the rest of the transaction. A sale's own dates stay as decision 7 says.
   - The import of a business's old records takes stock in the order of its rows, and sale or purchase numbers row by row, in one
     transaction a file or batch. It stays so: it starts only before the business sells (`TENANT_TRADING`, SDD 13.14), when nobody
     else wants those rows. That guard is asked once, when the import starts, so nobody may sell until it ends. The same goes for an
     import under the approved trading override, and for the `import-retail` command, which does not ask the guard. No order would
     help there: a file or batch holds the numbers to its end, longer than a sale waits.
   - The starting stock of Import items is dated today as read once all its stock is locked (issue #1710). A list kept on the phone
     offline keeps the day the phone made it.
   - Not covered: advances and their repayments, stock moves, usage, stock counts and Quick add's own stock still read the clock
     more than once or before a lock. The ledger's own locks are taken when the entry is posted, after its day is fixed.
   - Times that are not the entry's day are still read where they are written: the time on a stock movement or an audit row, and
     `void_lands_on` in the answer, which says what a void would do now.

## Consequences

- A seller or a till person can no longer change a closed day by dating an entry into it; a late entry is the owner's, with a
  reason anyone reading the audit log can see.
- The owner keeps the way to enter what was forgotten, one entry at a time.
- Integrations and tests that sent past dates as an administrator now also send a reason; the test support adds a fabricated
  one, and `RetailEntryDatesIT` proves the rule on every route with bodies sent as written.
- A new route that creates a dated retail entry must call `EntryDates` (pending a guard test that finds such routes).
