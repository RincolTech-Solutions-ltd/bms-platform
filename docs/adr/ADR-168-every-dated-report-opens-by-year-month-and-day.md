# ADR-168: Every dated report opens by year, month and day

## Status

Accepted (issue #1139, the owner's ask of 16 Dec 2026 with a screenshot of the Expenses report). Amends ADR-140 (one level at a
time for every dated record list) and ADR-155 (bare lists) only in the order of the levels a list starts with and in what the
Expenses report shows first; the drill-down itself (one level at a time, All first, breadcrumb, Today and Yesterday at a day
level, place remembered, the path in the address of ADR-159) is unchanged. One API change: the past usage and damage summary
(`GET /retail/usage/summary`) accepts the levels `year` and `day`. No migration, no permission added.

## Context

All sales opens shop, year, month, salesperson, day, then category and item. The other dated lists did not: Expenses went shop,
year, month, category, then day, so a day was only reached inside a category; Savings, Banking, Withdrawals and Advances stopped
at the month with no day at all; Purchases put the supplier between the month and the day; Past usage and damage had no year
and no day. The Expenses report was a flat summary (By category, By item, By shop, By month), not a drill-down. The owner asked
that every report open the same way as the sales: year, month, day, then that day's records.

## Decision

1. **Day straight after month.** The usual chains are: cash book lists (Savings, Banking, Withdrawals, Advances) shop, year,
   month, day; Expenses shop, year, month, day, category; Purchases shop, year, month, day, supplier, category, item (and size
   and colour last where offered); Past usage and damage shop, year, month, day, category, item. Category, item and supplier stay
   available in Group by and follow the day, as on All sales. The day level ends on that day's records with the same cards as
   before. The stock list is not dated and is unchanged.
2. **The period at the top limits the drill-down.** Every one of these lists and the Expenses report keeps its period picker
   (Today, This week, This month, Custom) at the top, above the drill-down. Only the years, months and days inside the period
   appear, and every count and total is for the period alone. The cash book lists, which sum the rows they hold in the browser,
   also filter those rows to the period, so a row handed to the list from outside it never shows. Advances gains the picker its
   sibling lists have; under "Still owing" it gives way to a line saying every advance with a balance shows, whatever its day,
   so a debt is never hidden by the period.
3. **The Expenses report opens by year, month and day.** Its first view is the drill-down of the period's expense records,
   opened at the top (the years, or the shops), with its own remembered place (`expensesReport`); the totals by category, item,
   shop or month are its second view ("Totals"), not removed. The Expense records list on the Expenses screen still opens on its
   newest records.
4. **An old usual order remembered in the browser moves to the new one.** A chain stored before this change that is exactly
   the old usual order of that list (it is what a new user started with, or what "Use the usual order" wrote) is replaced by
   the new usual order when read, and written back; a chain the person changed is kept as it is (`migrateChain`,
   `list-chain-state.ts`).
5. **The usage summary groups by year and by day.** `group_by` and `level` accept `year` (key `2026`, `from` 1 January, `to`
   31 December, twelve a page) and `day` (key `2026-10-12`, `from` and `to` that day, thirty-one a page), newest first and
   paged by `next_to` as the month already was.

## Consequences

- Every dated list reads the same way: a person who knows All sales knows Expenses, Savings, Purchases and the rest.
- A person who deliberately ordered a list differently keeps that order; one who never touched Group by sees the new one.
- One more tap to reach a category inside a month on Expenses (it now sits under the day); Group by can put it back above the
  day for anyone who wants that.
- Advances "All advances" now shows the last 30 days by default instead of every advance ever, like its sibling lists.
- To watch: a report period of many months loads every expense record of it into the browser for the Expenses report's drill-down,
  as the Expense records list already did; if periods of years become common the cash book lists would need a server summary like
  Purchases and Usage.
