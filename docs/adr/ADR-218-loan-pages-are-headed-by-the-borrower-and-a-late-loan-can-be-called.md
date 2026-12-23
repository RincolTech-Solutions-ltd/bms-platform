# ADR-218: Loan pages are headed by the borrower, and a late loan can be called

## Status

Accepted (issue #1405, 23 Dec 2026). Amends ADR-030 (what a drill-down table may carry) and extends ADR-064 (who sees a
borrower's phone number).

## Context

A person deciding on a loan saw a loan number, a member number and a product code, never the borrower's name, and Approve
stood 846px down a phone. The payments of a loan were a table 1,104px wide on a 412px screen. The morning brief says "Call the
borrowers, largest amount first" and opens a table whose amount and days late were off the screen and which had no number to
call. An application marked appraised with no appraisal stored read "No appraisal is on record."

## Decision

1. **The name.** `GET /lending/loans/{loan_id}` also answers `member_name`. The loan list already gives the name to whoever holds
   `lending.loans.read` in the loan's branch, so the same person, in the same branch, now sees it on the loan too. No permission
   is added and no scope is widened. The four loan pages (the loan, Appraise, Decision, Change the application) use it as their
   heading, with the member number where there is no name.
2. **Before a decision.** The amount, the time, the purpose, what the person already owes and what is late now come before Approve
   and Decline. What they owe is read live from the loan list (running, approved and written off loans), in the branches the
   person may read, and names the branches the answer counted when that is not every
   branch (`covers`, issue #1432). The days late are worked out from the schedule as
   it is read (`days_late_now`), not the nightly run's stored figure. Approve is held until that is known; a failed read, or no
   connection, says so and holds it too, and Decline stays open. The appraisal's warnings are written out where the approved terms
   are typed, brought on the screen when Approve is chosen. The rules of a decision do not change: maker-checker (FR-APR-03), the
   limits (FR-ORG-06) and the checks (FR-ORG-07).
3. **The number.** The `arrears` drill-down table carries the borrower's phone number as a last column of kind `phone`, whole,
   only for rows in a branch where the caller holds `lending.members.contact`, and empty elsewhere: the rule of the collection
   lists (ADR-064). Without the permission the column is not there, so nothing is masked and nothing hints at a number. It is added
   to the answer for the screen only; the CSV export and every other table are made without it. On the loan page the number is the
   member record's own, so the button shows to whoever may already read it there (`lending.members.read`).
4. **Tables on a phone.** Under 720px on a screen a wide table gives way to one line per row (`PhoneRows`): the day or the
   movement, the amount, the state; a payment opens to its principal, interest, fees and its waiver. The full table stays for
   wider screens and for paper, printed from a phone too. No figure changes.
5. **An appraisal that is missing** is said to be missing, with what to do. The appraise step always stores one with the move
   to appraised, in one transaction; only the fabricated seed did not, and it now does.

6. **One main action (issue #1432).** On a phone a loan shows one button for what is done most, Record repayment on a running loan,
   and one More button for the rest, in a sheet; a laptop shows them all in a row. Who may do what does not change. The balances
   use the words of the top of the page: Late, Days late, Still to pay, Last payment due.

## Consequences

**Better:** nobody decides on a loan without seeing whose it is and what they owe; a late borrower can be called in one tap.

**Worse:** the rows and the table are both in the page, so a phone holds a little more markup than it shows. What the person owes
covers only the branches the decider may read.

**Watch for:** a new use of the arrears table must not take the `phone` column out of the app: exports, reports and the assistant
read `InsightsTables.table`, which never has it. Demo businesses seeded before this change keep their applications without an
appraisal until they are seeded again.
