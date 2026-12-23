# ADR-139: An All or total row shows the server's own figures, never rows loaded so far

## Status

Accepted (issue #1018, pilot shop owner request of 5 Dec 2026, review of pull request #1020). No migration, no endpoint, no
permission.

Amended by ADR-155 (issue #1060): All now goes on down the chain with the same choice instead of opening onto rows, so
decision 5 applies only at the last level, where rows are listed: below a category or an item All is offered there only
where the level lists that share itself (the sale lines of the items under it), never whole sales, restocks or records.
The day's own All kept open beside a chosen category (`coexistAll`, ADR-140) is gone: All of a day's categories leads to
every item of that day, and their All to every line. Decisions 1 to 4 stand.

## Context

The sales lists grouped by a chain of levels (issue #341) show a figure for every group from `GET /retail/sales/summary`,
computed once by the server over every matching row; opening a group then asks for the rows under it, 50 at a time with
Show more. Issue #1018 asked for an All row above a day's categories: the day's own sale count and total (already in the
group the day's own header already drew from), opening onto every line sold that day, item by item.

The first attempt drew All's total and count from its own local component state and, separately, let its line list
page in the usual way while the All row showed the day's own group figure beside it. Independent review of pull request
#1020 found three ways this could go wrong on the next screen that copies the pattern, not only this one:

1. A synthetic row kept open or shut in its own `useState` closes silently on a re-render that a shared `OpenGroups` row
   survives (a navigation away and back, a sibling row's own toggle), so it behaves differently from the rows beside it
   for no reason a person can see.
2. A row that shows the group's total beside a list that pages in is correct only once every page has loaded; shown
   before that, the total and the visible rows disagree, and nothing in the code says they must not.
3. A row that hand-draws its own total and count duplicates the group header's own figures component, so a mode the
   header already handles differently (what Credit still owes, which figure leads in the profit view) silently stops
   matching once the header changes and the duplicate does not.

Nothing here is specific to sales: any report that opens a synthetic "All" or "Total" row above the real rows of a group
can make the same three mistakes.

## Decision

1. **A synthetic summary row's figures are the group's own, as the server summed them, never a sum of the rows loaded so
   far.** The All row above a day's sales (`AllDayRow`, `sales-chain.tsx`) takes the day's `SalesSummaryGroup` and reads
   it exactly as the day's own header does; `docs/ui-rules.md` rule 28 states this as a house rule for the next such row.
2. **It opens and closes through the same shared state as the rows beside it**, under a reserved path key
   (`pathKey(path, 'all', '')`), not a `useState` of its own, so it survives exactly what a category row survives.
3. **It reuses the rows' own figures component rather than drawing a copy.** `AllDayRow` renders the day's own `Figures`
   component (credit and profit view included), so it can never drift from how the group beside it reads.
4. **A list a summary row's total vouches for is read whole before it is shown**, so the two never disagree while a
   later page is still on its way: `DayLines` (`sales.tsx`) loads every page of the day's sales before drawing the
   lines, instead of a `Show more` button, since the one thing it promises is that the lines sum to the total above
   them.
5. **A summary row is offered only where its total and its rows are both whole sales or both the same share.** Above a
   day reached under a category or an item in the chosen chain, the day's own total is that category's or item's
   share, summed over the matching lines (`overLines`), while the sales list still returns a matching sale's every
   line; the two would then disagree. The All row is drawn only when no category or item sits above the day
   (`!here.categoryId && !here.itemId` in `GroupRow`); the plain day-first chain the issue asked for never reaches
   this guard. The screen's own item search (`filter.productId`), the Paid by level and every other screen filter
   (buyer, owing, a chosen branch) narrow which sales qualify the same way on the summary and the list, but never flip
   `overLines`, so the day's total under any of them stays the whole sum of the matching sales and the row stays
   offered, its lines still summing to that narrowed total (pinned down by a test of the item search and of Paid by).
   A later change that made one of them narrow by line instead (as `categoryId` and `itemId` already do)
   must extend this guard to cover it too, or the two will disagree the same way.

## Consequences

**Better:** the All row cannot show a total the lines do not add up to, cannot lose its open state where a category row
would not, and cannot show the wrong figure in Credit sales or the profit view; the rule in `docs/ui-rules.md` and the
functional requirement in `docs/sdd/03-functional-requirements.md` (FR-RET-98) give the next screen that wants a
summary row an anchor to copy rather than a mistake to repeat.

**Worse:** a day with an unusually large number of sales loads every page of them, 50 at a time, before the All row
opens, rather than one page with a Show more button, so nothing bounds how many requests one All row can make; for the
sizes a shop actually reaches (tens of sales a day) this is one or two requests and is not felt.

**Watch for:** a summary endpoint that one day lets the caller widen or narrow the status it counts (today
`SalesSummaryRepository` always counts `completed`, never a filter) must change the row's own list query to match it,
or the invariant this ADR relies on breaks silently; a group with a very large count (hundreds of sales in one day) may
be worth paging again with an explicit "N of M" count instead of reading every page, which this ADR does not rule out
later.
