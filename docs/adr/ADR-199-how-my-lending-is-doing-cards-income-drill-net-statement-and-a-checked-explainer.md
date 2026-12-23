# ADR-199: How my lending is doing: portfolio cards, an income drill on cash collected, a net statement and a checked explainer

## Status

Accepted (2026-12-18, story #1256, slice #1257), Explain this amended by ADR-212: our code writes the sentences and the model only chooses. The lending counterpart of the shop's Business evaluation (#1248). Builds on ADR-030 (the insights read model and its live positions), ADR-037 (the AI assistant's gate, caps and
call log), ADR-038 (the report permissions) and ADR-159 (the drill in the address); it supersedes none of them. No migration,
no new permission. The requirements are FR-INS-12 (the cards), FR-INS-13 (the income drill), FR-INS-14 (the statement),
FR-INS-15 (Explain this) and FR-AIA-13 (its AI half).

Amended by ADR-215 (issue #1377): the platform's own staff are not among the officers of Explain this.

## Context

The owner of a lending business (a money lender, a microfinance or a savings group) asks two questions the app answered only
in pieces: how does my loan book stand today, and what has my lending really made. Insights shows the book and the flows for a
chosen range, and the formal reports print them, but nothing says, on one phone screen, per branch and together, what is out
on loan, what is still to collect and how much is late, nor what the lending earned year by year down to a day once the loans
written off and the costs are taken off. The shop already has this shape (Business evaluation with Made so far and its
statement, #1248), and the owner wants the same for lending, with a few plain sentences that say what changed.

A lending business's income can be read two ways. The ledger recognises interest, fees and penalties when they are paid (the
lending posting rules credit the income accounts on a repayment, chapter 6 section 6.6.3), so cash collected and income
recognised are the same thing here; the allocation rows of the repayments carry the split by component and are what the
loan pages, the receipts and Insights already read. Expenses have no lending screen: the costs a lending business carries in
the app are the interest paid on savings, the returns paid on investments and the payment provider's charges, all posted to
expense accounts, beside the write-off expense that the write-offs themselves already carry. Provisions do not exist.

## Decision

1. **One read port, the screen's own routes.** `lending.insights` gains `PerformanceQueries`, `PerformanceService` and
   `/api/v1/lending/performance/{cards,periods,statement}`, and the public port `LendingPerformance` through which
   `lending.advisor` reads the facts of a period. Every route needs `lending.reports.portfolio` (the owner and the readers of
   the loan book reports: tenant admin, branch manager, accountant, auditor) and is narrowed to the branches that permission
   covers; `branch_id` narrows further. Nothing is cached by the browser.
2. **The cards are the live positions.** Per branch and together, from `Positions.live` (the rule Insights and the PAR report
   use, so the three always agree): principal outstanding, the interest still to come on the schedules of active loans,
   their sum as what is still to collect, PAR30 as the principal of loans more than 30 days late and its basis points of the
   principal outstanding (rounded half up, as `Metrics.bp`), active loans and distinct borrowers (a member with loans in two
   branches is one borrower of the business), and the repayments and recoveries from the first of the month to today. A
   branch card shows only when there are two or more; the together card is "All branches together" for a person who sees
   every branch and "Your branch" for a person who sees some, so a branch login never reads its figures as the business's.
3. **Income is the cash collected, by the repayment's value date.** Interest, fees and penalties are the allocation rows of
   repayments grouped by the value date of the repayment they belong to (`applies_to_txn_id`), so a reversed repayment's rows
   and their negatives cancel and a re-allocated repayment carries its final split; an early settlement rebate is interest
   waived, not collected. Fees also hold the upfront fees taken at disbursement. Recoveries, write-offs, the cash collected
   and the money lent out are their transactions, a reversed one left out. Gross is interest, fees and penalties; Net is gross
   plus recoveries less write-offs and expenses. The money lent out and the cash collected are shown as context and are never
   income.
4. **Expenses are the ledger's, not the shop's.** The posted lines of every expense account except the write-off expense
   (already its own line), from entries not posted by retail, by the entry's branch and date. A business with a shop never
   sees the shop's costs here. The statement lists them by the account's own name, largest first.
5. **The drill is the shared one, in the business's dates.** All (the years from the first thing recorded), a year (its
   months), a month (its weeks from Monday, clipped to the month), a week (its days) and a day, one level at a time with the
   path in the address (`?drill=`, ADR-159), so Back goes up one level and a reload stays. Every column grouped is a business
   date, so no time zone moves money into another day. A level has at most 400 periods. Each level draws the insights
   `ColumnChart`, extended with a tap that opens a bar's period and with bars below zero for a loss, the best and the lowest
   period said in words, the periods as rows (interest, fees and the income, Gross or Net) and the statement of the period
   open, with arrears now and the money lent out as context, a HelpTip on each line and the folded What these mean.
6. **Explain this goes through the gate with figures only, and our code checks it.** `POST /api/v1/lending/performance/explain`
   (in `lending.advisor`) builds the facts of the period and of the one before it (a whole month against the whole month
   before, the first days of a month or a year against the same days before, anything else against as many days just before):
   the money lines with their change, arrears at both ends (live for today, and for a past day worked out from the schedules and the payments by the day they were made, never the nightly snapshot: issue #1435), loans in arrears now, the
   three largest expense kinds and the officers with at least five active loans as Officer A, B. An expense kind is sent by a
   fixed label of its account's `system_key` ("Operating expenses", "Savings interest", "Payment charges" and so on); every
   account the business made and named itself is added into "Other expenses", because its name is free text that may name a
   person ("Salary - Grace"); the real names stay on the screen and in the template. Money is in its display form
   (`UGX 1,250,000`), dates in words; no member, borrower, phone, ID number, loan number or staff name is ever in the request.
   The fixed instructions are the system message, the same on every call (prompt caching, D111), the facts the user message.
   The call is `AiGateway.complete`, purpose `lending_explain`, held against the business's and the platform's caps and at most
   60 calls of the purpose a day. The answer is JSON with 3 to 5 sentences of at most 280 characters; every number must be
   one of the numbers sent, every Officer letter one that was named, no link: otherwise the fixed template of the same facts
   is shown, as it is when the assistant is off or a cap is used, with a line that says so. An accepted answer is kept in
   memory per business and per exact facts (their SHA-256 with the instruction version), at most 500 answers, so the same
   period is asked once until its figures change; a restart forgets them, which costs one call more. Our code adds the links.
7. **Entry points.** "How my lending is doing" on the Lending card of Home and at the top of Reports (whether report runs are
   on or not), for whoever holds `lending.reports.portfolio`.

## Consequences

**Better:** The owner sees the loan book and what the lending really made on one screen, per branch and together, with every
figure agreeing with Insights, the PAR report and the receipts, because each is read by the same rule. A branch login never
mistakes its branch for the business. The explainer cannot invent a number or name anyone, costs nothing when it is off, and
pays once per period until the figures move.

**Worse:** Income is cash basis, which is the app's own posting rule; a business that accrues interest in its own books will see
different monthly income there. Savings fees are income of a savings group but are not in Gross yet. The explainer's memory is
per API instance and lost on a restart. The money lines sum allocation rows per request; the All level reads every repayment
of the business's life, which is fine at the pilots' size and would want the nightly snapshot's money columns at a larger one.

**Watch for:** A new expense account a vertical posts to without `source_module = 'retail'` shows here as a lending expense;
keep shop costs posted by retail. A change to the lending posting rules (accrual) must change decision 3. Officers stay
letters: never send a staff name, and keep the five-loan floor so a figure cannot describe one borrower.
