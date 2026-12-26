# ADR-168: Every dated report opens by year, month and day

## Status

Accepted (issue #1139, the owner's ask of 16 Dec 2026 with a screenshot of the Expenses report). Amends ADR-140 (one level at a
time for every dated record list) and ADR-155 (bare lists) only in the order of the levels a list starts with and in what the
Expenses report shows first; the drill-down itself (one level at a time, All first, breadcrumb, Today and Yesterday at a day
level, place remembered, the path in the address of ADR-159) is unchanged. One API change: the past usage and damage summary
(`GET /retail/usage/summary`) accepts the levels `year` and `day`. No migration, no permission added.
Decisions 1 and 6 are amended by ADR-169 (issue #1142): the expense lists open shop, year, month, category, day as the owner's
old app did, and every money list has Group by with its chain read back from the browser.
Amended by ADR-236 (issue #1511): the Cash book opens on today, and one day of one shop is the day itself, with no levels over it.
Amended by issue #1164 (the owner's ask of 16 Dec 2026): the Cash summary joins this drill-down, shop, year, month, day, then the
day's lines (no Show every line), the shop left out with one shop chosen at the top or one shop in the period, opening on the newest
month's days as decision 4, with its period picker on top as decision 3 and a fixed chain (no Group by). Each level row carries
cash in, cash out, the cash expected and the closing cash on the shop's last day of the period (added across shops), summed in the
browser from the day rows of `GET /retail/reports/cash/daily` (at most 366 days a shop, one request, so no summary endpoint), an
exception to rule 42's one amount for this report only; a day says a shortfall or surplus in words from the banking report's own
flag, now sent on the daily row as `banking_flag` with the banking report's own amount as `banking_difference_minor` (profit
readers only, never worked out in the browser). A level row also carries the ledger's other changes (`other_movements_minor`)
when not zero, and its closing is the books' cash (`closing_minor` plus `other_movements_minor` on each shop's last day), so
opening + in - out + other changes = closing on every row and on the day's card (the review of pull request #1165).

## Context

All sales opens shop, year, month, salesperson, day, then category and item. The other dated lists did not: Expenses went shop,
year, month, category, then day, so a day was only reached inside a category; Savings, Banking, Withdrawals and Advances stopped
at the month with no day at all; Purchases put the supplier between the month and the day; Past usage and damage had no year
and no day. The Expenses report was a flat summary (By category, By item, By shop, By month), not a drill-down. The owner asked
that every report open the same way as the sales: year, month, day, then that day's records.

## Decision

1. **Day straight after month.** The usual chains are: cash book lists (Savings, Banking, Withdrawals, Advances) and Expenses
   shop, year, month, day, the day opening straight onto that day's records with the same cards as before (Expenses has no
   category level any more); Purchases shop, year, month, day, supplier, category, item (and size and colour last where
   offered), its supplier, category and item still movable in its Group by; Past usage and damage shop, year, month, day,
   category, item (a fixed chain). With one shop chosen at the top of the page the shop level is left out of every cash book
   list and the Expenses report, as All sales already does. The stock list is not dated and is unchanged.
2. **Past purchases and Past usage open grouped.** Both used to open as the flat list until the person chose Grouped; they now
   open grouped, on the first level of the chain with nothing opened for the person: the shops when every shop is shown, or,
   with one shop chosen at the top of the page, that shop's years (the shop level is left out and the groups are that shop's
   own, as the grouped stock list already did). Purchases' Group by still lists the shop, so leaving it out on screen never
   drops it from the person's own order. A remembered place of the same business day (ADR-140 decision 4) or a path in the
   address (ADR-159) still reopens where the person was. A flat choice stored before this change is read once as grouped; a
   choice made after it stands. The cash book lists were already always grouped.
3. **The period at the top limits the drill-down.** Every one of these lists and the Expenses report keeps its days
   (since ADR-230 the days button beside the title) at the top, above the drill-down. Only the years, months and days inside the period
   appear, and every count and total is for the period alone. The cash book lists, which sum the rows they hold in the browser,
   also filter those rows to the period, so a row handed to the list from outside it never shows. Advances gains the picker its
   sibling lists have, above its Show control. Under "All advances", the advances dated outside the period that still owe are
   said in one line (how many and how much) with a button to Still owing, so the money owed is never quietly under-reported;
   under "Still owing" the picker gives way to a line saying every advance with a balance shows, whatever its day.
4. **Arrival opens the newest month, not a day.** A cash book list (not the report) opens on its newest month's days, the
   breadcrumb naming the shop, the year and the month; below the month a level opens on its own only when it holds a single
   group (the month had one day), so nothing is hidden and no one-row screen is left to tap.
5. **The Expenses report opens by year, month and day.** Its first view is the drill-down of the period's expense records,
   opened at the top (the years, or the shops when every shop is shown), with its own remembered place (`expensesReport`); the
   totals by category, item, shop or month are its second view ("Totals"), not removed. Which view is open is in the address
   (`?view=`, ADR-159), so Back from a record and a reload keep it.
6. **An old usual order of Past purchases remembered in the browser moves to the new one.** Purchases is the only dated list
   whose chain is read back from the browser (it has Group by; the cash book lists and Past usage always draw their own fixed
   chain, so nothing stored can hold them back). A purchases chain stored before this change that is exactly the old usual order
   (what a new user started with, or what "Use the usual order" wrote) is replaced by the new usual order when read, and written
   back; a chain the person changed is kept as it is (`migrateChain`, `list-chain-state.ts`).
7. **The usage summary groups by year and by day.** `group_by` and `level` accept `year` (key `2026`, `from` 1 January, `to`
   31 December, twelve a page) and `day` (key `2026-10-12`, `from` and `to` that day, thirty-one a page), newest first and
   paged by `next_to` as the month already was.

## Consequences

- Every dated list reads the same way: a person who knows All sales knows Expenses, Savings, Purchases and the rest.
- A person who deliberately ordered Past purchases differently keeps that order; one who never touched Group by sees the new one.
- Expenses by category inside a day is no longer a level: the day lists its records, each naming its category, and the totals
  by category stay on the Expenses report's Totals view.
- Advances "All advances" now shows the last 30 days by default instead of every advance ever, like its sibling lists.
- To watch: a report period of many months loads every expense record of it into the browser for the Expenses report's drill-down,
  as the Expense records list already did; a server summary for long Custom ranges is follow-up issue #1141.
