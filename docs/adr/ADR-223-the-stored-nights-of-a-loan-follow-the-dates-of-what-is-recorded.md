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

6. **The statement runs without nested loops** (amended 29 December 2026, issue #1664). Its parts have no statistics, and a lender who
   has just come has none in the tables either, while those of the other lenders look complete. The planner then expects one row where
   there are thousands and reads all payments again for each loan and night. Measured in CI on made-up books beside a lender whose
   statistics were fresh, one batch of 15,000 nights: 5.1 seconds for 250 loans and 6.1 for 1,400, against 0.34 and 0.38 without nested
   loops. The work grows with the nights times the payments of the batch, and a statement is stopped after 60 seconds. `Positions.readOnce` turns nested loops off, and JIT
   compiling with them, for this statement alone and puts both back. The figures do not depend on it.
7. **The nights to take away are asked for by lists of nights and loans** (added 29 December 2026, issue #1684). Without nested loops
   the join alone read every stored night of the lender since the first marked day, also for one loan. With the lists beside the join
   the primary key finds the nights. The first and last night stay in the condition: where the statistics are older than the lender
   the planner used the lists only to throw rows away, and the two bounds then limit what is read. Measured in CI on a made-up lender of 4,230 loans and
   about 1.5 million nights, the whole statement, before and after:

   | Case | Statistics fresh | Statistics older than the lender |
   |---|---|---|
   | 1 loan, a year back | 1,069 ms, 70 ms | 1,152 ms, 732 ms |
   | 1 loan, 4 nights | 69 ms, 59 ms | 77 ms, 75 ms |
   | 41 loans, a year back | 1,380 ms, 417 ms | 1,468 ms, 1,131 ms |
   | 200 loans, 4 nights | 93 ms, 85 ms | 93 ms, 96 ms |
   | 2,000 loans, 7 nights | 342 ms, 341 ms | 319 ms, 326 ms |

   For a new lender of 250 loans beside one whose statistics were fresh, 55 loans from their first day took 356 ms before and 369 ms
   after, and one loan 20 ms and 18 ms.

   `Positions.readOnce` also has each run planned for its own loans and nights (`plan_cache_mode`). After some runs on one connection
   PostgreSQL may keep a plan that does not know the lists. Measured in the review with statistics older than the lender, a batch of one
   loan a year back and 1,900 recent ones took 21.1 seconds with such a plan and 5.6 with one of its own.

   No test notices if the key is no longer used: that would cost speed, not correctness.

## Alternatives considered

- **`ANALYZE` after the rows come in** (issue #1664). It helps, but the application's role may not run it, the database does it by itself only
  when a tenth of a table has changed, which a small new lender beside large ones does not reach, and the parts of the statement would
  still have no statistics.
- **Looking up the address of each night to take away** (issue #1684). As fast as the lists for one loan where statistics are fresh, but where
  they were older than the lender the planner took an index that does not hold the loan: 116 seconds for 41 loans a year back.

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

- Even for one loan the statement reads the payments and schedules of the whole lender, as the nightly job does. Where the
  statistics of the table of nights are older than the lender, it can also read every night of the lender between the first marked day
  and the last night stored.

## Watch for

- `lending_snapshot_marks` that grows, or marks older than an hour: the job is not running or a business fails (runbook
  reports-operations).
- Another table that comes to move what a loan owes needs a trigger of its own.
