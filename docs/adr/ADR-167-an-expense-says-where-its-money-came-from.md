# ADR-167: An expense says where its money came from

## Status

Accepted (issue #1134, found in the review of #1133; the issue's decisions are the owner's). Amends ADR-022 decision 5 (an
expense credited cash on hand only). Builds on ADR-022 decisions 8, 9 and 13 (the posting table, the derived cash book, the
savings figures behind `retail.profit.read`), ADR-080 (the savings cap), ADR-091 (expenses waiting for approval), ADR-105 (the
till and the bank follow the payment method mapping) and ADR-067 decision 13 (entries kept on the phone). Migration V169. ADR-169 (issue #1142) moves the expense form, Paid from included and unchanged, to its own page.
Independent of pending ADR-166 (the day a void lands on, #1133): a void here reverses the same accounts on whatever day ADR-166 dates it.

## Context

A shop paid the month's rent and salaries from the savings it had set aside the month before, not from the drawer. The app
knew only drawer expenses: each one credited `cash_on_hand` and lowered the cash book, so the drawer went below zero for the
whole next month. The only way out was to delete (void) the expenses, which took real costs out of profit and left the
savings reserve too high. Some costs are also paid straight from the bank, which had the same problem.

Savings already post as a transfer (debit `savings_reserve`, credit `cash_on_hand`) and banking as debit `bank`, credit
`cash_on_hand`, so both pots exist in the ledger per shop; the cash book is derived from the records (ADR-022 decision 9), not
stored.

## Decision

1. **Paid from.** An expense carries `paid_from`: `cash` (Shop cash, the default and every expense before V169), `savings`
   (Shop savings) or `bank` (Bank). Stored on `retail_expenses` (NOT NULL, default `cash`, CHECK), fixed after insert like every
   column but the void ones.
2. **The credit follows the source.** The entry debits the category's expense account as before and credits `cash_on_hand`,
   `savings_reserve` or `bank` (`CashPostings.PaidFrom`). `bank` resolves through the bank method's mapping (ADR-105), as
   banking does. A void reverses the entry, so the money goes back where it came from; it needs no balance check.
3. **The drawer cash book counts only cash.** `CashFigures` reads expenses and expense voids with `paid_from = 'cash'`, and the
   first live day ignores non-cash expenses, so a savings or bank expense adds no line, no void line and nothing to Expected to
   bank. Profit (the expense accounts), the expenses report and the savings cap of ADR-080 (the day's profit less all its
   expenses) count every expense: the cost is real whichever pot paid it.
4. **Refused above the balance.** Savings: the shop's `savings_reserve` balance; bank: the bank balance the withdrawals read
   (every branch, ADR-105 accounts). Both are read from the ledger on the expense's day and today, and the smaller must cover
   the amount, so a backdated expense never spends money the pot did not hold then or no longer holds now. 422
   `savings_too_small` or `bank_too_small` says so in plain words, and names the balance only to a person who may choose that
   source: someone keeping the source of an edited expense, or an approver, without that permission is told it holds less
   than the expense, never how much (review of #1135). An advisory lock per source (the shop's savings, the business's bank)
   is held while checking and posting, so two expenses sent together never spend the same money; a withdrawal takes the bank
   lock too. Withdrawals keep their warning; an expense is refused because it is a cost, not a transfer the owner may knowingly overdraw.
5. **Who may choose.** Savings needs `retail.profit.read` at the shop, since the savings figures are the owner's (ADR-022
   decision 13, ADR-115) and a refusal would otherwise tell a till user what the savings hold. The bank needs
   `retail.withdrawal.record`, the owner's bank permission. 403 `paid_from_not_allowed` otherwise. The maker is judged when they
   ask; on approval (ADR-091) only the balance is checked again. An edit (`/replace`) that sends no `paid_from` keeps the
   source of the expense it replaces, and keeping it needs no permission. Moving an expense off savings or the bank needs that
   source's permission as well as the new one's, so a person who may not choose the old source cannot change it (403
   `paid_from_not_allowed`; the edit is one transaction, so the old expense stands).
6. **Keys stay the same.** `paid_from` is left out of the request's key hash when not sent, so a request kept on a phone before
   this change replays under its key. A new expense sends it only for savings or bank; an edit always names it.
7. **Reports.** Every expense answers `paid_from`. `GET /reports/cash/savings` adds `spending` (the expenses paid from savings,
   not voided), `spent_minor` and `balance_minor` (the savings reserve at the end of the period), only over shops where the
   caller reads profit; `spent_minor` and `balance_minor` are absent without it. The data export names "Expense from
   savings" or "Expense from bank".
8. **The screen.** "Paid from" is a segmented control after the amount: Shop cash (chosen), Shop savings, Bank, offering only
   the sources the person may use and nothing when shop cash is the only one. An edited expense keeps its source: one the
   person may not choose shows as a read-only "Paid from" line and is sent as it was, never turned into shop cash. Offline the
   choice stays, and a savings or bank expense is not saved: the form says "Paying from savings or the bank needs the
   network.", since the server checks the balance. The list and the saved panel say "from savings" or "from bank". The
   savings screen shows "Spent from savings" and "Savings on <the period's last day>" under its records.
9. **No change to the cash book for old records.** A drawer expense already entered for money that came from savings is fixed by
   voiding it and entering it again with Paid from: Shop savings (or Edit, which does both).
10. **Money already spent cannot be voided back.** A savings void takes the shop's savings lock and is refused (422
    `savings_spent`) when it would newly push the reserve below zero: the reserve today is zero or more and less than the
    record's amount. A banking void takes the bank lock and is refused (422 `bank_spent`) on the same rule for the bank. The
    balance is read today, the day the reversal is dated; a balance already below zero (a bank with no opening balance entered)
    never blocks a void, since the void does not cause it. Void the expense from savings, or the withdrawal or expense from the
    bank, first. A withdrawal void takes the bank lock too, since it puts money back. Savings have no overwrite of an existing
    record (an overwrite is the amount chosen when the record is made, which only adds), so there is nothing more to guard.
    Amended by ADR-166 (issue #1132, issue #1138): a reversal may now be dated the record's own day, so the check covers the
    end of every day from that date to today, not only today. A repayment of an advance by bank put money in the bank, so its
    void takes the branch-day lock, then the bank lock, and is refused (422 `bank_spent`) on the same rule.

## Consequences

**Better:**
- A cost paid from savings or the bank stays in profit, lowers the right pot and leaves the drawer as it was.
- The savings report says where savings went, so the owner can see why the savings are lower.

**Worse:**
- The savings and bank checks read the ledger twice per non-cash expense, and the per-source lock serialises such expenses for
  one shop (savings) or the whole business (bank). They are rare, so this is acceptable.
- The check reads the balance at two points, not every day in between: a backdated expense could still take a past day below
  zero between those points if money was moved out and back in (issue #1138).

**Watch for:**
- An edit of a backdated savings expense: the void of the old one is dated today, and the new one is checked on its own day,
  so an edit that keeps the full savings of an earlier day can be refused. Issue #1138 checks every day from the record's day
  to today once pending ADR-166 (#1133) dates a void on its record's own day; the void checks above move to that range then.
- Savings never go down except by an expense paid from them: moving savings to the bank or taking them out is issue #1137.
- A banking void that would take a bank at zero or more below zero is refused until the withdrawal or bank expense is voided.
- A request to pay an expense from mobile money: a fourth source is a new value of `paid_from` and its own balance rule.
