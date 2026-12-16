# ADR-171: Prices to check after a cost goes up

## Status

Accepted (issue #1145, part of the owner's "beyond AppSheet" set of 16 Dec 2026; the issue's asks are the owner's and are not
re-decided here). Builds on ADR-020 decision 5 as amended by issues #1022 and #1064 (the minimum profit bands and
`bms_retail_profit_floor`), ADR-079 (the branch's average cost a sale reads) and ADR-148 (the reason of a price change).
Requirement FR-RET-122. No migration. The number leaves the two before it to the pull requests open beside this one (#1143 and
the evening report, #1144); the merger renumbers if the order changes.

## Context

Buy stock sets an item's buying price (the last price paid) and moves each branch's average cost. When a delivery comes in at a
higher cost and the selling price is left as it was, the item can now sell below its cost or under the minimum profit the owner
set. Nothing says so until a seller is refused at the till ("The selling price is too low"), and the owner then finds the item,
works out a new price and types it, one item at a time.

The owner asked (issue #1145) for the items to be listed on the done screen of the delivery and in the evening report (#1144),
each with a suggested price that keeps the old margin, rounded to the shop's usual ending, and an Update prices button that
applies all or the chosen ones, audited like a normal price change; and for a Prices to check list under Stock. No clutter: one
tinted note with the count, the details one tap away.

## Decision

1. **Which items.** An active item whose own selling price (`retail_products.sell_minor`) is below its floor. The cost it is
   checked against is the higher of the last price paid (`retail_products.cost_minor`) and the highest average cost of a branch
   that holds it (`retail_stock_balances.avg_cost_minor` where `qty > 0`, ADR-079), so an item that a sale would refuse at any
   branch is listed, and so is one whose new buying price the average has not yet caught up with. The floor is
   `bms_retail_profit_floor(cost, product, NULL)`, the one a walk-in sale reads (the category's band set, else the general bands);
   with no band it is the cost plus one minor unit, the old "strictly above cost" rule. An item with no known cost (0) is never
   listed. The reason is `below_cost` when the price does not clear the cost, else `below_minimum_profit`.
2. **Not checked here.** Price list prices (the price list screen already flags them, issue #1077) and a pack's own selling price
   (Edit item flags it, issue #624). Only the item's own selling price is suggested and changed.
3. **The suggested price.** The margin from before the cost went up, kept as a ratio: from the latest price history row that
   raised the cost (`new_cost_minor > old_cost_minor`, `old_cost_minor > 0`), `cost x old_sell / old_cost`, rounded up to a whole
   minor unit. Never below the floor; with no such row, the floor. Then rounded up (never down, so it never falls under the floor)
   to the shop's usual price ending, decision 4.
4. **The shop's usual price ending.** Read from the business's own active selling prices each time, never a setting. For a target
   price T, the prices from T/4 to 4T are read (all the business's prices when fewer than 5 are that close). The ending is the
   largest of 10,000, 5,000, 1,000, 500, 100, 50, 10 and 5 (minor units; UGX has no minor unit, so these are shillings) that is
   no more than T/10 and that at least 80% of those prices are a multiple of; 1 (no rounding) when none fits. So a shop whose
   prices end in 500 suggests 7,500 for 7,200, a shop that prices big items in thousands suggests 24,000 for 23,400, and rounding
   never adds more than about a tenth of the price. `PriceCheckService.step` holds the rule; `PriceCheckServiceTest` proves it.
5. **One write path.** The list is read only. Update prices sends each chosen item through the existing audited price change,
   `POST /retail/products/{id}/prices` under `If-Match` on the item's version, with the reason "Cost went up", one item after the
   other: each change writes its price history row and its `retail.product.price_changed` audit row exactly as a price change on
   the item does. An item that changed meanwhile answers 409 and is left, named on the screen and listed again with a fresh
   suggestion; the others are kept.
6. **The API.** `GET /api/v1/retail/prices/to-check` (`retail.price.edit`, the permission of the change it leads to), optional
   repeatable `product_id` (at most 100) for the items of one delivery, answers the items A to Z by name with the price now, the
   reason, the suggested price and the version; the cost checked and the lowest price allowed only for `retail.profit.read`. The
   public port `retail.catalogue.PricesToCheck` answers the same list in process, figures included, for the evening report
   (#1144), which drops them for a reader without `retail.profit.read` as this route does. A module that reads it adds
   `retail.catalogue` to its allowed dependencies.
7. **The screens.** Buy stock's done screen and the goods received page a saved delivery opens on show one tinted warning note,
   "N items now sell below their cost or minimum profit.", with a Check prices button, only to a person with
   `retail.price.edit` and only when one of the delivery's items is to check. The button opens Stock, Prices to check
   (`/staff/retail/prices-to-check?items=...`), kept to those items with a row to show every item. Each row is a whole row to tap
   that ticks or unticks the item (all ticked), with the price now, why, the cost for a cost reader and the new price on the
   right; one sticky Update N prices button.

## Consequences

**Better:**
- An owner sees at the moment the stock is saved which prices the new cost broke, and fixes them in one tap instead of finding
  out from a refused sale.
- The suggestion keeps the owner's own margin and prices, and the change is the same audited change as by hand.
- The evening report reads the same list through one port.

**Worse:**
- The list reads every active item, its branch averages, its floor and its latest cost rise each time it is asked; a shop of a
  few thousand items is fine, a very large catalogue would want the check narrowed (it is narrowed to the delivery's items on the
  done screen).
- Update prices is one request per item, so a hundred items is a hundred requests; a failure part way leaves the earlier ones
  changed, which the screen says.

**Watch for:**
- An owner who wants the old profit per piece kept instead of the ratio: that is a different suggestion, a new decision.
- A shop with few prices, or odd ones, gets little or no rounding: decision 4 falls back to 1 rather than guess.
- Pack prices and price list prices left below cost after a cost rise: shown on their own screens, not here.
