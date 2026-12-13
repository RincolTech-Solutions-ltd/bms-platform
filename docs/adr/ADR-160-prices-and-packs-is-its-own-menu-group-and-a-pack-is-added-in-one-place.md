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
   (the `priceLists` or `customerGroups` screen) and Cartons and boxes (while the `units` capability is on). Each row has one
   muted line under its label that says what it is for: "Lower prices for wholesale buyers" and "How many pieces are in a box"
   (`PRICES_AND_PACKS` in `retail/permissions.ts`, the one source). The line is the link's description, so a screen reader
   reads the label as the name and the line after it. The More page shows the same line as the row's meta. Wholesale keeps
   Credit to shops, Quotations, Invoices and delivery notes and Purchase orders, and is left out when none is open. The
   Retail page has the same Prices and packs heading, with the same two rows and lines, before its Wholesale heading.
2. **Cartons and boxes opens Items with a line.** The row opens Items with `packs=yes`; while that is in the address the list
   starts with "Tap an item to add its carton or box." A separate packs screen was not built: the line is the smaller change
   and the place a pack is set up stays the item.
3. **One way to add a pack on the item page: the ladder's add.** The Add a pack form is removed. The ladder's add is worded Add
   a bigger package while the item has no package, and Add another pack (picker The new pack, question Does it come in another
   pack?) once it has one, since it then also adds a pack beside the others. It asks, besides the pack and how many it holds:
   It holds (Holds boxes, the biggest package, or Holds pieces, the single unit, for a pack beside the others such as a box of 6
   next to a box of 25; a unit with a fixed count, a dozen, starts at the single unit, as the old form sent it), Used for (Both, Buying, Selling, starting at the unit's usual one,
   ADR-099 and ADR-100) and, for someone who may change prices, the selling price of one, with the piece price times the size
   suggested and the below buying price warning. A pack of the single unit may hold 1, or a size with a part (12.5 kilograms),
   and is then sent as a `factor`, as the form did; every other pack is sent with `holds_unit_id` and `holds_qty` (ADR-107).
   The usual size and Used for a unit fills in make way for the next unit's, but never what the owner typed (review of #628).
   The pack table with Change stays for changing a pack. The pack section stops Enter in its fields, since it sits inside the
   item form and the Go key of a phone would otherwise save the item.
4. **The unit hint only when the item has no such pack.** `chosenUnitHint` takes the item and the chosen unit and says nothing
   when the item has an active pack of that unit. On past purchases `unitHint` says nothing on a line that names its pack
   (`unit_id`): the server saves a line only in a pack that is set up, so such a line is never a mistake of unit.

## Consequences

**Better:** price lists and packs are no longer read as two wholesale features, and a shop of shops only no longer sees a
Wholesale group at all; the packs entry says where packs are set up; one set of words adds a pack, with nothing the old form
did lost; neither Buy stock nor past purchases doubt a box that is set up.

**Worse:** the menu has one more group heading for a wholesaler, and the two rows with a line are taller than the others. The
`capability-wholesale` tour is at version 2, so an administrator with price lists on sees it once more.

**Watch for:** a new wholesale tool still joins the Wholesale group and `WHOLESALE_SCREENS` (ADR-092 decision 4); a new row of
Prices and packs, or a change of its words, goes through `PRICES_AND_PACKS` so the menu, More and the Retail page agree. The
Buy stock hint can now only show on a line entered again whose pack has since been switched off.
