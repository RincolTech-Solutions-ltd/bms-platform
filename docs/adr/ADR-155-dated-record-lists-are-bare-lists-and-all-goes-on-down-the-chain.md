# ADR-155: Dated record lists are bare lists, All goes on down the chain, and the filters wait behind one button

## Status

Accepted (issue #1060, the owner's silent screen recording of 8 Dec 2026, compared frame by frame with his AppSheet recording
of 5 Dec 2026). Amends ADR-140 (decisions 2 and 5) and ADR-139 (decision 5). Frontend only: no migration, no API change, no
permission added. The service worker, the boot path and the saved copy (ADR-116, ADR-133) are unchanged.
Amended by issue #1062 (below): every level row is the catalogue's ListRow.
Amended by ADR-159 (issue #1075): All and every other level are a history step in the address (`drill`), not a raw history entry.

## Context

ADR-140 (issue #1019) drew one level at a time, with an All row first on every level. The owner (Hatibu) recorded the shipped
app on 8 Dec 2026 and three things were still not his AppSheet:

1. **The chain stopped after the salesperson.** He went shop, year, month, salesperson and then landed on one long flat list of
   that person's sales for the whole month, days mixed, no item names. The cause was not the default Group by (it has always
   been shop, year, month, salesperson, day, category, item, `DEFAULT_CHAIN`) but what All meant. In AppSheet, All at a level
   means "every one of them" and the next screen still follows: All days, then the categories of every day, then the items.
   In our app All skipped the rest of the chain and opened straight onto the sales (`SalesUnder` in `LevelList`, ADR-140
   decision 2: "All ... shows the sales directly"). On the day screen All is the first row, under the Today and Yesterday
   buttons, and carried the very figure of the salesperson just chosen, so the natural tap ended the chain on whole sale
   cards. The day's own richer All (issue #1018, every line sold that day) existed only where a day was the level directly
   above the last one, never on the default chain.
2. **Each row was a card of three lines** ("45 sales, profit of sales made UGX 1,202,247, Cash 45, UGX 4,429,000") where
   AppSheet shows the name and one amount.
3. **A long filter form came first** (the period, buyer, Paid by, item, Group by, Group by amount, Cash and Profit), so on a
   phone he scrolled before he saw any number; with All branches at the top a row of shop chips stood above the shop level of
   the list too, the shops shown twice.

## Decision

1. **All goes on down the chain.** All at a level that is not the last one opens onto the next level with the same choice (no
   narrowing at this level), as AppSheet's All does; only at the last level does All open onto rows. The breadcrumb names it
   ("All days", "All categories"), and Back, the crumbs and the remembered place treat it like any other choice (its path key
   is still `ALL_KEY` under the level). This replaces ADR-140 decision 2's "All shows the rows directly" and ADR-139 decision
   5's day All that stayed open beside a chosen category (`coexistAll`): with All going on down, a day's All leads to the
   categories of that day and their All to every item, which is what issue #1018 asked for, on the default chain.
2. **The chain ends on the items and their sale lines.** On All sales and Credit sales, a chain that ends on Item (the
   default) ends on the items with their amounts, and tapping an item (or All at the item level) shows the sale lines, never whole sales: the item
   name, quantity and price, the day and time, how it was paid and the sale number, which opens the sale with its payment
   buttons. Under a category or an item the lines are only that share: the product ids it covers come from the summary's own
   finest level (`level=variant`, one product id per group, an item with sizes and colours being all of its variants), and
   only those lines are listed, so they add up to the very amount on the row above. Over a range of up to a month the lines
   are read whole before they show (ADR-139), with the row's own total above them (the sales and the profit in the profit
   view); over a wider range (All at every level reaches every sale ever recorded) the newest sales' lines come a page at a
   time with Show more, under a line that says so, so a phone never reads the whole history before it shows anything. A
   chain whose last level is not Item (a Group by order a person chose) and All sales with Group by amount (issue #983)
   still end on the sale cards, whole sales, with the note that says so; on Credit sales Record payment is on the sale a
   line opens, and on those cards.
3. **Rule 28 now applies only where rows are whole.** Since All no longer opens onto rows above the last level, it is offered
   on every level, below a category or an item too: every figure under it stays that share. At the last level, below a
   category or an item, All is offered only where that level lists the share itself (the sale lines); where it would list
   whole sales, whole restocks or whole records, none is offered, as before. Purchases no longer limits All to the levels
   where restocks can be listed (`offersRestocks`), since only the last level lists restocks.
4. **Each row is bare.** The name on the left, the count in small grey text under it, one amount on the right (the money
   taken, or the profit while the Profit switch is on), a thin line between rows instead of a card each: `.rt-drill-list` in
   `retail.css`. Sales rows say only the count ("3 sales", "in 3 sales" when summed over lines), plus the few words a level
   cannot do without: a Paid by group's share of the level and the credit payments it took in, and what Credit still owes.
   The payment method breakdown, the voided count and the second amount are gone from the rows (the opened sale and Sales
   analysis still have them). Savings, Expenses and Purchases draw the same bare row through the same class and keep their
   own short count line. The chosen group's own summary card above the next level (ADR-140 decision 5) is dropped: the
   breadcrumb names the path and the All row carries the chosen group's figure (under an All chosen on the first screen,
   the first screen's own groups summed once every page is in hand, on every list). In the profit view a profit the server
   did not send is withheld, never replaced by the cash. Today and Yesterday sit under a day level's rows, so All is the
   first row there too. A level's search box shows only once it has
   more than eight rows, so the first row is the first thing seen.
5. **The filters wait behind one Filters button**, closed by default, with a short line under it saying which filter is on
   ("1 Dec 2026 to 8 Dec 2026, Paid by Cash"; nothing when none is). The Cash and Profit switch stays outside, above the list,
   on every level. With All branches at the top the shop is the chain's own first level (All, then each shop); the row of shop
   chips (issue #975) shows only for a person who took Shop out of the Group by order, so the shops are never shown twice.

## Consequences

**Better:** the owner's flow is AppSheet's: shop, year, month, salesperson, day, category, item, All first on every level and
going on with every one of them, the last screen the items with their amounts and then each line sold. The first row of the
list is visible without scrolling at 360px (`layout/sales-bare-list.layout.test.ts`). Every total still equals what it opens
onto: All reads the chosen group's own server-summed figure, and the lines under an item add up to the item's amount.

**Worse:** All sales and Credit sales no longer show Record payment in the list itself on the default chain; a credit sale is
paid from the sale its line opens (the same `PaySaleAction`), from Credit sales' Still owing, or with Group by amount on.
Lines over more than a month are a growing list with Show more, not one read whole. Offline, the lines under a category or
an item need the product ids saved too; if that level was never opened online, the screen says Not saved there. The lines under a category or an
item cost one more summary request (the product ids), cached and saved on the phone like every other level. All at the item
level over a whole month reads every sale of that month before the lines show; wider, a page at a time.

**Watch for:** a future level that is summed over lines must also be narrowed the same way at the end of the chain, or its lines
will add up to more than its row. Group by amount still lists whole sales; folding it into the lines view is left for later.

## Amendment of 2026-12-09 (issue #1062): every level row is the catalogue's ListRow

The owner (Hatibu) on 8 and 9 Dec 2026: the items sold on a day were still not clear, while the items of the product
catalogue "display properly in lists"; asked whether the items of a day should show the same way, he said yes. Decision 4's
bare row put the title, the grey count and the amount in one grid inside `.rt-group-head`, so on a 360px phone a long item
name and its numbers crowded each other.

1. **Every level row of a dated list is `ListRow`** (`frontend/src/app/ui/ListRow.tsx`, the row `ItemRow` in
   `phone-find.tsx` draws an item of the catalogue with): on the sales chain (shop, year, month, salesperson, day, Paid by,
   category, item) and on the shared list chain (`list-chain.tsx`: Savings, Expenses, Purchases, and the stock and usage
   lists that share it). The title is the name in full on its own line, wrapping when long, never cut; ONE muted line under
   it (the count, with the few words decision 4 keeps); the one amount at the right in tabular figures (the cash, or the
   profit with the Profit switch on); a chevron, since every row opens the level below or the rows; at least 56px (the
   row's own 64px). The level's list is a `row-list` (with `rt-drill-list` kept as its hook), a hairline between rows.
   `.rt-drill-list`'s own grid in `retail.css` is gone.
2. **A list kind gives its figures as data.** `TreeKind.figures` and `allFigures` return `{ meta, amount }`
   (`RowFigures`), which the chain hands to `ListRow`, instead of drawing their own spans; the words and figures are the
   same as before.
3. **ListRow reads as words.** A space now sits between the title, the muted line and the amount, so the row's name as a
   screen reader says it is "Gayaza 3 sales UGX 9,000", not run together; a flex row draws no gap for it.

Everything else of this ADR stands: the full chain, All first and going on down, the filters closed, the Cash and Profit
switch, the breadcrumb, the saved copy offline, and every total equal to the sum of the rows. The item level shows the
product name and its count; the item code is not on the row, since the sales summary does not carry it (adding it would be
an API change, left for a later issue). Tests: `layout/sales-bare-list.layout.test.ts` (360x640 and 412x732: a 60
character item name at the items of a day shows whole, beside its amount without overlap, All first without scrolling).
