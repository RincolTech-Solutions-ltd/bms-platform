# ADR-194: Business evaluation's profit drill by year, month, week and day, gross and net, with a plain statement

## Status

Accepted (parent issue #1248, slice issue #1255, FR-RET-133; the owner's asks of 18 Dec 2026). Builds on ADR-193 (the cards of
slice 1, #1254) and uses the drill pattern of ADR-159 and the cash summary and expenses reports (#1162, #1165). No migration and no
permission added: one new read route under `retail.profit.read`.

## Context

The cards of ADR-193 show one figure for the profit made so far: the gross profit of the chosen period. The owner asked to read
that profit the way he reads cash and expenses: All, then a year, a month, a week and a day, with a bar chart like Home's at each
level, the best and the worst named, and no 366 day limit. He also asked what the profit really is once expenses are paid, and why
the profit is higher than the cash, since many sales are on credit. The existing reports answer each of these in a different place
(daily profit, expenses report, credit control), each with its own range rules, and none groups beyond 366 days.

## Decision

1. **One grouped read.** `GET /retail/reports/business-evaluation/profit` takes `group` (`year` by default, `month`, `week` or
   `day`), `from` and `to` (both optional; no `from` is every year, no `to` is the business's today; `from` after `to` is 422; no
   day limit) and `branch_id`. It answers the periods with a figure, oldest first, each with its first and last day cut to the
   range, and the statement of the whole range. A week is the ISO week, Monday first. Every date is the business's own date (a
   sale's `sale_date`, a usage's `occurred_on`, a write-off's `written_off_on`, an expense's `business_date`), so a period is one of
   the business's own timezone with no conversion.
2. **The same rows as the other reports.** Sales and cost of goods are the sale lines net of returns of the sales analysis and of
   the cards (`SalesAnalysisRepository.NET_LINES`), so the drill's gross profit for a range equals the card's Made so far for the
   same days. Own use and damage are the usage reports of the daily profit report at their cost, undone ones left out. Bad debts are
   the write-offs of credit sales by the day written off, at what the buyer still owed less any delivery fee written off with it
   (the fee was never a sale here). Expenses are the cash book's expense records of the period, voided ones left out; withdrawals,
   banking and advances to the owner are not expenses. Every expense belongs to a shop, so there is no "not tied to a shop" line.
   Each statement reads the bound tenant's rows by name as well as by row-level security, and keeps to the caller's
   `retail.profit.read` branches (ADR-017).
3. **Gross and net.** Gross profit is sales less cost of goods. Net profit is gross profit less own use and damage, bad debts and
   expenses. Both, with their margins over sales, are on every period and on the statement.
4. **Credit counts when sold.** A credit sale is in Sales on the day it is sold, as on the cards, whatever the business's
   `credit_sale_recognition` (ADR-043) says for the daily profit report. The statement says so in words, and adds one line apart,
   never taken off: "Customers still owe", what buyers still owe now on the credit sales of the range (total less paid, a return to
   the account and a write-off counting as paid). A bad debt written off is the one place unpaid credit leaves profit.
5. **The screen.** Under the cards (and the leakage slot of #1152), Made so far is the drill of the other reports: the trail with
   its Back (`DrillTrail`), every level in the address as `?drill=` (`useDrillOpen`), Back one level at a time. Each level draws
   Home's chart (`RangeChart` in `range-ui.tsx`) with `bars`: one bar per period from a zero line, a loss below it; a tap on a bar,
   or Enter on the picked one, opens it as its row does; the best and the worst are said in words under it. Each row says Sales,
   Cost of goods, Gross profit and the margin, with the chosen profit as its amount. A Gross | Net switch (Segmented, `?profit=`,
   Net first) sets the bars, the amounts and the margins. A day is the end of the drill. Each card has See it by year, month and
   day, which opens the drill on that card's shop (`?shop=`), the together card on every shop.
6. **A statement anyone can read.** Under the chart, for the period open now: Sales, less Cost of goods, Gross profit, less Own
   use and damage, less Bad debts, less Expenses (the five largest categories, the rest as Other expenses), Net profit; then
   Customers still owe on its own line. Each line has its "?" (HelpTip), and What these mean, closed, repeats the same sentences
   one per line.

## Consequences

**Better:** the owner reads his profit for any year, month, week or day in the order he reads his cash, and sees in one place what
the goods earned, what the shop really kept after its costs, and how much of the profit is still owed by customers.

**Worse:** the net profit is a management figure, not the ledger's income statement: it leaves out stock-take differences and
landed costs that the daily profit report and the books hold, so the two can differ; one read per level means a short wait at each
tap; a business on `on_payment` recognition sees sales counted at the sale here and at payment on the daily profit report.

**Watch for:** All has no first day, so a business with many years of imported history reads every sale line once per visit to
the top level; the five largest expense categories are by the category's name now, so a renamed category shows its new name for
old months.
