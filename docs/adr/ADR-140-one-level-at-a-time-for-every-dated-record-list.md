# ADR-140: One level at a time for every dated record list, with All at every level

## Status

Accepted (issue #1019, the owner's ask of 5 Dec 2026, with AppSheet screen recordings). Frontend only: no migration, no API
change, no permission added. Builds on the chain of levels of issue #341 (Sales) and issue #350 (Stock, Purchases, Savings,
Expenses and the rest of the cash book), and keeps the All row of issue #1018 (PR #1020, merged) as the day level's own
richer case. The same kind of decision as ADR-086 and ADR-138: one shared behaviour for every screen of a kind, instead of each
screen finding its own way.

Amended by ADR-155 (issue #1060, 8 Dec 2026): All no longer opens onto the rows above the last level but goes on down the chain
with the same choice (decision 2), All sales ends on the items and their sale lines, rule 28 applies only at the last level,
each row is a bare line (the name, the count in small grey text, one amount), and the chosen group's own summary card above
the next level is dropped (decision 5): the breadcrumb names the path and the All row carries its figure.

Amended by ADR-159 (issue #1075, 12 Dec 2026): the open path is the `drill` search parameter, one history step per level
(`useDrillOpen` replaces `useDrillHistory` of decision 1), so a reload lands on the same level; the header's back arrow and a
drill-down's own Back take the same step.

Amended by the amendment of ADR-168 (issue #1837, 1 Jan 2027): with up to 31 days chosen the year and the month are not drawn, and the
remembered place is read as the days chosen draw it.

## Context

Sales (`sales-grouped.tsx`, `sales-chain.tsx`) and the other dated record lists (Savings, Expenses, Purchases, Stock, Usage, all
through `list-chain.tsx`) group by a chain of levels, each a request that carries what was opened above it: shop, year, month,
salesperson, day, category, item. Opening a group nested its children inside its own row, in the same list, and nothing closed a
sibling: the owner recorded himself opening Sales and finding the other years and months still on the page, open or not,
"overcrowding the screen" and confusing the person reading it. His own reference is AppSheet's "View sales Data by cash": a chain
of full screens, one level at a time, each starting with an All row and then one row per choice with its own total, nothing from
other choices left on screen, and a breadcrumb-like way back.

The chain itself, the request it drives and the branch, permission and sort rules behind it were already right (issue #341,
#350); what needed to change was how a chosen group is drawn: beside its siblings, or in place of them.

## Decision

1. **One level is drawn at a time.** The first screen lists the top level's groups only (years, or shops where the chain starts
   with the shop). Choosing a group replaces the screen with the next level's groups, narrowed by everything chosen above it;
   the groups left behind are not kept in the document, so nothing a person did not choose stays on screen. A breadcrumb above
   the groups (`2026 > June > 12`) names the path; each part jumps to what it opened onto, closing only what was chosen under
   it (the part itself stays chosen); a back arrow goes up exactly one level the same way, reopening the undone level's own
   row as a choice again, and so does the phone's own Back and the browser's, through the same history steps the item picker's
   full height screen already uses (`ItemCombobox.tsx`), so no second way of wiring Back was invented. A depth decrease a real
   phone or browser Back itself just made is never answered with a `history.back()` of our own in reply, since the browser
   already took that step by itself (`useDrillHistory`'s own real-pop flag, `drill-ui.tsx`); without this, two Back presses
   close together could lose the second one, the first one's own catch-up step consuming it (review of #1019). Each pushed
   entry carries its own tag, told apart from a foreign push and pop over us (the item picker's own full height screen) by
   the tag it lands back on, and a reload's own surviving history is recognised rather than pushed over again (review of
   #1019).
2. **All is promoted to its own row, first, at every level.** The chain already let a group that opens onto more groups also
   show its rows on request (`offersRestocks`/`offersSales`, a button below the list); this is the same request, now the first
   row of the level instead of a button that only some levels and positions offered, matching the All row AppSheet shows at
   every step and the All row issue #1018 already drew above a day's categories. No second query: where the level above has
   its own, already-summed figure (every level but the first screen), All reads that, since it is complete and exact
   regardless of how many of this level's own pages are in hand or whether this level's groups could count a record more than
   once (a category or an item, which can share a record with another of the same kind); only the first screen, with no level
   above it to ask, sums the groups already asked for, and only once every page of them is in hand, showing no total rather
   than an undercounted one (review of #1018).
   The one exception is any level below a category or an item filter (a category or an item chosen anywhere above it, rule
   28, review of #1019): every figure there is only that category's or item's share, while All would open onto whole
   sales, whole restocks or whole records that include it, so the rows listed would add up to more than the total shown;
   no All is offered there at all (`filtered` in `LevelList`, `list-chain.tsx` and `sales-chain.tsx`). Purchases also
   offers All only at the levels where its restocks can be listed (`offersRestocks`: a day, any level of a chain with no
   day, and the level just above a last Item).
3. **One shared engine, two thin call sites.** `list-chain.tsx` (`ListChain`, used by Savings, Expenses, the rest of the cash
   book, Purchases, Stock and Usage) and `sales-chain.tsx` (`SalesChain`, Sales only, whose figures, profit view and Paid by
   share are too particular to fold into the generic tree) now draw to the same rules: full screen per level, the breadcrumb
   and its back arrow and history wiring, the All row, a search box per level and Today and Yesterday at the day level, all in
   `drill-ui.tsx`. Sales keeps its own data fetching and its own row component because its summary carries profit, payment
   method shares and credit figures the other lists do not; the two were not merged into one component, since doing so would
   have meant bending the simpler lists' request shape around Sales' or bending Sales' figures down to the generic shape, for
   no reader-facing gain. The Controls page (issue #357) keeps its own older, nested view of the same chain idea: it groups by
   shop, person, day and reason for a different reading (what deserves a second look), not a drill down a shop owner walks
   level by level, and is out of scope here.
4. **The place is remembered per person**, not only the levels and their order (already remembered, issue #341). A refresh or
   reopening returns to the same level, with a Start again link back to the top; the cash book's own "open the newest on
   arrival" (issue #816) already answers this for Savings, Expenses and the rest of the cash book, so the newly remembered path
   is read only where a list has no such start, and a changed Group by order discards an old remembered path rather than show it
   somewhere it no longer fits. All sales' own handback of what was open when it opened a sale (issue #933) already starts
   fresh past the business day it was left on or when reached some other way than its own See all sales; the newly remembered
   path must start just as fresh then, so a handback that does not continue also clears it (review of #1019), or the stale
   place from before the sale was opened would otherwise reappear in the handback's place.
5. **The current choice is one line, not a stack.** Once a level is chosen, its own row (title and total) is drawn once, right
   above whatever it opens onto; an ancestor further back is in the breadcrumb only, not drawn again at every level under it.

## Consequences

**Better:** a shop owner sees exactly the years, then exactly one year's months, then one month's days, matching the AppSheet
flow the owner already knows; the All row, the breadcrumb, Today and Yesterday and the remembered place are one engine, so a new
dated list (another cash book member, or a future one) gets all of it by building on `ListChain` without writing any of this
again; Sales keeps its own particular figures without a generic component bending to fit them.

**Worse:** two call sites (`ListChain`, `SalesChain`) still exist rather than one, so a future change to the shared behaviour
(the breadcrumb, the All row, the history wiring) is made in `drill-ui.tsx` but must be wired into both; the first screen's All
row's total is silently withheld rather than shown wrong when its groups are not all in hand yet (a long list of items, rarely
a long list of years or months), which a reader who does not know why may read as a missing figure rather than an incomplete
one.

**Watch for:** the phone and browser Back wiring pushes a raw history entry per level with `window.history.pushState`, the same
pattern `ItemCombobox.tsx` already uses, not a route of its own; a future screen that also wires raw history entries near this
one should use the same counted-cleanup pattern (`drill-ui.tsx`'s `useDrillHistory`) rather than a third copy of it. Only the
first screen's All row needs every page of its groups in hand to show a total at all: a chain whose first level can run to many
pages (a shop with hundreds of items at its own top level, say) may show All with no total there, where every level under it
reads the parent's own figure instead and always has one.
