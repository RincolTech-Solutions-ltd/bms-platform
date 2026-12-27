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
   filters: the shop, the days, the way of paying, the salesperson and the buyer search. No new route, column or migration. **It takes no
   item filter** (review of #1617): over lines the server keeps only the chosen item's lines, while the Paid by total and the receipts keep
   the whole sales that hold it, so the two would not add up. The item search is not offered in Filter there and an item in the address is
   left out of its reads, words and export; every item is a row of its own, and Day by day and the levels take the item again.
3. **The big amount is the day by day view's.** It is the server's total at the Paid by level for the same filters, so both views always say
   the same total and number of sales. The phone adds up only those four Paid by groups, which always come whole on one page, as Day by day
   does; the item rows are paged and are never added up on the phone (ui-rules rule 68). A sale's total is the sum of its lines, an imported
   sale included, and a voided sale counts in neither, so the rows add up to that amount; `RetailSalesAllItemsIT` proves it against the
   receipts one by one for every filter All items sends: the shop, the days, the salesperson, the way of paying, the buyer and their mixes.
4. **It is never kept.** The choice is `by=items` in the address, so Back and a reload find it, but nothing is stored on the phone: the next
   visit opens on the person's own order of levels, on Day by day, or on the levels, as ADR-228 as amended says.
5. **A salesperson filter for the whole page.** Filter offers Salesperson to a person who may see every seller's figures, from the people who
   sold in the days on screen. It narrows Day by day, All items and the levels alike, and Export. Anyone else ignores a `seller` in the
   address (a link made by someone who may): their reads, words and Filter are as if it were not there, and the server keeps them to their
   own sales as before.
6. **Export at the item level** (review of #1617): `retail.export.sales` with `level=item` and no chain, as All items asks for it, has a
   Quantity sold column, and its Total counts each sale once, from the shops, which split the sales, never the sum of each item's sales.
   The same Total holds at the category and size and colour levels of the levels' export. `ScreenExportsAllItemsIT`.
7. **Offline it is the saved copy.** The item level is a sales summary read, kept on the phone with the rest of All sales (ADR-133, ADR-116); a
   phone that never opened it says so.

## Consequences

- An owner sees what sold in a period in one list, in two taps from All sales, without touching their order of levels.
- One more summary request (the item level) while the view is open; the Paid by request is shared with Day by day.
- A period with more than 50 items needs Show more items; the total above is whole from the start.
- Reversible: the choice can be taken out of Group by with no data to move.
