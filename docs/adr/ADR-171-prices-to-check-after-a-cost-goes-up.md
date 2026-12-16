# ADR-171: Prices to check after a cost goes up

## Status

Accepted (issue #1145, part of the owner's "beyond AppSheet" set of 16 Dec 2026; the issue's asks are the owner's and are not
re-decided here). Decisions 3 and 6 were settled by the lead at the review of PR #1156. Builds on ADR-020 decision 5 as amended
by issues #1022 and #1064 (the minimum profit bands and `bms_retail_profit_floor`), ADR-079 (the branch's average cost a sale
reads), ADR-148 (the reason of a price change), ADR-152 (one Idempotency-Key per write) and ADR-169 (a page is its one job).
Requirement FR-RET-122. No migration.

## Context

Buy stock sets an item's buying price (the last price paid) and moves each branch's average cost. When a delivery comes in at a
higher cost and the selling price is left as it was, the item can now sell below its cost or under the minimum profit the owner
set. Nothing says so until a seller is refused at the till ("The selling price is too low"), and the owner then finds the item,
works out a new price and types it, one item at a time.

The owner asked (issue #1145) for the items to be listed on the done screen of the delivery and in the evening report (#1144),
each with a suggested price that keeps the old margin, rounded to the shop's usual ending, and an Update prices button that
applies all or the chosen ones, audited like a normal price change. No clutter: one tinted note with the count, the details one
tap away.

## Decision

1. **Which items.** An active item with a selling price (`retail_products.sell_minor > 0`; an item not priced yet is never
   listed) whose own selling price is below its floor. The cost it is checked against is the higher of the last price paid
   (`retail_products.cost_minor`) and the highest average cost of a branch that holds it (`retail_stock_balances.avg_cost_minor`
   where `qty > 0`, ADR-079), so an item that a sale would refuse at any branch is listed, and so is one whose new buying price the
   average has not yet caught up with. The floor is `bms_retail_profit_floor(cost, product, NULL)`, the one a walk-in sale reads
   (the category's band set, else the general bands); with no band it is the cost plus one minor unit, the old "strictly above
   cost" rule. An item with no known cost (0) is never listed. The reason is `below_cost` when the price does not clear the cost
   (the screen says "at its cost" when it equals it), else `below_minimum_profit`.

   **Asked about one delivery** (a purchase or a goods receipt, `delivery_id`), only the items that delivery made too low: it
   has a price history row that put up the last price paid (`source = 'purchase'`, `source_id` the delivery,
   `new_cost_minor > old_cost_minor`), and before that row the selling price then (`old_sell_minor`) still cleared the floor of
   the last price paid then (`old_cost_minor`). Every purchase and goods receipt sets the last price paid to its own cost, so a
   delivery that did not put it up was bought at no more than the cost already checked, and the branch average it moves stays at
   or below its own cost: it cannot be what made the price too low, even when it puts a branch average up. An item that was
   already too low before the delivery, or that the delivery bought at no higher cost, is left out of that delivery's note, so
   a second delivery at the same cost onto an item the first one made too low lists nothing. That row must also still be the
   rise of decision 4: the item's latest such rise, with no change of the selling price after it. So a delivery counts only
   until the owner reprices the item or a later delivery makes it too low again; a goods received page reopened months later
   names nothing the later delivery did. A voided delivery (one whose purchase stock movements are reversed, which is how both a
   purchase and a goods receipt are voided) lists nothing.
   The check before the delivery reads the last price paid then, not the branch averages then, which the stock ledger does not
   keep: an item that was already too low only through a branch average above the last price paid is still counted.
2. **Not checked here, yet.** Price list prices (the price list screen already flags them, issue #1077) and a pack's own selling
   price (Edit item flags it, issue #624). Only the item's own selling price is suggested and changed. The page says so in one
   muted line under the list: "Pack prices are not checked yet."
3. **Cost figures, so the cost permission (decided at review).** Every row shows the cost and the lowest price allowed, so the
   route and the page need `retail.profit.read` as well as `retail.price.edit`; a price editor without the cost permission gets
   403 from the route, has no page, and sees no note on the done screens. The port answers the figures too; a caller that shows
   them to a person shows them only to a holder of `retail.profit.read`. The port names the bound tenant in its query besides
   row-level security, and answers nothing when no tenant is bound (fails closed), so a job run outside `TenantJobs` never
   reads every business's items.
4. **The suggested price.** The margin from before the rise that made the price too low, kept as a ratio. That rise is the latest
   price history row that put up the last price paid (`new_cost_minor > old_cost_minor`, `old_cost_minor > 0`) before which the
   selling price still cleared the floor of the cost then, and after which the selling price was not changed (a repriced item
   keeps no margin from before its new price). A later rise while the price was already too low has no margin of its own to keep
   and is passed over, and so is the rise of a delivery voided since. Asked about one delivery, the row is the same one, so the
   delivery's note and the full list always suggest the same price. The floor of the cost then is read with today's bands, not the bands in force then. The kept price is
   `cost x old_sell / old_cost`, rounded up to a whole minor unit, never below the floor; with no such row, the floor. Then
   rounded up (never down, so it never falls under the floor) to the shop's ending, decision 6, and never above the most a price
   may be (`RetailCatalogue.MAX_AMOUNT_MINOR`).
5. **One write path.** The list is read only. Update prices sends each chosen item through the existing audited price change,
   `POST /retail/products/{id}/prices` under `If-Match` on the item's version, with the reason "Cost went up" and an
   Idempotency-Key of its own for that press (ADR-152; a press sent twice changes nothing twice, a new press sends new keys), one
   item after the other: each change writes its price history row and its `retail.product.price_changed` audit row exactly as a
   price change on the item does. An item that changed meanwhile answers 409 and is left, named on the screen ("It changed while
   you were looking") and listed again with a fresh suggestion; any other refusal is shown in the server's own words with the
   item's name. The others are kept.
6. **The shop's usual price ending (decided at review).** Read from the business's own active selling prices each time, never a
   setting. For a target of order of magnitude 10^k (1,000 to 9,999 is k = 3), the prices from a quarter of 10^k to four times
   10^(k+1) are read (all the business's prices when fewer than 5 are that close). The ending is the largest of 10,000, 5,000,
   1,000, 500, 100, 50, 10 and 5 (minor units; UGX has no minor unit, so these are shillings) that is no more than 10^k (an ending
   is never bigger than the price itself) and that at least 80% of those prices are a multiple of; for UGX never finer than 50,
   whatever the prices end in. So a shop whose prices end in 500 suggests 7,500 for 7,200, and a shop that prices in thousands
   suggests 8,000 for 7,200 and 24,000 for 23,400. The earlier cap of a tenth of the price is gone: the suggestion follows the
   shop's ending even when that adds more. The ending is worked out once per order of magnitude per list, not per row.
   `PriceCheckService.step` and `suggest` hold the rule; `PriceCheckServiceTest` proves it.
7. **The API.** `GET /api/v1/retail/prices/to-check` (`retail.price.edit` and `retail.profit.read`), optional `delivery_id`,
   answers the items A to Z by name with the price now, the cost, the lowest price allowed, the reason, the suggested price and
   the version. The public port `retail.catalogue.PricesToCheck` answers the same list in process (`list()` and
   `raisedBy(deliveryId)`) for the evening report (#1144). A module that reads it adds `retail.catalogue` to its allowed
   dependencies.
8. **The screens.** Buy stock's done screen and the goods received page a saved delivery opens on show one tinted warning note,
   "N items now sell below their cost or minimum profit.", with a Check prices button, only to a holder of both permissions and
   only when the delivery made an item too cheap. The button opens Prices to check (`/staff/retail/prices-to-check?delivery=`),
   kept to that delivery's items. The page is the list alone (ADR-169): no hint or figures above it. Each row is a whole row to tap
   that ticks or unticks the item (all ticked), with the price now, why, the cost and the new price on the right; under the list,
   the line about pack prices and, opened from a delivery, a link row "Show every item to check"; one sticky Update N prices
   button. There is no menu row: the page is reached from a delivery's note, from a link row at the foot of Margins (which both
   permissions always open) and from feature search, which lists it as a step of Margins ("Prices to check", "below cost", "new
   price"), so the Stock menu stays as it was.

## Consequences

**Better:**
- An owner sees at the moment the stock is saved which prices this delivery broke, and fixes them in one tap instead of finding
  out from a refused sale.
- The suggestion keeps the owner's own margin and prices, and the change is the same audited change as by hand.
- The evening report reads the same list through one port.

**Worse:**
- The list reads every active item, its branch averages, its floor and its cost rises each time it is asked; a shop of a few
  thousand items is fine, a very large catalogue would want the check narrowed.
- Update prices is one request per item, so a hundred items is a hundred requests; a failure part way leaves the earlier ones
  changed, which the screen says.
- A price editor who may not read cost cannot use the list at all; the owner gives the cost permission or does it themselves.

**Watch for:**
- An owner who wants the old profit per piece kept instead of the ratio: that is a different suggestion, a new decision.
- A shop with few prices, or odd ones, gets the least step of its currency (50 for UGX, else none).
- Profit bands changed since a rise: whether the price cleared the floor before it is judged with today's bands, so a rise can
  be passed over, or counted, differently from how it looked on the day. Keeping each rise's floor would need a new column.
- Pack prices and price list prices left below cost after a cost rise: shown on their own screens, not here, until a later slice
  checks them.
