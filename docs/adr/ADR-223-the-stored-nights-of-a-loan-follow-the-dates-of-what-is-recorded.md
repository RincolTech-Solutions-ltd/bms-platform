# ADR-223: The stored nights of a loan follow the dates of what is recorded

## Status: Accepted

## Context

Insights and the reports of a past date read `lending_loan_daily_snapshots` (ADR-030): a row for each running loan and night. A night
held what had been typed in by then. A payment entered on the 20th for the 5th left the nights from the 5th to the 19th showing the
loan as late, for ever, and a real lender enters payments days late all the time. Issue #1435 worked out the late money of one past
day from the schedule and the payments' own dates; the stored nights still said something else (issue #1443).

## Decision

1. **One statement says what a loan owed at the end of a night.** `Positions.standing` takes pairs of a loan and a night. The nightly
   job asks it for one night of every loan, the correction for many nights of some loans, and "what was late on that day" for one day.
   - A payment counts from its value date, with the split it has now. One that was reversed counts on no night. Before this decision
     it still counted on the nights until the reversal, and that is the one meaning that changes: a wrong entry should not leave a
     mark on the history.
   - What was waived, or rebated at an early settlement, was owed before that day.
   - Payments go to the oldest instalments first, so the first day not paid is where what fell due passes what was paid.
   - A loan whose bring-in was undone never ran. It is `cancelled`, keeps its day and its schedule, and has no night.
2. **The database marks what became wrong.** Triggers on loan transactions, waivers and the dates and status of a loan write "this
   loan, from this day" to `lending_snapshot_marks`, in the transaction that records the change. A reversal marks from the day of the
   payment it takes back. No loan or accounting code is touched, and no way of recording money can forget it.
3. **A job puts the marked nights right,** `lending.insights-rewrite`, every two minutes, one business at a time, about 15,000 nights of
   loans in a transaction, two minutes a business in a round. It takes away exactly the marks it read, so a payment recorded meanwhile
   keeps its own. A night that is there keeps the branch, officer and product it was stored with; only the amounts change. Run twice,
   the second time writes nothing.
4. **One writer at a time.** The nightly job and the correction take the same advisory lock of the business. The nightly job waits; the
   correction leaves it for its next round.
5. **The nights stored before this decision** are worked out again once for each business, behind
   `BMS_LENDING_SNAPSHOTS_REWRITE_ALL`, which is off. `lending_snapshot_rewrites` keeps what that changed.

## Alternatives considered

- **Working every past day out when it is read.** Simplest to keep right, but Insights asks for a year of days, every minute while the
  page is open, and the branch and officer a loan had on a night would be lost.
- **A call in every service that records something.** Seven places today, and the next one would be forgotten.
- **Rewriting inside the transaction that records the payment.** The cashier would wait for it.

## Consequences

- For a few minutes after a late entry the past nights still show the old figures.
- A figure of a past date can change after somebody read it, when something is recorded with an earlier date. The reports of the loan book on
  a past date, Insights and the help say so in one line. A report file already made keeps the figures it was made with.
- Every payment writes one small row, which the next round takes away.
- The nights before BMS held the whole book are as incomplete as before.
- When the arrears job of increment 6 takes the nightly snapshot over it must use the same statement and the same lock.

## Watch for

- `lending_snapshot_marks` that grows, or marks older than an hour: the job is not running or a business fails (runbook
  reports-operations).
- Another table that comes to move what a loan owes needs a trigger of its own.
