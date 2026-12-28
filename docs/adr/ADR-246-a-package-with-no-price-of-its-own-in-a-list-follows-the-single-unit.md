# ADR-246: A package with no price of its own in a price list follows the price of the single unit

## Status: Accepted

Issue #1621. Amends ADR-033 (price lists, decision "an item prices one unit" of issue #195) and ADR-243 (decisions 1, 8 and 13, and what a
unit left empty says). Builds on ADR-099 (a package's own selling price). No migration, no new route and no
new permission. The answer of `POST /retail/prices/resolve` gains two fields.

## Context

A price in a list is for one unit. A roll with no price of its own was sold at its retail price, also when its loose metres had a wholesale
price. So a wholesale buyer paid more for a whole roll than for the same metres loose. Since #1613 the form said so while the price was
typed, which left the owner to work the figure out and type it for every package, and to do it again at each change. On a strict list the
roll could not be sold at all.

## Decision

1. **A package follows the single unit.** In every price list, a package (a pack of the item, with its known size) that has no price of its own
   that applies costs the list's price for the single unit times its size. It never costs more than its own retail price: a list is there to
   give a better price, and a roll already sold cheaper than its metres stays so. A selling price of 0 means that nobody has set one yet (ADR-126,
   ADR-171), so it holds nothing down: such a package costs what follows from the single unit, never 0.
2. **A price typed for the package always wins,** also when it is higher than that, or higher than retail. The owner typed it. One that counts
   only from 5 rolls, or from a later day, applies from there; until then the package follows the single unit.
3. **A strict list sells such a package.** It refuses what it has no price for, and now it has one. An item with no price at all in the list is
   refused as before, and so is a single unit when only the package is priced: nothing is divided.
4. **A package counts as the units it holds** when the single unit's price from a quantity is looked up: one roll of 100 takes the price from
   100 metres. Only a package with no price of its own that applies is counted this way. Quantities are counted per line as they always were:
   one roll and 20 loose metres on two lines are not added together, and a price of the package's own from 5 rolls still counts rolls.
5. **Whole currency units, half up, once for one package.** The worked-out price is rounded first and then multiplied by the packages sold, as a
   retail price worked out from the size is (`Quantities.packPrice`). The phone has the same rule in whole numbers (`packPriceFromPiece`).
6. **Minimum profit and the price above cost judge it like any other price of the list,** with the list's own minimum when it has one. A package
   held at its retail price by decision 1 is sold at a retail price, so the minimum of its category or the general one judges it.
7. **The line says how the price is made.** Sell shows "Wholesale: 100 x UGX 4,400" under the item, because that price stands nowhere in the
   list. The answer has `piece_price_minor` and `pieces` for it, also
   when the package is held at its own retail price (`price_source` retail), so Sell then says that this price is the lower one and not that the list has none. The wholesale fields say the same under a package left empty, and End says it
   before a price is ended.
8. **The sale keeps the price, the list and "from any quantity".** The quantity that chose the single unit's price is a number of metres, and
   `break_min_qty` of a line is one of packages, so it is not written there. Nothing else is stored: the size of the package is on the line
   already. A sale made never changes, and a return or a void uses the price on its line.
9. **A sale made with no network is recorded as charged, by the rules of ADR-243 decision 8.** A phone with the version before this one charges
   the retail price, and the sale says that the price is another one now (`price_changed`). A price that followed from an earlier price of the
   single unit reads the same. The size a package had before is kept nowhere, so a price by an old size reads as a typed one
   (`price_typed`), as a retail price by an old size does today.
10. **A customer order is saved at this price, and its form does not show it yet (issue #1654).** New order and Change the items still show the
   retail price, while the server saves a line with no typed price at the price of the customer's list. It was so for single units before this
   change, and it is now so for a package that follows the single unit too. #1654 makes the form ask the server, as Sell and New quotation do.
11. **The rule has one set of cases,** `fixtures/retail/package-follows-piece-1621.json`, read by the server's test and by the phone's.
12. **Owners are told by What is new (ADR-244), not asked beforehand.** Few shops have list prices yet, and the new price is not higher than
   the retail price they were charged. Only a package not priced yet gets a higher one: it was sold at 0 unless a price was typed, and now costs
   what follows from the single unit.

*A price written for every package when the single unit's is saved was the other way.* It needs no rule at the sale, but nobody could tell it
from a typed one, and it would go stale at the next change of the price or of the size.

**To go back:** revert the change. There is no migration and no row to put right: the prices in the lists are as the owners typed them, and the
sales made meanwhile keep their price and name the list. A phone that still has the version with the rule then charges the lower price while
offline, and its sale is recorded as charged and marked `price_typed`.

## Consequences

**Better:** a wholesale buyer pays more for the roll than for its metres only where the owner typed such a price; one typed price is enough for an item with several packages; a
changed size or price needs no second step; a strict list sells the package of what it prices.

**Worse:** the price of a package may come from a row for another unit, so reading the list alone does not show it: each screen that shows such a
price has to say how it is made. A phone reads the same lists with the older rule until it has the new version. The order form shows
another price than the one saved until #1654 is done.

**Watch for:** an owner who left a package empty on purpose so that it sells at retail has to type its price now. A worked-out price is not marked in
the list as too low; the mark on the single unit says it, and the sale judges it. With a size that is not whole, rounding can put a package
just under the minimum profit when the single unit is exactly on it. A new reader of list prices must follow this rule: use
`SalesPricing.decide` on the server and `resolvedHere` on the phone, never the rows alone.
