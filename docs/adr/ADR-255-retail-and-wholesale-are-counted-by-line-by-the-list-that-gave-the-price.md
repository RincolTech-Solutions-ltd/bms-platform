# ADR-255: Retail and wholesale are counted by line, by the price list that gave the price

## Status

Accepted (issue #1817, FR-RET-156). Builds on ADR-033 (price lists) and ADR-243 (the list Wholesale).

## Context

An owner who sells at the shop's own prices and at a Wholesale price list wants to see what each brings in, sales and profit, to decide what to
concentrate on. The sale says which list it was made at, but a sale is not all one or the other: an item with no price in the list stays at its normal
price inside a wholesale sale, and a customer's sale can hold both. Counting whole sales would put retail goods under Wholesale, and the profit with them.

## Decision

1. **The line decides, by `retail_sale_lines.price_list_id`.** A line that names a list was sold at that list; a line that names none is Retail. No
   migration: the column is there since V41 and is written with every sale. So:
   - an item with no price in the list, sold in a wholesale sale, is Retail;
   - a price changed by hand on a line from a list (`price_source` `override`) stays with that list, for the list is where the price started;
   - a line of a customer order keeps the price list its price was **agreed at when the order was taken**, or none when that was the normal price (amended by
     issue #1820). Whether the item or the customer joined or left a list before the delivery changes nothing, nor does a list switched off or price lists
     switched off. A line left as it was when the items of the order are changed keeps its list; a new line, or one with another quantity, is agreed anew. A
     price typed while price lists were off came from no list;
   - a price changed by hand on a normal line, and a package at its own selling price, are Retail. A price for a larger quantity exists only inside a
     price list, so it belongs to that list.
2. **The name is the list's own name as it is now**, and everything else is "Retail". A list that was renamed or switched off still shows its old sales. Nobody
   sets anything, and no list is marked as wholesale: a shop with two lists sees two rows beside Retail.
3. **Two pages carry it, each by its own total.** Sales analysis counts goods taken back off, All sales does not (it never has), and the split does on each
   page what that page's total does. A return comes off the line it was sold on, so it lands where the sale did. Deleted sales count on neither. The rows
   add up to the total of the same page, days, shop and filters. **With one item chosen in the filters of All sales there is no split**: the days then count the whole
   sales that hold the item, which the item's own lines do not add up to. All items, which counts lines, takes no item filter.
4. **It is there only when something was sold at a list** in the days on screen. Any other shop sees the pages, the Excel file and the evening message as they were.
5. **Profit goes by the rule of the page** (`retail.profit.read` in every branch covered), and a seller who sees only their own sales gets the split of those alone. Both are
   enforced on the server.
6. **On All sales it is a level like the others** (`group_by=sold_as`, with a filter `sold_as`), so the total, the days, the items and the file all take the same
   filter. It is not offered in Group by: the two rows on the page are the way in.

## Consequences

- One sale can count in both rows, so the numbers of sales under the rows can add up to more than the sales of the page. The amounts and the profit never do.
  Where it shows, one line under the rows says so (issue #1821).
- The AI brief's figure for sales at a list now counts a line whose price was changed by hand as well, by the same rule.
- A list that is deleted is not possible while a sale line names it, so a row always has a name.
- An older phone app ignores the new fields; this app with an older server shows no split.
- A copy of the evening report sent before this has no such line, and says none.
- **No migration for the orders** (issue #1820): an order line has kept its list since V70, so an order that is open today is counted by the new rule when it is
  delivered. Sales that were made from an order before this stay as they were recorded, by the list of their day of delivery. Sale lines are not rewritten, so
  an old sale can still stand under the other row.
- The figure beside an agreed price is the price of the day of delivery, whoever gives it, so the sale says "today" and no more "retail price today".
