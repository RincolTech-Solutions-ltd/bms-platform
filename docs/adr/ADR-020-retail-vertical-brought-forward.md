# ADR-020: Retail vertical brought forward; stock as append-only movements; retail events post to the ledger

## Status

Proposed (2026-10-05), accepted on merge. Amends one sentence of ADR-001: retail is no longer
"out of scope until the lending MVP is live". Everything else in ADR-001 stands.

Amended (2026-10-06, issue #84): transfers between branches move from reserved to built; see the
amendment at the end. Decision 3's last sentence is superseded by it.

Amended (2026-10-24, issue #523): decision 6 is superseded by ADR-079 (the moving weighted average cost per smallest unit, kept
per branch), which takes the place of the record decision 6 called pending ADR-021. The product's `cost_minor` of decision 5 is now
the last price paid; decision 8's revaluation difference is mostly removed (ADR-079 decision 2).

Amended (2026-12-05, issue #1022, the owner's rule of 5 Dec 2026): decision 5's "not above cost" test is replaced by a per
business minimum profit floor; see the amendment at the end.

Amended (2026-12-12, issue #1064, the owner's requests of 11 and 12 Dec 2026): the one table of bands becomes the general
bands beside named band sets attached to item categories and price lists, and the words of a refusal follow the rule that
applied; see the second amendment at the end.

Amended (2026-12-31, issue #1787): a price in a price list with no band set of its own is held to the buying price, not to the
general or category bands, and staff may not sell below it, with or without the list; see the third amendment at the end. Its gaps
were settled the same day by issues #1790, #1804 and #1789.

## Context

ADR-001 named retail as the second vertical and deferred it. A multi-shop electrical retailer
now needs to move onto the platform, and a second retail business is expected to follow. The
retailer runs today on a spreadsheet with a form app on top. That system shows the failure
modes a platform must prevent:

- Per-shop stock is held as editable cells that scripts add to and subtract from. A script that
  misfires, runs twice or writes the wrong column leaves the number wrong with no trace.
- Prices are copied between sheets by scripts. When that copy was lost in a rewrite, restock
  prices stopped reaching the product record and nobody saw an error.
- Derived totals are formulas that break when rows are appended by the app.

Lending is being built in parallel by another developer. Retail uses core modules only and
does not touch lending packages.

## Decision

1. **Retail is built now** as the module `retail` (key `retail`, tables prefixed `retail_`),
   registered with the core through a module manifest like lending (ADR-001). A tenant switches
   it on. The core rule of ADR-001 still holds: a concern enters the core only when two
   verticals share it.
2. **Sub-domains:** catalogue, stock, sales, purchasing, adjustments, customers (credit buyers),
   valuation. The package layout copies `lending.members`.
3. **Stock is a ledger of movements.** `retail_stock_movements` is append-only: no UPDATE or
   DELETE privilege for the application role and a trigger that rejects both, the same pattern
   as journals (ADR-004). Kinds: opening, purchase, sale, usage, damage, adjustment, return,
   legacy_balance. Quantity is a signed `numeric(14,3)` per branch and product, so metres and
   rolls are exact. `retail_stock_balances` is maintained by the module inside the same
   transaction, and a reconciliation job checks it against the sum of movements. Nothing edits
   a balance directly; a stock-take writes an adjustment movement. Transfers between branches
   are reserved and not in the first release.
4. **Overselling is refused.** A sale, usage report or damage report larger than the branch's
   available stock is refused, as in the pilot's current app. There is no setting to allow it.
   A negative balance can only come from imported history (stock that was never recorded); it is
   flagged for the first stock-take, and the legacy balance movement (decision 9) absorbs it.
5. **Prices live on the product and are written by the event that changes them.** The product
   holds the current `cost_minor` and `sell_minor`. `retail_price_history` is append-only. A
   restock line that carries a price sets it in the same transaction as the movement (latest
   restock wins) and writes a history row. A manual price edit needs `retail.price.edit` and
   writes a history row. A sale line snapshots the unit cost and unit price at the time of sale,
   and profit is computed from the snapshot, never from the current price. A sale whose unit
   price is not above the product's cost is refused with a clear message, as in the pilot's
   current app, unless the user holds `retail.price.below_cost`.
6. **Cost basis in the first release is the product's cost at the time of sale.** Weighted
   average cost is a later per-tenant option and will need its own record (pending ADR-021).
7. **Every financial retail event posts through `post_entry`** in the same transaction, one
   entry per branch: a sale (debit cash, mobile money, bank or trade debtors; credit sales), its
   cost (debit cost of goods sold; credit inventory at the snapshot cost), a restock (debit
   inventory; credit cash, bank or trade creditors), usage and damage (debit shrinkage; credit
   inventory), and a void by a reversing entry. A default retail chart of accounts with
   `system_key` accounts for these is seeded when the module is switched on.
8. **Known simplification:** inventory is posted at purchase cost and relieved at the product's
   current cost, so the inventory control account and the stock valuation at current cost can
   differ after a price change. The reconciliation reports that as a revaluation difference and
   does not fail. Weighted average cost removes it.
9. **History import posts no journals.** Imported sales, purchases and usage are movements and
   documents marked `historical`. One opening journal per branch records inventory at current
   valuation against the opening balance equity account. A `legacy_balance` movement per branch
   and product makes the balance equal the source figure, and the first stock-take replaces it.
10. **Permissions:** a `retail.*` catalogue (sale create and read, stock read, purchase create,
    usage report, price edit, price below cost, stock-take commit, catalogue manage, profit read).
    Profit read is its own permission, held by admins only. In the pilot, recording purchases and
    creating products are also admin only, and shop staff record sales for their assigned branch
    only. Branch scope applies (ADR-017).
11. **Retail is generic.** No field exists for one tenant. A second retail tenant is the module
    switch plus a catalogue import; differences are settings, categories and units.

## Consequences

Better: the drift and frozen price classes of failure cannot occur by construction, because
stock is derived from movements and a price changes only inside the event that carries it.
Retailers get real books for the first time. Valuation is consistent the moment a price or a
quantity changes. One module serves several retail tenants.

Worse: more tables and posting rules. The balance table has to be kept in lockstep with the
movements, hence the reconciliation job. Two journal entries per sale double the ledger row
count; end-of-day batching is a later option. Valuation at current cost and the inventory
account can differ (decision 8).

Watch: Flyway versions are one sequence shared with the parallel lending work, so the retail
migration takes the next free number at merge time. `ModularityTest` must keep retail from
depending on lending. The cash book (expenses, banking, advances, a daily savings target) is
out of the first release and is likely partly core, because lending needs cash handling too
(pending ADR-022).

## Amendment: stock transfers between branches (2026-10-06, issue #84)

Accepted on the merge of the pull request that closes #84. The pilot's data shows shops move stock
to each other constantly (many of its restock rows are shop-to-shop moves, imported as signed
adjustments), so decision 3's "transfers between branches are reserved and not in the first release"
no longer holds. Transfers are built, on the rules the other decisions already set:

- **One action, one transaction.** A transfer moves one or more products from a source branch to a
  different, active destination branch of the tenant. Each line writes a `transfer_out` movement
  (negative) at the source and a `transfer_in` movement (positive) at the destination, linked by
  the transfer's id, so each branch's history shows a transfer and never an adjustment. Decision 3's
  list of kinds gains these two.
- **Overselling is refused at the source** (decision 4): `transfer_out` is guarded like a sale,
  usage or damage, under the balance locks, which are taken in branch and product order so two
  opposite transfers cannot deadlock or both pass.
- **At cost, with no profit or loss.** Stock moves at the source's current cost (decision 6), the
  snapshot stored on both movements and on the line. The tenant's valuation at cost is unchanged;
  each branch's moves by the transfer's cost.
- **One entry per branch** (decision 7, ADR-004): the source debits inter-branch clearing and
  credits inventory; the destination debits inventory and credits inter-branch clearing, the same
  amount. The retail chart gains the clearing account (code 1190, the lending chart's code and
  `system_key`), seeded for tenants that switched retail on earlier.
- **Void by reversal**, like every other event: the opposite movements and the reversal of both
  entries, allowed only while the destination still holds what the transfer brought; otherwise it
  is refused in plain words and the user moves the stock back with a new transfer.
- **Permissions** (decision 10): `retail.stock.transfer`, held by the roles that restock (the
  tenant admin in the default roles), scoped on the source branch (ADR-017). Cost on a transfer
  shows only with `retail.profit.read` in the source or the destination branch, and never in its
  audit payload (#77).
- **Imported history is not rewritten** (decision 9): the shop-to-shop moves already imported stay
  signed adjustments; transfers are for new data.

**Better:** shop-to-shop moves stop being two unrelated adjustments that a stock-take must explain;
each branch's books show the stock leaving and arriving at one value.

**Worse:** two more movement kinds, two tables and an account; a branch's inventory account now
moves without a purchase or sale, so its reconciliation reads the clearing account too.

**Watch for:** the clearing account must net to zero across branches in a consolidation; a balance
other than zero means an entry was posted on one side only. Migration V22 takes the next free
Flyway number at merge time.

## Amendment: a per business minimum profit floor, not only "above cost" (2026-12-05, issue #1022)

Accepted on the merge of the pull request that closes #1022. The pilot shop's owner showed the app, side by side with the
AppSheet it replaces: AppSheet warns at once, under the box, when a typed price is not above the standard buying price; the
new app only says so when the sale is refused, and only against cost, never a minimum profit. On 5 Dec 2026 at 16:27 IST the
owner set a stricter rule: a sale must clear not just the cost but the cost plus a minimum profit that rises in steps as the
item's cost does (a table of bands, from a small amount on the cheapest items to a much larger one on the dearest). Decision 5's "a sale
whose unit price is not above the product's cost is refused... unless the user holds `retail.price.below_cost`" is replaced:

- **A per business table of bands**, not constants in code: `retail_profit_bands` (tenant scoped, forced row-level security,
  from a cost per piece to the minimum profit it asks for). Empty, as it is for every tenant but the pilot shop (seeded by the
  migration), keeps decision 5 exactly as it reads today: a price strictly above cost. A tenant with bands is judged
  against its floor, cost plus the band's minimum profit; equal to the floor is allowed, below it is refused.
- **One floor function**, `bms_retail_profit_floor(cost_minor)`, reads the table and answers null (no band for this cost: the
  caller keeps today's rule) or the floor. Every caller reads it: the sale rule (`SalesService.priceLines`, both Record sale
  and Edit this sale, which already shares that code), the price list `below_cost` flag, and the new live check below. None of
  them scale a bandless margin by a pack's quantity: the margin is always the one minor unit decision 5 already used, at
  whatever level a line compares (a unit price, or a pack's whole line total).
  `retail.price.below_cost` is unchanged: its holder still goes under the floor, after a clear confirm on the screen; a
  seller cannot, whatever the table says.
- **The owner edits the bands in Retail settings** under `retail.price.edit`, the permission that already edits every other
  price (`GET`/`PUT /retail/settings/profit-bands`), saved under `If-Match` and audited with the old and new bands. The
  server refuses a table that does not start at a cost of 0 (`profit_bands_gap`) or has two bands starting at the same cost
  (`profit_bands_overlap`); there is no other shape of gap or overlap to refuse, because each band's reach is implied by the
  next one's start.
- **A new live check**, `POST /retail/sales/price-floor-check`, answers only yes or no for one line (the product, its sale
  unit or pack, the quantity and the typed price), so the Sell screen can show the red field error under the Selling price
  box while the cost itself never reaches the phone (decision 5's rule, unchanged). It needs only `retail.sale.create` at
  the branch, the same for every caller whatever `retail.price.below_cost` they hold, and is rate limited; offline, or
  where it cannot be reached, the screen says nothing, as an offline clash already behaves. The Sell screen calls it
  debounced, about 300ms after the last key; the same check and words are on Edit this sale.

**Better:** one rule, one function, one place a mis-priced item is caught, on every screen that can price a sale.

**Worse:** a second table to keep in step with the chart of cost bands a business actually wants; a sale line now makes one
more round trip while the price is typed (saved, not required, by the live check).

**Watch for:** `bms_retail_profit_floor` must stay the only place the band lookup is computed; a caller that reimplements
the arithmetic (especially the bandless margin, which is one minor unit at the line's own level, not per piece) will drift
from it the next time a band is added. Migration V158 takes the next free Flyway number at merge time.

## Amendment: named band sets for categories and price lists, and the words of a refusal (2026-12-12, issue #1064)

Accepted on the merge of the pull request that closes #1064. Two requests from the pilot shop's owner followed the first amendment.
Cables need their own minimum profit, smaller than the general bands on a cheap cable and larger on a drum. And a wholesale
price list was held to the same floor as a walk-in price, so wholesale could not be priced at all. He also could not read
the bands screen as he writes his own list ("0 to 2,000"), and was refused a price above cost with words that said it must
be above the buying price. The first amendment stands, with these changes:

- **Named band sets beside the general bands.** `retail_profit_band_sets` (tenant scoped, forced row-level security, a name
  unique in the business) holds sets such as Cables or Wholesale. A band row of `retail_profit_bands` now names its set; a row
  whose set is null is a general band, so every row the first amendment stored stays exactly where it is, as the general bands,
  with no data moved and nothing lost. A named set always starts at a cost of 0 and is never empty; only the general bands may
  be empty (decision 5's plain "above cost").
- **A set is attached** to item categories (`retail_profit_band_set_categories`) and to price lists
  (`retail_profit_band_set_price_lists`), each category and each list in at most one set. A sale line priced from a price list
  (the item has a price on that list) uses that list's set, whatever its category; any other line, including a line on a list
  sale that falls back to the item's own selling price, uses the set of its item's category, else the general bands (the
  decision of 12 Dec 2026 on pull request #1067, reversible, being confirmed with the owner). `bms_retail_profit_band_set(product, price_list)` resolves the set and the three argument
  `bms_retail_profit_floor(cost, product, price_list)` reads its bands (since V200 both ask forms that take a category, for an item not saved yet, ADR-243 decision 12); every caller reads the three argument form: the sale
  rule and the offline clash (`SalesService.priceLines`, with the list each line's price came from), the live check (which
  takes the list the line's price came from, and passes it over when that list has no price for the item) and the price list `below_cost` flag (each item judged with its own list). The one argument
  form reads the general bands only, so a server on the previous release keeps its old meaning until the swap. A resolved set
  with no band at or below the cost falls back to the general bands, never to "strictly above cost". The live check passes
  over a price list while price lists are off or the list is switched off, as the sale does.
- **One screen, one version, one audit entry.** The sets and their attachments are edited on the same Retail settings block as
  the general bands, under `retail.price.edit` (the owner's), saved in the same `PUT /retail/settings/profit-bands` under the
  same `If-Match` version of `retail_profit_band_settings` and audited in the same `retail.profit_bands.changed` entry with the
  sets before and after. A save that leaves `sets` out leaves the sets alone, so a screen of the previous release still saves
  the general bands. Each band shows the cost it runs to, derived and never stored: the next band's start less one, the last
  band "and above".
- **The words of a refusal follow the rule that applied.** With no band, the old words stand ("it must be above the buying
  price"). Under a band they never say that: a caller who may read cost (`retail.profit.read` at the branch) is told the lowest
  price allowed in the unit sold ("The lowest price allowed is UGX 5,500"), anyone else only that the price is below the minimum
  profit set by the owner, because the floor less the band is the cost. The live check answers `rule` (`minimum_profit` or
  `above_cost`) to everyone and `lowest_price_minor` only to a cost reader whose price failed; the offline clash says minimum
  profit and never a figure. The confirm of a `retail.price.below_cost` holder says "Sell below the minimum profit anyway".

**Better:** one floor per kind of goods and per way of selling, still resolved in one SQL function every caller shares; the
bands screen reads like the owner's own list; no refusal blames the buying price when the rule was a minimum profit.

**Worse:** three more tables; a category in two sets or a list in two sets has to be refused by the screen and the server;
the live check's answer now differs by permission (a cost reader sees one more field).

**Watch for:** a new caller of the floor must pass the product and the price list, or it silently judges by the general
bands; `bms_retail_profit_band_set` stays the only place the precedence (list, then category, then general) is written down.
Migration V163 takes the next free Flyway number at merge time.

### Follow-up: the live check judges a line as the sale would (2026-12-13, issue #1073)

The re-review of #1067 found two ways the live check could answer for a band set the sale would not use. The check now passes
over a price list the caller may not price from, as the sale refuses it: it takes the buyer (`customer_id`) and uses a list only
when the caller holds `retail.pricelist.use` at the branch or the list is the buyer's own or group's list (`SalesPricing.usable`,
the same rule as `SalesPricing.choose`). And it takes the day the line is priced at (`sale_date`, default today, never in the
future), so Edit this sale, which reprices at the sale's own date, checks the list price in force on that date rather than today.
The Sell screen holds the check while a re-price is in flight. No change to the rule itself, the precedence or the words.

## Amendment (2026-12-31, issue #1787): a price in a price list is the owner's decision, and the least staff may sell at

**Context.** The minimum profit stops a seller from bargaining a retail price down too far. A price the owner typed in a price list was
never bargained: it is already the owner's decision. Yet a list with no set of its own fell through to the category's set or the general
bands, so an owner who wanted wholesale with less profit was refused their own price. The way out was a set with a minimum profit of 0
attached to the list, about twelve phone screens away, and then anyone who may change a price at the sale could go down to the buying price.

**Decision.** For a line priced from a price list that has no band set of its own:

- **The bands do not apply.** The owner may set any price at or above the buying price. The price equal to the cost is allowed, in the list,
  while it is typed and at the sale. `bms_retail_profit_floor_in` answers the cost for such a list (V205), so every reader of the floor agrees.
- **Staff may not sell below the price in the list.** Someone who may type another price (`retail.price.override`) may go above it, not below.
  Whoever sets prices (`retail.price.edit`) may go down to the buying price; `retail.price.below_cost` is unchanged. The answer to
  "may this person go below it" is in one method, `SalesPricing.mayGoBelowListPrice`.
- **The price in the list is the one that applies to the line:** the quantity break for this quantity; for a package with no price of its own the
  one that follows from the single unit (ADR-246); from the list chosen, else the customer's own, else that of the customer's group.
- **Leaving the list off the sale does not go round it.** A price staff type on a line that is not priced from a list is held to the retail
  rule and to the lowest price the owner's lists have for that item, unit, quantity and day, whichever is higher (rule `owner_price`). This narrows the
  decision of 12 Dec 2026 on #1067, for typed prices only: an item the list has no price for, and a package held at its own lower retail price, are
  still sold by the retail rule. The item's own selling price always passes this limit, also where it is under the wholesale price, so the limit
  is never above it. Whoever holds `retail.price.edit` or `retail.price.below_cost` is not held to it, and keeps the retail rule or none.
- **Another unit or a smaller quantity is no way round it either.** Where a list has no price for the line itself, it still says what the goods may go
  for: its smallest break above the quantity, of the unit sold and then of the piece; else the package's price divided by its size, for as many packages as the
  line holds, and the lowest of them when it prices several. A share is rounded down, so a fair price is never refused for its rounding. This counts for a
  sale without the list and for one from a list that fell back to the item's own price (`SalesPricing.comesTo`).
- **On a line priced from a list the price in it stands**, also where the item's own selling price is lower: whoever sells at the item's own price takes the
  list off.
- **Which lists count off the list:** those switched on, with no set of their own. A list with a set is judged by that set, so its prices say
  nothing about the least. A list given to a customer or to a group holds a price for them, and a special price must not
  lower the limit for everybody: it counts only for an item that no list of an earlier step prices (issue #1789, below). Then it does count, since a walk-in should not be sold below the
  best price a chosen buyer gets, and since many shops keep their one wholesale list on a group. The list named Wholesale is for everybody
  whoever else has it, so giving it to one customer does not switch the limit off.
- **An edit of a sale:** a line left as it was is not judged, so how a sale was paid can always be put right. A line whose quantity changed is
  judged as a new one, but a price the owner had for the new quantity on the day of the sale stands: in the list (off a list, in any that
  counts), or the item's own. Any other price is held to the rules of a new one, but by the buying price saved on the line or today's, whichever allows it (issue #1790, below).
- **A price that is kept is enough when the buying price it was given at or today's allows it; a price typed anew is judged by today's** (issues #1790, #1804). A cost that
  rose since the sale says nothing about a price that was enough on its day, and a price that would pass if typed today does no harm when it is kept, so
  putting the quantity right is refused for neither. With bands whose minimum profit falls as the buying price rises, the lower buying price can ask for the
  higher price, so both are tried. When neither allows it, the refusal names the lower limit. The minimum profit is the one set today, whatever it was at the sale. The limit of the owner's lists stays. Each correction saves the average of its own day, so on a sale that was corrected before, the
  buying price is that of the first sale from which the line has kept its price (`SalesRepository.soldLines`). A line saved with a buying price of 0
  had none and is judged by today's. The quantity of a kept price has no upper limit: one piece sold long ago can be corrected to many at that price,
  which needs `retail.sale.void` and is in the audit log. The live check gets the sale and the line, and reads the buying price itself.
- **A list with its own set works as before**, for staff and owner alike. A set whose every amount is 0 is no set on a price list (issue #1789, below).
- **One rule, every caller.** `SalesPricing.hold` judges the sale, the live check, a sale made with no network, a quotation, an order and an edit. The
  check of a price while it is typed, the mark in the list and Where money is leaking read the same floor function with the list. Prices to
  check looks at the item's own selling price, so it does not change.
- **The words.** To staff: "The lowest price allowed is UGX X, the price in Wholesale." That figure is on the line already, so it goes to anyone.
  Off the list the figure goes only to someone who may use or manage price lists, or
  when it is the item's own selling price; anyone else reads "below the lowest price the owner allows". The buying price is still named only with
  `retail.profit.read`. The live check answers `list_price`, `owner_price` or `at_cost` as `rule`.
- **Nothing to switch.** One quiet line under the wholesale prices says "Staff cannot sell below these prices." In Retail settings the bands
  are folded rows, with one line that price lists are not held to them.

**A price in the list below today's cost** (the cost rose, or the owner set it so) is not a price staff may use: the line is held to the cost, as
before. A package worked out from a single price at the cost can round to a little less than the cost of its pieces; it stands. **A sale made with
no network** at a price the phone had saved is held to the cost only, since the owner may have raised the price meanwhile; one typed below the
list's price is marked for the owner. What it would have come to at the owner's price is kept with the mark (`least_total_minor`, never a figure of the
cost), and Where money is leaking counts the difference by itself, not made good by other sales of the item. Such a sale is marked only when its price was too
low at its own moment as well (issue #1790): by the owner's prices as they were then (one changed later that day as before the change, one first set later not at all, also in a list with a set of its own, issue #1804), the item's own price then, and the branch's average buying
price then, which is worked out from the stock movements up to that moment (a landed cost or a price credit since the last movement out is not in it). It is marked by the lower of the limits of then and now, and that is the figure kept
with the mark. A price set on a phone with no network counts from the time on that phone; once it has ended, only from when it reached the server, since its
row no longer says more, so such a sale can go without a mark but never gets a wrong one.
**A list whose only prices are for packages that are switched off** still limits the piece by their share, since the owner's price is still in the list; any
price in use, in any list that counts, goes before it.

**Other ways.** *A switch on the item and in Retail settings that puts the list in a set of zero* was built first and dropped: it asks the owner to
switch off a rule they should never meet, and leaves staff free to go down to the cost. *A flag on the price list* is a second rule beside its set.
*Holding everyone to the list price* would stop the owner from agreeing a price at the counter.

**Better:** the owner types a price and it holds; staff cannot bargain it down; no setting to find.

**Worse:** a shop whose staff bargained below a list price now has to have the owner do it, or change the list. The retail bands no longer warn
of a list price with a thin profit.

**What #1789 settled (31 Dec 2026, migration V207).** Each is the default an owner would expect, with nothing to switch:

- **A set of 0 on a price list is no set.** Before this amendment it was the way to sell from a list at a small profit. The buying price is the floor either way, so
  the only difference was that staff could go below the price the owner typed. Now they cannot. Like any list without a set, it also counts for sales without a list: where it is the cheapest of its step, its
  price is the limit there, which can be lower than before. One amount above 0 in the set, and the set decides. On a category a set of 0 stays
  what it is: it takes the category out of the general bands. An owner who does want staff to bargain from such a list down to the buying price gives them
  `retail.price.edit`, or puts a set of 1 on it.
- **The limit off a list goes by four steps**, and of the lists that price the item only those of the first step found count: 0, never given to anybody, or named
  Wholesale; 1, given before, and no customer and no group that is on has it now; 2, of a group that is on; 3, of a customer. So a main list under another name that a
  group buys at goes before a special list of one customer. Among lists of one step the lower price is the limit, also with two lists of two groups. The steps never give a lower limit than before, because
  they come last: first the lists nobody has (steps 0 and 1), or without any the others (2 and 3), as before; then a price for a switched-off package is left out where those have
  a price in use, as before; and only then the first step that is left with a price for the line. `ListsThatCountTest` holds this against the old rule over many made-up lists.
- **A special list stays special.** The server remembers that a list was given (`retail_price_lists.given_at`), so switching a group off or moving the last customer
  off its list does not make a special price the limit for everybody where a list that was never given prices the item. V207 marks the lists given before from the audit log. A main list that one customer once had
  is in step 1 too: it stops counting off the list only where a list that was never given prices the item, and staff choose it on the sale as before.
  A mark "for everybody" on the list was the other way, and is one more setting to know about.
- **An earlier `sale_date` is no way to an older price.** A new sale dated before today is held, for whoever may not set prices, to the limits of that day and of today.
  Asking for `retail.entry.backdate` was the other way, but a sale has never asked for it (ADR-120 decision 7), and who may date a sale is another question than what it may cost. No screen
  sends such a date. A correction keeps the day and the prices of its sale; a sale made with no network keeps its own rule.
- **The buying price can still be felt out**, and this is accepted. A price that is refused at the buying price and taken one shilling above it says what it is, on the
  live check and on the sale itself, as it did before there were lists. Hiding it would mean refusing good sales or not saying why. The limit on the number of checks keeps the server quick and is no protection: halving finds a price in
  some 20 tries. Every answer keeps the figure for whoever may see it.
- **An app older than the server** says "The selling price is too low." of a rule it does not know, and nothing about the buying price.

**Watch for:** yes or no while typing tells a seller in a few tries where the limit is, also of a list they may not open; the rate limit does not stop that. Where money is leaking does not know the moment of a late sale (FR-RET-153), so it can count one
that has no mark. A new caller that judges a sale price asks `SalesPricing.hold`, not the floor alone, or staff can go below the list. V205 replaces
two functions, adds one empty column and moves no data; during a release swap the server of before reads the new floor, so for those minutes anyone who may type a price
can go down to the cost on such a list. Going back to the release before does the same until the two functions of V200 are put back. A list that is
switched off before a sale made offline arrives no longer prices it, so that sale is judged by the retail bands.
