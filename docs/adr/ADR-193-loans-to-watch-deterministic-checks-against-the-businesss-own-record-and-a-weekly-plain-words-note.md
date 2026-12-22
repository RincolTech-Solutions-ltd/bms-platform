# ADR-193: Loans to watch: deterministic checks against the business's own record, ranked by money at risk, and a weekly note in plain words through the AI gate

## Status

Accepted, decision 4 (the weekly note) ended by ADR-212 (issue #1375). (Issue #1154; FR-INS-10, FR-INS-11; migration V180). The lending counterpart of the shop leakage watch (#1152),
built at the same time. Uses the ADR-037 gate as amended for a second writer of text by ADR-186; reads the loan tables as
ADR-030 decision 1 allows.

Amended by ADR-215 (issue #1377): no officer fact is told of the platform's own staff.

## Context

Hillary (16 December 2026): the owner of a lending business should hear about a loan going bad before it is in arrears, and
about patterns nobody looks for: a borrower who starts paying later, a month of loans from one branch that is going worse than
the rest, one officer's collections well below the others', cash receipts reversed on the same person's days, a loan rescheduled
again and again. The insights page (ADR-030) shows the book; nobody reads it every day looking for the odd one out. The issue
asked for rule-based scoring first, a plain reason and the next place to look, an optional grounded AI summary, owner and report
readers only, and fabricated tests.

What the app records decides what can be checked. It has every instalment with its due date, what was paid and when
(`lending_schedule_items.paid_on`), every receipt with who recorded it, its date and the date it was entered
(`lending_loan_transactions`), reversals, write-offs, the chain of reschedules and renewals (`restructured_from_loan_id`, V152),
each product version's limit and whether it asks for a guarantor, and the guarantors. It does not record when lending cash is
taken to the bank, so "collections not banked" and "banking that differs from collections" cannot be checked yet.

## Decision

1. **A new module, `lending.watch`.** It reads the loan tables with plain read-only SQL under row-level security, as
   `lending.insights` does, names the bound tenant in every query besides, and never writes them. It depends on `kernel`,
   `core.ai`, `core.jobs` and `core.tenancy` only. The route `GET /api/v1/lending/watch` needs `lending.reports.portfolio`
   (the owner and the administrators through `tenant_admin`, the branch manager, the accountant and the auditor, V2), with the
   caller's branches of that permission; `branch_id` narrows it.

2. **Deterministic checks, each compared with the business's own record.** Thresholds are constants in `WatchQueries`:
   - **Borrowers starting to slip.** The first missed or part paid instalment, due in the last 14 days, after at least two paid
     on time; the last three paid instalments each later than the one before, the latest 3 or more days late; a loan whose last
     instalment is due in the next 30 days with half or more of what was lent still owed (high within 14 days).
   - **Missed-payment trends.** Loans given out in the last 12 months, grouped by product, branch and month: a group of 3 or more
     with 2 or more behind, a fifth or more behind, and at least twice the share behind of the whole year's loans (high at three
     times, or half behind). A write-off counts as behind. The business's share is the comparison, so a business that is all bad
     is not told every month is.
   - **Officers, facts only.** For each officer, over the last four weeks: collected against what fell due, loans that fell
     behind, write-offs (with the amount), reschedules, and loans given out in the last six months already 30 days late. An
     officer is listed when 15 points or more below the business, or with two such early loans; the sentence states the figures
     and the business's own and never a judgement.
   - **Cash discipline.** Cash receipts later reversed, by the person who recorded them: two or more, a tenth or more of their cash
     receipts, and twice the business's share (or all the business's cash is theirs). Cash receipts entered 3 or more days after
     the date they carry, three or more by one person. Not built: collections not banked and banking that differs, which need a
     lending banking record (issue #1264).
   - **Risky patterns.** An active loan rescheduled or renewed twice or more (the chain of `restructured_from_loan_id`); a member
     with two or more active loans; a loan given out in the last 90 days above its product version's limit, or without an active
     guarantor when its product asks for one.

3. **One shape for every finding, ranked by money at risk.** Kind, family, severity (high, medium, low), a plain sentence with
   UGX amounts and counts, the money at risk (the loan's balance, the group's arrears, the officer's uncollected and early
   loans, the receipts' amount), a count, and a link (the loan, the member, or the Insights page). Sorted by money at risk, then
   severity; one finding per loan or member (its highest ranked); ten returned, the rest counted. The sentence is a template whose
   officers, loans, members, products and branches are tokens: rendered with names for the owner's card, with codes for a model.

4. **A weekly note in plain words, optional and cheap.** The job `lending.loan-watch-weekly-note` (every 30 minutes, nothing on a
   Monday before 07:00 Kampala time) makes, once a week per business with the AI assistant on, a note over every branch: the top
   three findings rendered with codes (`Officer A`, `Loan L1`, `Member M1`, `Product A`, `Branch 1`, in the order they first
   appear), sent through `AiGateway.complete` with purpose `loan_watch` and at most two calls a day counted with the reservation,
   so the switch, the operator's list, the input screen, the caps, the breaker and `ai_calls` all apply. The fixed instructions
   are the system message, first, and the numbered sentences last, so a provider's cache serves the prefix (D111). Unlike the
   advisor brief (ADR-037 as amended in #223), the model writes the text here, as for consistent names (ADR-186): it rewrites
   sentences our code already wrote, and our code keeps its answer only when every line names a finding it was given (once), is
   one line of at most 400 characters (240 until ADR-211), holds only numbers that are in that finding's sentence (grouping commas aside) and only
   codes that are in it, and none of a list of blaming words; one failing line drops the whole answer. The note is stored in
   `lending_watch_notes` (V180) with its codes and the tokens they stand for, never a name, and shown with today's names only to a
   caller whose `lending.reports.portfolio` scope is every branch and who asked for every branch. A refusal that sent nothing is
   not stored, so a later tick tries again; a paid failure, a cap, a refused answer or a week with nothing found stores a row with
   no lines, so the week is never paid for twice. With the assistant off nothing is read or sent and the card shows the
   deterministic sentences.

5. **Where it shows.** The card "Loans to watch" (`loan-watch-card.tsx`) belongs on the lending performance page; until that page
   exists it is on Home beside the lending card, for a session with the lending module and `lending.reports.portfolio`. Its empty
   state is "No loans to worry about this week.". The note is in-app. WhatsApp through the evening-report relay (ADR-170) is not
   built: the owner's WhatsApp numbers are a setting of `retail.evening`, which a lending module may not depend on (ADR-020), so
   it needs a core owner-number setting first (issue #1265).

## Consequences

**Better:** the owner sees the few loans and patterns that stand out against their own book every time they open Home, each with
its amounts and a link, without reading the insights page; officers are described by facts the officer can check; the model
cannot invent a figure or a name, and no personal data reaches it or the stored note.

**Worse:** the checks are rules with fixed thresholds, so a business with an odd pattern below them hears nothing, and a small
business with one officer or one cashier is never compared with anyone; the officer and cash checks read four weeks and say
nothing about a slow drift over months; the page computes the checks on every load (indexed reads, a few hundred milliseconds
on a large book, not cached); a weekly note made on Monday can be out of date by Friday while the list below it is live.

**Watch for:** a new lending table that changes what "paid" or "behind" means (a new instalment status, a new transaction type)
must be added to the checks; a new role holding `lending.reports.portfolio` with a partial branch scope must still never get
the all-branches note; the cash checks name the person who recorded the receipt, so their wording must stay neutral; the
banking checks wait for a lending banking record (#1264).
