# ADR-166: A cash book void corrects the record's own day

## Status

Accepted (part of issue #1132; the conditions of decision 1 are the lead's decisions on the review of #1133). Amends ADR-022
decisions 8, 9 and 10 (the void date of the six cash book kinds: savings, banking, withdrawals, expenses, advances and advance
repayments). Builds on ADR-167 decision 10 (issue #1138). Leaves ADR-044 and the sales voids alone. No migration and no new permission; one read-only API field,
`void_lands_on`, on the six cash book records.

## Context

ADR-022 decision 9 posted every cash book void's reversal on the day the void was made and showed it as a voids line of that
day, so a past day was never rewritten. A business voided two expenses of an earlier month because they had been paid from
savings, not from the till. The cash book then:

- kept every day between the expense and the void wrong: each opening still carried the expenses, so the till read negative;
- added the whole amount to today's Expected to bank, asking the shop to bank money that never came into the drawer today.

The voids line on the void day is right for a mistake found the same day, and it is how a sale void works (the goods and the
customer's money move on the day of the void). For most cash book records it is not: a voided expense, savings record,
withdrawal, advance or repayment is one that should never have been on its day. But a day whose cash was already banked must
not be restated (its expected amount would move under a banking that was right), and restating an old day is the owner's
call, as entering one is (ADR-120).

## Decision

1. **The reversal of a cash book void is dated the record's own day when all of these hold**, and today otherwise (the rule of
   ADR-022 decision 9):
   - the day is before today in the tenant's zone (a record of today reverses today, so a same-day void still nets to zero);
   - the day's till is not closed: no active banking record of the branch on that day (`ClosedTills.closed`, issue #812), so a
     banked day never gets a shortfall it did not have. A banking voided on a later day therefore always reverses today, since
     it closes its own day. This check applies only to a record that moved the drawer's cash: an expense paid from savings or
     the bank (`paid_from` not `cash`, ADR-167) and a repayment by mobile money or bank (`method` not `cash`) never passed
     through the till, so the day's banking says nothing about them and is skipped; the two checks below still apply;
   - the day is within `CashbookSupport.RECENT_DAYS` (7) of today, or the caller holds `retail.entry.backdate` at the branch
     (`EntryDates.BACKDATE`), so nobody who may not back-date restates an old day;
   - the day's accounting month is open in `gl_periods`.

   One anchor serves the rule, the branch-day lock and `void_lands_on`: the record's `business_date` (`paid_on` for a
   repayment). It always equals the original journal entry's `entry_date`: every create posts its entry and stores its row
   with the same date in one transaction, a record's only update is its void columns (guard trigger), and the ledger never
   re-dates an entry. `CashbookSupport.voidDate` holds the rule as a pure function; `CashbookSupport.reverseVoid` applies it
   from the one clock reading the void stamp also uses.
2. **The server says where a void would land.** Each savings, banking, withdrawal, expense, advance and repayment record in a
   list or a single answer carries `void_lands_on`, the date decision 1 gives for the caller now; it is absent when the record is
   voided or imported, or the caller may not void it at its branch. The Void form, the expense Delete question and the expense
   Edit form (which voids the old expense through `POST /retail/expenses/{id}/replace`) word the day from it, never from the
   phone's clock: "It comes off the cash book of 3 Oct 2026, the day it is dated.", or "It comes off today's cash book (8 Oct
   2026), not that of 3 Oct 2026: that day's cash is banked, it is too far back to change, or its month is closed." For a
   record that never touched the drawer the words name where the money is corrected and never the cash book or banking: "It
   comes off the shop's savings on 3 Oct 2026." (expense paid from savings), "It comes off the bank on 3 Oct 2026." (expense
   paid from the bank, repayment by bank) and "It is corrected on 3 Oct 2026." (repayment by mobile money); the expense
   Delete question then says only that it stops counting in the reports.
3. **Locks and the closing race.** Every cash book void takes the branch-day lock of the record's day
   (`CashbookRepository.lockBranchDay`, ADR-080 decision 3), as the expense void already did, so it is ordered with that day's
   savings and expense creates. The ledger reads a month's status `FOR SHARE` when it posts (`JdbcLedgerPosting.openPeriod`),
   so a month cannot close under an entry being posted: the close waits until that transaction ends. Postings share the lock
   and the application has no code that closes a month, so this adds no deadlock between postings. A back-dated reversal is
   posted inside a savepoint; when the month closed between the void's check and its posting (`period_closed` from the
   ledger), the savepoint is undone and the reversal is dated today.
4. **A void that takes money back out of savings or the bank checks every day it touches (issue #1138).** ADR-167 decision
   10 refuses a savings or banking void that would push the savings reserve or the bank below zero. With a reversal dated
   the record's own day, the void lowers that balance on every day from that day to today, so `CashFigures.voidWouldOverdraw`
   checks the end of each of those days, not only today. It reads the balance once at the reversal's date and walks the
   ledger's per-day movements (`LedgerAccounts.movementByDay`) forward to today, so the reads do not grow with how far back
   the void goes; the bank, one balance across branches, walks each branch's movements. A repayment by bank is checked the
   same way, since its void takes money out of the bank (`AdvanceService.voidRepayment`, under the bank lock). The day lock is taken before the source lock, in the order of the
   expense path, so the two never wait on each other.
5. **Audit.** Every `retail.*.voided` row carries `reversed_on`, the date the reversal was dated, beside the reason; a record
   with no entry (an amount of zero) has none.
6. **The cash book reads the reversal's own date.** `CashbookRepository.sumByVoidDate` buckets a voided record by the
   `entry_date` of its reversal (`journal_entries.reverses_entry_id`), falling back to the void day in the tenant's zone for a
   record with no journal. Voids made before this change keep their reversal on the void day and still read there. The daily
   summary therefore agrees with the ledger on every day whichever rule dated the reversal, and no stored row is rewritten.
7. **What moves when a void is back-dated.** The record's day carries the voids line and nets the record out; its closing, the
   opening of every later day and the unbanked running total from that day on change by the amount. Today's Expected to bank is
   not touched.
8. **Sales voids are out of scope.** A cash sale void, a voided cash restock and a reversed supplier payment keep posting on the
   void day (ADR-044): they move stock or a supplier's balance on that day, and their rule is the sales and purchasing modules'.

## Consequences

- An unbanked, recent earlier day can change after the day: a report printed before a void and one printed after it differ for
  that day. This was already true for a back-dated record (ADR-022 decision 9), and it is what the owner asked for.
- A banked day, an old day voided by someone who may not back-date, and a closed month keep the old behaviour: the void is a
  line of today and raises today's expected amount. The form says so before the void is confirmed.
- `void_lands_on` reads the closed-till check once per branch and day and the period status once per month in each list
  request (kept for the request's transaction), only for records of an earlier day and a caller who may void.
- Voids made before this change are not re-dated by this record; the existing case that prompted it is handled separately by a
  decision.
