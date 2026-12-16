# ADR-169: A report page is only a report; the owner groups the money lists

## Status

Accepted (issue #1142, the owner's asks of 16 Dec 2026: his WhatsApp message of 11:46 EAT, his two screen recordings of 11:47 EAT,
one of his old app's Expense records and one of BMS, and the lead's widened scope of the same day: "let a report be a report,
don't make it cluttered, no page should be cluttered, make the app simple yet intuitive"). Amends ADR-168 decisions 1 and 6 (the
usual chain of the expense lists, and which lists read a stored chain back), ADR-022 (the cash book screens: each entry form now
has its own page) and ADR-167 (Paid from is on the expense form's own page, unchanged). Builds on ADR-140 (one level at a time),
ADR-155 (bare lists), ADR-159 (Back one step at a time) and ADR-049 (every route has a tour). No migration, no API change, no
permission added: each new page needs exactly what its list's page needed for the form.

## Context

The money pages put the entry form above the records: Expenses, Savings, Banking and Cash withdrawals each opened on the form and
the owner scrolled past it to reach what was recorded. His recording of BMS shows exactly that. His recording of the old app shows
its Expense records going shop, year, month, then the category with its total, then the records, and a round + at the bottom
right for a new record; ADR-168 had taken the category out of the expense chain so a day came straight after the month. The money
lists had no Group by, so a person could not reorder them, and ADR-168 noted that only Past purchases read a stored chain back.

## Decision

1. **A report or list page is only the report or the list.** It starts with the page title, then the period picker, then Group by
   and the drill-down (or the report's cards). No entry form, no explanatory paragraph, hint, card or duplicate link above the
   period; a related page (Expenses report, Expense lists, Banking report) is one link row under the list. A rarely used second
   view is behind one small button under the period (the Expenses report's "Show totals", in the address as `?view=`).
2. **Every entry form has its own page**, under its list in the trail: `/staff/retail/expenses/new` (Add expense),
   `/staff/retail/savings/new` (Add savings), `/staff/retail/banking/new` (Add banking), `/staff/retail/withdrawals/new` (Add
   withdrawal). Each is the form exactly as it was (the draft kept on the device, Paid from, the day and back-dating rules,
   offline keeping and the Fix of a refused kept entry, which now opens this page), then the same done screen with "Record
   another ..." and Done, which goes back to the list (one step back, or the list when the page was opened on its own). Edit on
   an expense record opens `/staff/retail/expenses/new?edit=<id>&branch=<shop>&day=<date>`: the record handed over opens the form
   at once, and after a reload the page finds it again among that shop's expenses of that day; saving or Cancel goes back. The
   screens are `recordExpense`, `recordSavings`, `recordBanking`, `recordWithdrawal`, each needing the permissions of its list's
   screen (`recordSavings` also opens for sales staff who save, as Savings does). They are not tiles or menu rows: each is
   reached by its list's +. Advances keeps its tabs (the list, New advance, Repay, Who owes are already one view at a time).
3. **The round + is one shared component** (`AddButton`, `retail/screen-link.tsx`, styled `.add-fab` in `retail.css`): a
   circle at least 48 by 48 (56 by default) in the primary colour, a plus icon, an `aria-label` such as "Add expense", fixed at
   the bottom right above the bottom tabs and the home indicator, drawn only for a person who may open the form. A page that
   has one keeps room under its last row (`main:has(.add-fab)`), so the + never covers a row.
4. **The owner groups the money lists.** Expense records, the Expenses report, Savings, Banking and Cash withdrawals have the
   Group by of Past purchases (`ListGroupBy`), remembered per person and per list and read back when the list opens (amends
   ADR-168 decision 6: none of these lists had stored a chain before, so no migration of stored chains is needed). Expenses offer
   shop, year, month, category, day and item; the usual order is **shop, year, month, category, day**, as the old app (amends
   ADR-168 decision 1); the item is offered but not in the usual order, and "Use the usual order" goes back to it. The other
   lists offer shop, year, month and day, usual order shop, year, month, day. The category and the item are summed in the
   browser from the records the list already holds, as the day is; every level shows the count and the total. The period picker
   stays on top, All is the first row, the shop level is left out when one shop is chosen at the top of the page, and because a
   record is in exactly one category and one item, the last level keeps its All row under a category or item choice.
5. **Arrival.** A list (not the report) still opens on its newest month; a category or item level, wherever the owner puts it,
   opens on its own only when it holds a single group, so the list never picks one category out of several.

## Consequences

**Better:**
- The Expenses report opens straight on the report on a phone, and Group by can make it shop, year, category, month; recording is
  one tap on the + away and never in the way.
- The money lists read the way the owner's old app did, and he can reorder them himself.
- One rule for every list page, enforced: `design-guard.test.ts` fails a list page that draws a form or lacks the +, and
  `layout/money-pages.layout.test.ts` checks at 412px that nothing sits above the period and the last row ends above the +.

**Worse:**
- Recording is one more tap from the list (the +), and a person who used to see the form first now sees the records first.
- Four more routes and page tours to keep.
- The published "close the day" help video still shows the old Savings and Banking pages until it is recorded again; its script
  already goes to the new pages.

**Watch for:**
- A long Custom range still loads every record of it into the browser for the drill-down (follow-up #1141).
- The + floats over the right edge of a row while scrolling; the page's bottom room keeps the last row clear.
- A new list page must use `AddButton` and keep its form on its own page; add it to `LIST_PAGES` in the design guard.
