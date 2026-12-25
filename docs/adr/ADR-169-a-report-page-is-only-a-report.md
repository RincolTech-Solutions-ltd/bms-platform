# ADR-169: A report page is only a report; the owner groups the money lists

## Status

Accepted (issue #1142, the owner's asks of 16 Dec 2026: his WhatsApp message of 11:46 EAT, his two screen recordings of 11:47 EAT,
one of his old app's Expense records and one of BMS, and the lead's widened scope of the same day: "let a report be a report,
don't make it cluttered, no page should be cluttered, make the app simple yet intuitive"). Amends ADR-168 decisions 1 and 6 (the
usual chain of the expense lists, and which lists read a stored chain back), ADR-022 (the cash book screens: each entry form now
has its own page) and ADR-167 (Paid from is on the expense form's own page, unchanged). Builds on ADR-140 (one level at a time),
ADR-155 (bare lists), ADR-159 (Back one step at a time) and ADR-049 (every route has a tour). Amended on the review of PR #1143
(Advances split too, Fix of an entry kept before the move, the remembered place with one shop chosen), and by issue #1159
(decision 6, the compact report header, 16 Dec 2026: the first screen of every level was all controls on the owner's phone).
Decision 3 is
amended by ADR-229 (issue #1506, 25 Dec 2026): the round + is now a button with its words, in the bar at the bottom. No migration, no API
change, no permission added: each new page needs exactly what its list's page, or its tab, needed for the form.

## Context

The money pages put the entry form above the records: Expenses, Savings, Banking and Cash withdrawals each opened on the form and
the owner scrolled past it to reach what was recorded; Advances put New advance and Repay as tabs beside its list. His recording of BMS shows exactly that. His recording of the old app shows
its Expense records going shop, year, month, then the category with its total, then the records, and a round + at the bottom
right for a new record; ADR-168 had taken the category out of the expense chain so a day came straight after the month. The money
lists had no Group by, so a person could not reorder them, and ADR-168 noted that only Past purchases read a stored chain back.

## Decision

1. **A report or list page is only the report or the list.** It starts with the page title, then the period picker, then Group by
   and the drill-down (or the report's cards). No entry form, no explanatory paragraph, hint, card or duplicate link above the
   period; a related page (Expenses report, Expense lists, Banking report) is one link row under the list. A rarely used second
   view is behind one small control under the period: the Expenses report's "Totals" button, whose label never changes and whose
   `aria-pressed` says when the totals are showing (in the address as `?view=`), and the Advances list's Show (All advances,
   Still owing, Who owes).
2. **Every entry form has its own page**, under its list in the trail: `/staff/retail/expenses/new` (Add expense),
   `/staff/retail/savings/new` (Add savings), `/staff/retail/banking/new` (Add banking), `/staff/retail/withdrawals/new` (Add
   withdrawal), `/staff/retail/advances/new` (New advance) and `/staff/retail/advances/repay` (Repay an advance, `?advance=<id>`
   starting on one advance; Repay on an advance's own page opens it). Each is the form exactly as it was (the draft kept on the
   device, Paid from, the day and back-dating rules, offline keeping), then a done screen whose main button is Done, back to the
   list (one step back, or the list when the page was opened on its own), with "Record another ..." as the secondary button; the
   "Saved on this phone" screen of an entry kept offline has the same Done. Fix of a refused kept entry opens the form's page:
   an entry saved on the phone before this change still names its old address (the list, or Advances with `?show=new` or
   `?show=repay`), and Fix sends those addresses to the form's page (`fixTarget`, `offline/entry-state.tsx`), so no such entry is
   left on a page with no form. Edit on
   an expense record opens `/staff/retail/expenses/new?edit=<id>&branch=<shop>&day=<date>`: the record handed over opens the form
   at once, and after a reload the page finds it again among that shop's expenses of that day; saving or Cancel goes back; its
   trail and title say "Change an expense". The screens are `recordExpense`, `recordSavings`, `recordBanking`,
   `recordWithdrawal`, each needing the permissions of its list's screen (`recordSavings` also opens for sales staff who save, as
   Savings does), and `recordAdvance` (`retail.advance.create`) and `repayAdvance` (`retail.advance.repay`), exactly the checks of
   the old New advance and Repay tabs. They are not tiles or menu rows: each is reached by its list's + (Repay from an advance,
   or one "Repay an advance" link row under the list for a person who may take repayments but cannot start from an advance: no
   cash book access, as in ADR-154's offline repayment, or no + because they pay out no advances), and feature search finds
   each by name ("add expense", "new advance"). Repay opened on one advance (`?advance=`) drops a repayment draft kept in the tab
   for another advance, so the form starts on the advance asked for with no amount and a new key; a draft for the same advance
   is kept. Old Advances links are redirected: `?tab=new` and `?show=new` to New advance, `?tab=repay` and `?show=repay` to
   Repay, `?tab=outstanding` to the Who owes view. The Advances list has its Cash summary link under the list, as the other
   money lists do.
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
   stays on top, All is the first row, the shop level is left out when one shop is chosen at the top of the page (and Group by
   then does not list it, though the stored order keeps it), and because a record is in exactly one category and one item, the
   last level keeps its All row under a category or item choice. A report's remembered place, and a place in the address, are
   checked against the levels drawn, not the whole stored order, so the report reopens where it was left with one shop chosen.
5. **Arrival.** A list (not the report) still opens on its newest month; a category or item level, wherever the owner puts it,
   opens on its own only when it holds a single group, so the list never picks one category out of several.

6. **One compact header on every drill-down list (issue #1159).** On the pilot shop's owner's own Expenses report at 412px the figures
   started below the fold at every level: a 2 by 2 grid of periods, the days line, a Totals button, an inline Group by card, a
   Back button, a breadcrumb over two lines, Start again and a search box. Now the same shared pieces draw, on the Expenses
   report, Expenses, Savings, Banking, Cash withdrawals, Advances, All sales and Past purchases (and Past usage and the grouped
   stock list, which use them too):
   - **The period is one row** (since ADR-230 the days button beside the title, the icon buttons after it), at the top as before: the `PeriodPicker`'s Segmented reads Today, Week, Month, Custom (a screen
     reader hears "This week" and "This month"), in one row of four 48px targets 8px apart at every phone width; only a picker
     squeezed into a narrow column falls back to two by two. The days in words are the line under it.
   - **The report's controls are small icon buttons at the right end of that days line** (`ReportTool`, `.report-tool`, 48 by
     48, each with an `aria-label`): Totals (the Expenses report's second view, `aria-pressed` while on), Group by and, on a level
     of more than twelve rows, Search. Group by opens the kit's `Sheet` with the levels (move up, down, remove, add back, the
     usual order), never an inline card; on Past purchases the same sheet also holds Flat list or Grouped and which purchases
     to show, so its icon and sheet are named Show and group, and a choice that is not how the page opens (Not voided, Voided,
     Flat list, in the sheet's own words) stays in sight under the dates as "Showing: ..." (All sales' Filters line does the
     same); the explanation of corrections moved under the list. A new order chosen in the sheet starts the list at the top of
     that order in the step the sheet covered too, so Done or Back, which take the sheet's own step off, never open the old path
     again (`writeParams`, review of #1162); the change is written only into that very step (the key the sheet's step copies),
     and is dropped once a new step is pushed or Back lands anywhere else. An earlier step that names a path of the old order
     is cut back to the top in place when Back reaches it (`ListChain`), never a crumb over rows of another level. Search opens
     the level's search box above the rows and takes the focus; a level of twelve rows or fewer has no search, unless its box
     still holds words. The page (`Gate`) holds the place (`ReportToolsPlace`), the
     picker fills it, and a control drawn deeper in the drill-down is portalled there; a page with no visible picker (All sales,
     whose period waits in Filters, and the stock list) draws the icons in a small row of their own.
   - **Navigation is one line:** the back arrow (8px, `--tap-gap`, from All; the same step as the header arrow and the phone's Back, ADR-159, unchanged; All
     sales keeps only the header arrow, as before) and the breadcrumb, which scrolls sideways and keeps its newest crumb in view.
     Its first crumb is **All** on every list and goes back to the top, so the separate Back button and Start again are gone.
   - **Measured:** on a 412 by 900 phone the first row of figures starts within the top 45% of the screen at every level, from
     the top to the records, on all eight lists (`layout/compact-header.layout.test.ts`, the staff top bar's 72px included).

## Consequences

**Better:**
- The Expenses report opens straight on the report on a phone, and Group by can make it shop, year, category, month; recording is
  one tap on the + away and never in the way.
- The money lists read the way the owner's old app did, and he can reorder them himself.
- One rule for every list page, enforced: `design-guard.test.ts` fails a list page that draws a form or lacks the +, and
  `layout/money-pages.layout.test.ts` checks at 412px that nothing sits above the period and the last row ends above the + on
  pages long enough to scroll; `money-pages.dom.test.tsx` draws each list and report page with records and finds no form.

- (#1159) The figures are the first thing seen at every level of every drill-down list; the controls take two short lines.

**Worse:**
- Recording is one more tap from the list (the +), and a person who used to see the form first now sees the records first.
- Six more routes and page tours to keep.
- The published "close the day" help video still shows the old Savings and Banking pages until it is recorded again; its script
  already goes to the new pages.

- (#1159) Group by and Search are one more tap away (an icon, then the sheet or the box), and an icon needs its label learnt; the
  page tours name each icon.

**Watch for:**
- A long Custom range still loads every record of it into the browser for the drill-down (follow-up #1141).
- The + floats over the right edge of a row while scrolling; the page's bottom room keeps the last row clear.
- A new list page must use `AddButton` and keep its form on its own page; add it to `LIST_PAGES` in the design guard.
- (#1159) A new drill-down list gets the compact header by using `PeriodPicker`, `ListGroupBy`, `DrillTrail` and `LevelSearch` inside
  `Gate`; add it to `layout/compact-header.layout.test.ts`.
