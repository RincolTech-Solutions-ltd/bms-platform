# ADR-149: Add an item right under the last line opens the same item picker

## Status

Accepted (issue #1048, the HATS owner's request of 7 Dec 2026: "kindly put an icon for adding an item just below the last item
you have added on the list ... Just imagine if you have a list of over 5 to 20 items"). Builds on ADR-135 (the item picker opens
full screen on a phone), ADR-136 (the phone item picker holds the whole list) and ADR-138 (one picker for data lists). No
migration, no endpoint, no permission, no API change. Requirement FR-RET-109.

## Context

Sell, Buy stock and every other screen that builds a list of items have the item search at the top and the lines under it. Each
line has Remove, but nothing to add the next item: after five lines the search is off the top of a phone's screen, and the seller
scrolls back up for every item, then down again to type its quantity. The owner compared it with a paper list, where the next line
is written under the last one.

Three ways were weighed:

- **Move the search under the lines.** The start of an empty list would be at the bottom of the form, under the empty state, and
  every help article, tour step and test that finds it at the top would change. Refused; the issue asks that the search stay.
- **A second, small search under the lines.** Two item pickers on one screen, each with its own list, own read of the items and
  own scan handling, is the second picker path ADR-138 forbids, and the two would drift.
- **A button under the last line that opens the screen's own picker.** Chosen: one picker, two ways in.

## Decision

1. **One shared button.** `AddItemBelow` (`frontend/src/app/ui/ItemCombobox.tsx`) draws "Add an item" with a plus icon, a 48px
   target, full width on a phone and as wide as its words on a laptop, right after the last line. It is drawn on every screen with
   an item search above its lines: Sell, Buy stock, Count stock (under Counted items), Move stock, Damaged or used items, New
   order, an order's Change the items, New quotation, Barcode labels, Purchase order, and Receive goods without an order. Sale
   edit and Returns have no item search (their lines come from the sale), and the pickers that choose one item (scan assign, a
   price list's item, sizes) build no list, so they have none.
2. **No lines, no button.** With no lines the search at the top is the start, so nothing is drawn.
3. **The same picker, not a second one.** The button calls `openItemPicker(id)`, which opens the screen's existing `ItemCombobox`
   by its id (a `data-item-picker` mark on its button). The list, the offline copy (ADR-067, ADR-136), the server read, the
   not-found offers and the screen's own `onAdd` (duplicate checks, stock checks, the toast and the flash) are the ones the
   search uses; the scan box is unchanged. On a phone it is the full screen picker of ADR-135, with its history step, the keyboard
   handling and Back. On a wider screen the search box stays as it was, and the button opens the same picker as the card of a
   value picker (ADR-138, issue #1008), so the page does not scroll back up to the box.
4. **Where the cursor goes.** A pick that adds a line scrolls that line into view with the cursor in its quantity box (each screen
   names the box of a line; an item kept in packs takes its packs first). Count stock already moves the cursor to the picked
   item's count and keeps doing so. A pick that adds no line (an item already on the sale, which says so) or Back leaves the cursor
   on the button without scrolling, so the page stays where it was.
5. **Drafts and offline.** The button adds lines through the screen's own state, so a form kept on the phone (ADR-137 and the
   drafts of each screen) keeps them as before, and offline Sell opens its offline picker, which carries the same id.
6. **Layout guard.** `layout/add-item-below.layout.test.ts` opens a sale of 20 lines at 360 and 412px: the button is under the
   last line and before the payment, 48px, inside the screen with no sideways scroll; a pick adds the 21st line in view with the
   cursor in its quantity and the page never goes back up; Back leaves the page where it was.

## Consequences

**Better:** a list of 20 items is built without scrolling back up; one picker means one list, one offline path and one place to fix.

**Worse:** "Add an item" also names the Items screen's button that makes a new catalogue item; the two never share a screen. On a laptop the picker opened from the button is a card, while the one at
the top is a box with a list under it.

**Watch for:** a new screen with an item search above its lines must draw `AddItemBelow` with its picker's id and its quantity box;
a screen whose add is asynchronous (a line that arrives after a read) gets the button but not the cursor move, since the line is
not there when the picker closes.
