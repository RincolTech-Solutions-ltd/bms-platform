# ADR-216: A phone's list has one row on top, filters in a sheet, and a header that slides away

## Status

Accepted (2026-12-23, issue #1395). For the screens it covers, amends ADR-159 (decision 1: the back arrow on every screen but
Home) and the phone parts of `docs/ui-rules.md` rules 19 and 20. Frontend only: no migration, no API change, no permission added.
Decisions 3 and 7 amended by ADR-235 (issue #1512, 26 Dec 2026): My stock counts All, Low and Out, and a row has a colour only when low or finished.

## Context

On a phone 393px wide, My stock with All branches chosen opened with no item on the screen. A top bar of two rows, the shop
picker a second time, How do I?, the title, three links, the search, the categories, two switches and three checkboxes came
first. Scrolled, the bar, the search and the categories stayed fixed over about four tenths of the space above the tabs (297 of
699px, read off the product owner's picture). Each of these was added for a good reason and each cost one row.

Material Design lets a top app bar leave on the way down and come back on the way up, and lets a search bar hold a filter
button. Nielsen Norman Group advises a small sticky header, filters in an overlay that leaves the results in sight, and a word
rather than an icon that has to be learned.

## Decision

1. **One row on top.** The menu, the shop's name as the only shop picker, and the account (`StaffBar`, `useListBar` in
   `areas/staff/page-menu.tsx`). Refresh, Find a screen, How do I?, Ask about this screen, Ask BMS and the way to the waiting
   sales are the first part of the account menu. The sync sign is in the bar only while the phone is offline, sending, or has
   something waiting, for a manager too.
2. **One search with a Filter button in it** (`ListFilter`). It opens the kit's `Sheet` over the lower 60% of the screen, over a
   page dimmed only a little; each choice applies at once and the closing button says how many items are left. The button carries
   the word Filter and how many filters are on; where there is no room the word goes and its name stays.
3. **One row of chips** (`ListChips`): each filter that is on, a tap from off, then Low stock and Out of stock. The number on
   Filter is the number of chips that are on, and a category's chip counts the lines shown. Flat or Grouped and Show value change how
   the list is seen, not what is in it: they are in the sheet but are no chips, are not counted, and Clear all leaves them. A filter
   chosen far down takes the person to the top of what it found. Stock left out because its shop is closed is said by a chip that brings it in.
4. **On the way down the bar and the chips slide away**, and the search, the shop's name and the column headings stay, at most
   100px. On the way up all of it is back. `ListHeader` makes the rows sticky one under the other and shifts them with
   `transform` alone, switched by one attribute on the root, so nothing is laid out again and React draws nothing while a person
   scrolls. The header gets small only once the list has passed under it, so no gap opens over the first item.
5. **The shop is always named.** The shop decides what every figure means. While the bar is away its name stands in a line over
   the headings, with Offline and the number waiting when there is something to say. A grouped list opened into a shop names it.
6. **Reduced motion: nothing slides.** The bar and the chips scroll away with the page and are at its top, and the search, the
   shop's name and the headings stay. On a page with no search (decisions 11 and 12) the bar itself stays.
7. **A line per item, as on Prices and stock** (`item-lines.tsx`, shared by both). A tap opens what the card held: the category,
   each shop's quantity, Open the item and Correct. Where the item is when none is here stays on the line itself.
   With one shop's list on screen, choosing another shop never shows the last one's lines under the new name.
8. **The flat list on a phone has no category groups.** The table's Group by category, its subtotals, Expand all and Collapse all
   stay on a laptop. On a phone Grouped, in the Filter sheet, does that job, with the server's own totals (issue #1397), and the
   Category filter shows one category's lines. Grouped keeps its own heading, which names the shops covered and the two amounts: it
   sticks under the header at `--under-the-bars` and moves with it.
9. **No back arrow on such a list**, because it is a tab of its own, except where a link opened it for one item. The phone's Back
   and swipe-back take the same one step as before, and a grouped list keeps the arrow of its own trail.
10. **My stock first.** The bar is a shared part, switched on per screen by `LIST_SCREENS`, so no other screen changes here. Items,
    Sales, Expenses, Loans and Members follow (issue #1399), each in its own pull request. A laptop keeps its layout.
11. **The pages of one loan and one member have the same row** (issue #1432, `RECORD_SCREENS`): the loan, Appraise, Decision, Change
    application and the member page start with the person's name right under it. They always have the back arrow, being no tab.
12. **So do the start pages** (issue #1442, `START_SCREENS`): Home and the shop's own start page. Their title is only for a screen reader,
    and what needs the person today starts right under the bar. A tour that points into the closed account menu lights its button.

11. **Amended 2026-12-23 (issue #1410): the reports have the bar too** (`REPORT_SCREENS`). A report has no search and no column headings
    to keep, so it does not use `ListHeader`: its head (`ReportHead`) is one row with the title, the days in one button and Filter, and
    it leaves with the page while the bar stays. On a phone this takes the place of the period picker's row and days line of ADR-169
    decision 6 on these pages; a laptop keeps both.
13. **Amended 2026-12-24 (issue #1407): entry forms get the bar too** (`FORM_SCREENS`), Buy stock and Count stock first, then every
    daily shop form (ui-rules rule 62 names them). The title stays in view, small, since several forms start with the same search. They always have the back arrow, being no tab.
    The last of them, the same day: Take goods back, goods received without an order, New loan application, Register collateral and
    Existing loans, and the help with its answers (`HELP_SCREEN`). A phone's one save bar is fixed above the tabs instead of sticky, so
    a short form has it at the bottom too; two bars on one page each stick in their own place.

14. **Amended 2026-12-24 (issue #1412): every page of the staff area has the bar on a phone.** The lists of screens in decisions 11 to 13
    are gone; only `LIST_SCREENS` is left, for the lists whose search is joined to the bar. The one exception is a page that two-step
    set-up blocks, which keeps the short header with the way out. The title is one small row under the bar on every page of the shop and
    every settings page. A laptop keeps its bar.
15. **Amended 2026-12-24 (issue #1412): a page has one name and one home.** Retail, Money and More listed the same pages, some under two
    names. The menu's and the page's names are now one, the plainest of the two, and no address changed. A page tour takes its title from the route table. On a phone, what the tabs Sell, My stock
    and Money hold is not listed on Retail or More again, and the shop's pages are not on More. A laptop has no tabs, so its menu and its Retail
    page still list everything, as the drawer does. The help page is always How do I...?, with one question box for the articles, Ask BMS
    and the figures: the person chooses where a question goes by the button, since a question about figures leaves the phone under other
    rules (ADR-176) than one about the app (ADR-096). Ask your business (ADR-220) keeps its own box on Home and Insights and is linked from the help.

## Consequences

**Better:** the list is on the first screen; `layout/stock-list.layout.test.ts` holds at least 7 whole items when it opens and 9
after a scroll at 412 by 915 and 393 by 760. A new list gets the header from one component.

**Worse:** Refresh and help are two taps on a phone, on every page since decision 14. Correct, the category and
each shop's quantity are one tap further than on the card. Prices and stock, Items and Categories are reached from the menu on a
phone, no longer from the top of My stock.

**Worse since decision 15:** someone used to finding Expenses under Retail on a phone now finds it under Money only.

**Watch for:** My stock with no filter and Prices and stock now show a phone the same lines. They should become one screen; that is
the product owner's choice and is not made here. The search's label is for a screen reader and the words in the field name it on
screen, an exception to the rule against a placeholder as a label, made for a search alone. A list drawn under `ListHeader` must
set the list's scroll margins (`.lh-end ~` in `list-header.css`) or the keyboard can land under the header.
