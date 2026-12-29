# ADR-174: Every item comes in bought: Quick add to several shops, Paid with, and a buying price on every add

## Status

Accepted (issue #1161; the asks of a pilot owner with several shops of 16 Dec 2026 and his decisions of the same afternoon, 16:07
to 16:26: "why do you make buying prices optional, how will the app analyze if buying price is optional", "every item which
comes to the shop is always bought from suppliers", and his layout of Quick add). Amends ADR-101 (decision 4, its amendment of
28 Oct 2026 on paying from cash, and its amendment of 6 Nov 2026 on Import items). No migration. Decision 3 amended by
ADR-181 (17 Dec 2026, #1153): the Category on Quick add is optional and starts on General. Decision 3 amended by ADR-233 (#1508): the
packages are asked right after the unit, before the prices, and the question names rolls.

## Context

An owner with several shops buys a delivery and shares it out. Quick add (ADR-101) made the item and added its stock at one
branch only, so he added the item once and then moved stock or counted it at each other shop. Its "I just bought these, take the
money from cash" tick (issue #646) was off by default, so most goods went in as opening stock against opening balance equity, and
the cash book and what is owed to suppliers never saw them. Add many items (issue #870) had no way to pay at all, and labelled
the category "Group", a word the owner did not recognise.

The buying price was optional everywhere an item was added. An item with no buying price sells at a cost of 0, so the daily
profit counted its whole price as profit without saying so. People who may not see buying prices could still add items, which
could only ever be added without one.

## Decision

1. **Only someone who sees buying prices adds items.** Making a new item needs `retail.profit.read` as well as
   `retail.catalogue.manage`, on every path that makes one: `POST /retail/products` (Add an item, and Not in the list? Add it here
   on Sell, Buy stock and Count stock), `POST /retail/quick-add`, `POST /retail/product-families` (sizes and colours) and
   `POST /retail/products/import` when a row would make an item. Anyone else gets 403 `add_item_needs_buying_prices`, with
   "Only someone who sees the profit can add items. Ask the owner.". The screens say the same and offer no add: Quick add and
   Import items need `retail.profit.read` in the screen list (`permissions.ts`), Items hides Add an item and the sizes buttons,
   and Add it here says it in place of its button. Changing, pricing or adding stock to an item already in the list is unchanged.
   The default roles are already consistent: `retail.catalogue.manage` is granted by default to `tenant_admin` only (V10, every
   retail permission, `retail.profit.read` included), and `demo_shop` copies it (V168). No role loses or gains a permission; a
   custom role with the catalogue permission and without the profit permission can no longer add items.
2. **A buying price on every add.** The forms ask it as needed (Add an item, Quick add, Add many, Add it here). On the server,
   every route that makes an item refuses one with no `cost_minor` above 0 with 422 `cost_required`: Quick add,
   `POST /retail/products` and every size of `POST /retail/product-families`; Import items makes an error row of every row that
   would make an item with no buying price above 0 ("Type the buying price", or "Add a buying price column" when the file has
   none), with or without a `qty` column: Add many, a plain file of items and a list the setup helper drafted alike (review of
   #1163, must-fix 1). A row that makes no item (its code or name is there already, or Add to its stock) is read as before, and
   a caller without `retail.profit.read` adds no items at all (decision 1). The one exception
   is work a phone kept with a build from before the rule, so the offline outbox never sticks (ADR-153). The one marker is the
   client rules version: every build from this one on writes `"rules": 2` (`RetailCatalogue.COST_RULES`) in every offline block
   it keeps, and a Quick add or a list whose `offline` block has no `rules` of 2 or more (`RetailCatalogue.keptBeforeCostRule`,
   read by Quick add and Import items and passed to the catalogue that makes the item) was kept by an older build and is taken
   as it was made. Every request sent online, and every offline one with `rules` 2, needs the price. There is no calendar date
   and no exception for `client_ref`: a temporary id says nothing about the build, so `POST /retail/products` always needs the
   price (review of #1163). An older build's entries drain within the 7 days an offline entry waits without the owner (ADR-067
   decision 5). A kept item refused for its price shows Fix with a Buying price box on the phone;
   one refused 403 because its maker does not see buying prices says to ask the owner and offers only Discard (only Send again while
   it may already be recorded, ADR-067 decision 13(e)).
3. **Quick add, in the owner's order:** name, Category (needed; optional and General by default since ADR-181), unit (Piece), buying price, selling price per piece, how many
   pieces at each shop the person may stock (one box per shop), Paid with, then optional boxes or cartons for selling, then a
   photo. The buying price is one price, typed in the unit actually bought: per piece, or per one of the packages added below
   (it lists only packages that are bought or both). Per package, the app works the piece cost out exactly (`perPieceMinor`) and
   the request sends the package as `paid_level_unit_id` with its price, so whole cartons are booked at the carton price and only
   pieces left over at the piece cost (the rule of #716: never 100,008 for 100,000). A price typed per a package that then goes
   away (removed, its size cleared, or No to packages) is cleared and the person is told; it is never read as a price per piece,
   so one tap can never book 48 x 100,000 out of the till (review of #1163). So is a price whose basis the person changes: Buying
   price per switched (carton to piece, or piece to carton, which would under-cost) or that package row turned into another
   package (carton to box). Each package row asks only the package, the pieces in
   one and its selling price (no Used for: every package is for buying and selling) and shows what one costs ("Costs you UGX 24,000
   (24 x UGX 1,000).") and warns when its selling price is below that. There is no "How do you usually buy it / sell it" question
   on Quick add; Add an item keeps them.
4. **Several shops in one request.** `POST /retail/quick-add` takes an optional `shops`, a list of `{branch_id, qty}` (each shop
   once, 0 adds nothing there, at least one above 0), sent instead of `qty` and `branch_id`; the screen sends it only when two or
   more shops get pieces, so one shop is the request of before. Every shop is checked for `retail.stocktake.commit`, and with
   `paid_from` for `retail.purchase.create`, before anything is made. The item is made once; with Stock I had before using the app
   each shop gets its own opening movement (as before, against opening balance equity); bought, one purchase line names every
   shop's quantity (Buy stock's own `qty_by_branch`), so each shop's share leaves that shop's own cash or mobile money. Shops are
   taken in id order, so two splits lock balance rows in the same order, and all of them before the first is added (29 Dec 2026,
   issue #1707): the first shop's journal entry holds the numbering of the journal, which a sale at the next shop needs.
   Each shop's `paid_minor` is the amount the purchase's
   journal credits that shop, read from Buy stock's own recording (never worked out a second time), so the shares add up to the
   total and to the journal (review of #1163). One `Idempotency-Key` covers the whole request. The
   answer carries `shops` (each shop's pieces, its total, its movement or its share paid); `branch_id` and `total_qty` are then
   absent. A split is refused offline (`offline_shops`).
5. **Paid with replaces the tick, on Quick add and Add many.** One segmented control, Cash (the default) / Mobile money / On
   credit / Stock I had before using the app. Cash and Mobile money are the purchase of #646, per shop when split. On credit is
   the same purchase owed to a supplier: `paid_from` takes `credit` with `supplier_id` (the supplier picker of Buy stock, with
   "+ Add a supplier"), recorded by Buy stock's own steps (`trade_creditors`), so it shows under What I owe suppliers. Stock I had
   before using the app is opening stock as before, worded for setup. The total per shop shows before Add. The port
   `QuickAddPurchase` gains the shops and the supplier, and `buyAll` for a list.
6. **Add many.** `POST /retail/products/import` takes `paid_from` and `supplier_id`: the list's quantities are one purchase at the
   chosen shop, a line per row with a quantity at its `cost_price` (rows adding to an item already in the list carry their price
   too), with `retail.purchase.create` checked there first through the `ImportedStock` port (`mayBuy`, `buy`). Every such row
   needs its price; a list bought is refused offline. A list with no row above 0 bought nothing, so `paid_from` and `supplier_id`
   are not read and no purchase is recorded; the screen sends them only when a row has how many. The answer names the purchase (`purchase_no`, `paid_minor`). Both fields are
   left out of the key's hash when absent, so a key stored before this still replays.
7. **Category, never Group,** on every screen that adds items (Quick add, Add many rows, the paste hint).
8. **The daily profit names what sold with no buying price.** `GET /retail/reports/profit/daily` carries `sold_without_cost`: the
   items of completed sales in the period whose line was costed at 0, less what customers returned of those lines (most sold
   first, at most 50), with how many and for how much. The screen lists them under the figures and, when 50 come back, says "At
   least 50 items", never a total. Profit itself is unchanged.

The piece cost after the first purchase follows later purchases as every purchase sets it today: the stock's cost in each shop is
a moving average that each purchase updates, and the item's buying price is the latest restock's (FR-RET-06).

## Consequences

**Better:** a delivery to three shops is one form and one tap; goods bought go through the cash book, the till of each shop and
what is owed to suppliers; every new item has a buying price, so profit is never silently overstated for new items; owners type
the carton price they paid and the app divides.

**Worse:** a catalogue manager without the profit permission, who could add items before, now cannot; the owner adds them or
gives the permission. Quick add's form changed order and lost the usual buy and sell level questions, so its tour and tests were
rewritten. A split's answer has no single branch, so Sell it is not offered after a split.

**Watch for:** items made before this change with no buying price, which `sold_without_cost` shows until the owner adds one;
stock added as Stock I had before using the app after setup, which still goes against opening balance equity; a purchase refused
by Buy stock's rules (a switched-off supplier, a closed till) refuses the whole Quick add, as before.
