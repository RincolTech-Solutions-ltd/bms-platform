# ADR-160: Prices and packs is its own menu group, and a pack is added in one place

## Status

Accepted (issue #1080, found while recording the cartons and boxes walkthrough for the pilot tenant on 13 Dec 2026, phone at
412px). Amends ADR-092 decision 4 (the Wholesale group of the menu and the Wholesale heading of the Retail page) and builds on
ADR-107 decision 8 (the item page's ladder adds the next level up). Frontend only: no migration, no API change, no permission
added.

## Context

An owner and the dev lead both found packs and price lists confusing at the same time, for four reasons.

1. The menu's Wholesale group held Price lists and "Cartons, boxes and other packs" among the wholesale tools, so owners took
   them for two wholesale features. Packs are on for every retail business since issue #630, so nearly every shop saw a
   Wholesale group holding packs alone, though it sells nothing wholesale.
2. The packs entry opened the plain Items list. Nothing there said that a carton or box is set up inside each item.
3. The item page had two controls that add a pack: the ladder's Add a bigger package (ADR-107) and, under the pack table, the
   older Add a pack form (issue #194, ADR-099). They asked different questions in different words.
4. Buy stock said "Entered in boxes but this item is kept in pieces?" on every line bought by a box, even a box set up
   correctly, because a pack chosen on Buy stock is always one the item has.

## Decision

1. **A Prices and packs group.** The menu has a group Prices and packs, after Money and before Wholesale, holding Price lists
   (the `priceLists` or `customerGroups` screen) and Cartons and boxes (while the `units` capability is on and the person holds
   `retail.catalogue.manage`, `mayAddPacks`, the same gate as the item's pack section, so a stock clerk is never sent to add a
   pack they cannot add; review of #1082). Each row has one
   muted line under its label that says what it is for: "Lower prices for wholesale buyers" and "Pieces, kg or metres in
   each pack" (`PRICES_AND_PACKS` in `retail/permissions.ts`, the one source). Issue #1083: the packs line names pieces, kg and
   metres, so it reads true for a shop selling by weight, length or the roll; the first wording, "How many pieces are in a box",
   did not. Issue #1085: the line is shortened from "How many pieces, kg or metres are in a pack" so it keeps to one line in the
   drawer at 412px. The line is the link's description, so a screen reader
   reads the label as the name and the line after it. The More page shows the same line as the row's meta. Wholesale keeps
   Credit to shops, Quotations, Invoices and delivery notes and Purchase orders, and is left out when none is open. The
   Retail page has the same Prices and packs heading, with the same two rows and lines, before its Wholesale heading. The
   short Price lists line is only these rows': the screen list (`SCREENS`), and with it feature search, keeps the full "Different
   prices for different customers, with quantity discounts" (issue #1083), so a search for a quantity discount or a customer price
   still finds it.
2. **Cartons and boxes opens Items with a line.** The row opens Items with `packs=yes`; while that is in the address the list
   starts with the shared Hint "Tap an item to add its carton or box.", for someone `mayAddPacks` lets add one. Feature search lists Cartons and boxes as its own entry beside Items, with the menu's line,
   opening Items with `packs=yes` too (issue #1083: an entry is one page and its search, so the two are not merged by their path).
   A separate packs screen was not built: the line is the smaller change
   and the place a pack is set up stays the item.
3. **One way to add a pack on the item page: the ladder's Add a bigger package.** The Add a pack form is removed. The ladder's
   add asks, besides the package and how many it holds: It holds (the biggest package, or the single unit for a pack beside the
   others, such as a box of 6 next to a box of 25), Used for (Both, Buying, Selling, starting at the unit's usual one,
   ADR-099 and ADR-100) and, for someone who may change prices, the selling price of one, with the piece price times the size
   suggested and the below buying price warning. A pack of the single unit may hold 1, or a size with a part (12.5 kilograms),
   and is then sent as a `factor`, as the form did; every other pack is sent with `holds_unit_id` and `holds_qty` (ADR-107).
   The usual size and Used for a unit fills in make way for the next unit's, but never what the owner typed (review of #628).
   The pack table with Change stays for changing a pack. Review of #1082: once the item has a package the add is worded for
   any pack ("Does it come in another pack?", **Add a carton, box or other pack**, **The pack**), since it now adds packs
   beside the others too; before that it still says Add a bigger package. A unit with a fixed count (a dozen) switches It holds
   to the single unit, so a dozen is 12 pieces, as the old form sent it, never 12 of the biggest package. Issue #1083: any
   other unit puts It holds back to the biggest package, and a size the app filled in from a unit's usual pack follows It holds
   (a usual pack may be counted in any unit, and its size is filled in only while It holds names that same unit, such as a sack
   of 50 pieces while It holds is the single unit, and taken away again for another; a usual pack counted in a unit It holds
   cannot name, such as a box between the single unit and the biggest package, is never filled in),
   while a size the owner typed stays. Issue #1085: a unit whose usual pack is counted in the single unit switches It holds to
   the single unit when it is chosen, so its usual size shows at once, as the old form showed it. The pack section keeps Enter in a field from submitting the item form around it, so a
   phone's Go key in a pack field neither adds the pack nor saves the item; Enter on one of its buttons still presses it (issue
   #1083). The feature has one name in the screens, Cartons and boxes (`WORDS.packs`, the item's section, the menu, the
   Retail page, the Retail settings switch, feature search and, since issue #1083, the cartons tour, kept at version 3 so a wording change does not show it again to owners who finished it; since issue #1085 its Add the packs step points at the Retail page's Cartons and boxes row and names the menu's, instead of Catalogue then Items).
4. **The Buy stock hint only when the item has no such pack.** `chosenUnitHint` takes the item and the chosen unit and says
   nothing when the item has an active pack of that unit. A unit is chosen on Buy stock only from the item's active buying
   packs, so the hint can still show in one case: a purchase entered again (Correct, then Enter it again) whose line keeps a box
   that has been switched off since. The past purchases card has no hint (issue #1083): the server names a saved line's unit
   only through the pack it was bought by (`unit_id`, joined to `retail_units`), and takes only an active pack, so every saved
   line in another unit was bought by a pack that was set up, and a line in another unit with no pack named cannot come back.

## Consequences

**Better:** price lists and packs are no longer read as two wholesale features, and a shop of shops only no longer sees a
Wholesale group at all; the packs entry says where packs are set up; one set of words adds a pack, with nothing the old form
did lost; Buy stock no longer doubts a box that is set up.

**Worse:** the menu has one more group heading for a wholesaler, and the two rows with a line are taller than the others. The
`capability-wholesale` tour is at version 2, so an administrator with price lists on sees it once more.

**Watch for:** a new wholesale tool still joins the Wholesale group and `WHOLESALE_SCREENS` (ADR-092 decision 4); a new row of
Prices and packs, or a change of its words, goes through `PRICES_AND_PACKS` so the menu, More and the Retail page agree, and any
entry that leads to adding a pack is gated by `mayAddPacks`.
