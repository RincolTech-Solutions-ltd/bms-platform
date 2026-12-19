# ADR-197: Item by shop: every shop a column, the Total last, and profit net of damage per item

## Status

Accepted (18 Dec 2026; issue #1275, parity gaps 1, 3, 5 and 7 of the old app audit of 18 Dec 2026). Builds on ADR-055 (who sees
every seller's sales and who sees cost), ADR-127 (what counts as stock that came in) and the gross and net profit of ADR-194
(issue #1255). No migration, no new permission. Numbered 197 because 188 to 195 are taken on open branches and 196
may be taken by #1243; renumbered at merge time if that changes.

## Context

The old app's master sheet showed, for each item, one column per shop for the quantity sold, the sales value, the purchases,
the quantity used or spoilt, the profit and the stock value. BMS showed one shop at a time (Sales analysis, Margins and
Business evaluation by item), so the owner had to switch shop by shop to compare. The owner's standing rule is that nothing
the old app did should be done better there.

## Decision

1. **One read, `GET /retail/reports/item-by-shop`** (the `by_product_branch` query), returns one row per item with a cell
   for every shop of the report's scope, in the order of `branches`, and a total cell; `shop_totals` and `total` give the
   last row and the Total column. Every row has a cell under every column, zeros when nothing happened, so the screen never
   lines cells up by itself. The columns are every open branch of the scope that stocks goods, and a closed one only when it
   has a figure.
2. **What each figure is.** Sold and sales are the sale lines net of returns, as on the sales analysis. Bought in is the
   `purchase` stock movements dated in the period that a void dated by its last day did not reverse, at their unit cost (the
   ADR-127 rule), so a count, a transfer or an opening stock is never a purchase. Used or spoilt is the usage and damage
   entries not undone, at the cost each recorded; an undo removes an entry from every period whatever the undo's date, as the
   damage share and the profit drill do, while a void counts only when dated by the period's last day (#854): an undo says the
   entry was never true, a void is a later event. Profit follows ADR-194 decision 3, from the same rows as the profit drill:
   **gross profit** is sales less the cost snapshots of the sale lines; **profit after damage** is the gross profit less the
   cost of what was used or spoilt, on every cell. Bad debts and expenses belong to a shop, not an item, so only a shop's total
   and the grand total carry them and the **net profit** (profit after damage less bad debts and expenses), which equals the
   profit drill's for the same days and shops. A total over every item carries money only: pieces, kilograms and litres do not
   add up.
   Stock is the balance of today whatever the period, at the shop's average buying price and today's selling price, nothing
   for a balance at or below zero (as Business evaluation).
3. **Who sees what (ADR-055).** The matrix adds up every seller's sales, so it has the sales analysis's scope and refusal.
   Bought in, used or spoilt and profit in money, the stock values, and the quantities bought in and used or spoilt (restock
   and damage figures, which the damage share keeps to the same permission), need `retail.profit.read` in every shop covered;
   the stock quantities need `retail.stock.read` there; the stock values need both. A figure left out is not offered on
   screen. A shop that is closed or no longer active is marked closed.
4. **Where it shows.** Sales analysis gets a Shops as columns view of By item, for its own period and shop, and Business
   evaluation an Each item in each shop section, for its dates over every shop the person may read, as its cards are. The layout is My stock's All branches table, with the Total
   column last as the old sheet had it; a phone shows a card per item with its total and Show shops. A Show choice picks
   every figure or one.
5. **Margins by item** gains Less damage and use and Profit after damage per item and in the totals, by the same rule as 2;
   a category row has neither, damage being kept per item. **My stock, All branches** gains a Show value switch that puts what
   each shop's quantity is worth at the selling price under it, and at cost; it is offered only to a reader of costs, since the
   worth of the stock is the owner's figure even for a seller who receives prices.
6. **Rows.** Items are ordered by sales, then stock at cost for a reader of costs and stock, the quantity in stock for a
   reader of stock only, and code, so cost never orders the rows of someone who may not see it (ADR-055). An item is a row only
   by a figure the person may see: without `retail.profit.read` no delivery or damage, without `retail.stock.read` no stock,
   makes one or counts in `items_total`. 50 rows by default and at most 500, the totals never cut.

## Consequences

Better: the owner compares every shop on one screen, as before, and the profit by item finally takes damage off. Worse: the
stock columns are always today's, so a period long ago shows its sales beside today's stock, said in a hint on screen. The
read joins four sources per call; it is bounded by the 366 day range, the branch scope and the row limit, and the stock and
deliveries are read by their existing indexes. Bad debts and expenses are not taken off per item (they belong to no item), so
an item's last figure is its profit after damage, and the net profit is on each shop's total and the grand total only.
