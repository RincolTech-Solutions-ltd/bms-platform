# ADR-242: All sales lists every item once for the days chosen

## Status: Accepted

Issue #1616. Adds a third way of listing to All sales beside the two of ADR-228 decision 2 (Day by day and the levels). Changes nothing of
ADR-228 as amended on 27 Dec 2026 (issue #1614): what the page opens on is decided exactly as before.

## Context

A shop owner asked for an **All** choice on the sales report: every item sold in the chosen days at once, one row each, instead of item lines
broken up sale by sale. The levels could show items, but only under a shop, a year, a month, a salesperson and a day, or by reordering Group by
so that Item stood first, which changes the person's own order of levels. That order is what the page opens on (issue #1614), so it must not be
used as the way to a quick list of items.

## Decision

1. **All items is the second choice of Group by on All sales**, right under Day by day and above the levels. It lists one row per item (an item
   with sizes and colours is one row), the item that took most first, with the quantity sold in base units, the amount taken and the profit,
   50 rows at a time with Show more items.
2. **It reads what the server already sums.** The rows are `GET /retail/sales/summary?group_by=item`, the item level alone, with the page's
   filters: the shop, the days, the way of paying, the salesperson, the buyer search and the item. No new route, column or migration.
3. **The big amount is the day by day view's.** It is the server's total at the Paid by level for the same filters, so both views always say
   the same total and number of sales. Rows are never added up on the phone (ui-rules rule 68). A sale's total is the sum of its lines, an
   imported sale included, and a voided sale counts in neither, so the rows add up to that amount; `RetailSalesAllItemsIT` proves it against the
   receipts one by one for every filter.
4. **It is never kept.** The choice is `by=items` in the address, so Back and a reload find it, but nothing is stored on the phone: the next
   visit opens on the person's own order of levels, on Day by day, or on the levels, as ADR-228 as amended says.
5. **A salesperson filter for the whole page.** Filter offers Salesperson to a person who may see every seller's figures, from the people who
   sold in the days on screen. It narrows Day by day, All items and the levels alike, and Export. A person who sees only their own sales has
   it set by the server as before.
6. **Offline it is the saved copy.** The item level is a sales summary read, kept on the phone with the rest of All sales (ADR-133, ADR-116); a
   phone that never opened it says so.

## Consequences

- An owner sees what sold in a period in one list, in two taps from All sales, without touching their order of levels.
- One more summary request (the item level) while the view is open; the Paid by request is shared with Day by day.
- A period with more than 50 items needs Show more items; the total above is whole from the start.
- Reversible: the choice can be taken out of Group by with no data to move.
