# ADR-149: Add an item right under the last line opens the same item picker

## Status

Accepted (issue #1048, the pilot shop's owner's request of 7 Dec 2026: "kindly put an icon for adding an item just below the last item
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
   value picker (ADR-138, issue #1008), so the page does not scroll back up to the box. The card starts empty and types into the
   screen's one search, so while it is open the box at the top is drawn still, with the words it held and no list, and it gets
   them back when the card closes (review of #1050). A picker that is not on the page (an id that drifted) is never a dead button:
   the search at the top is scrolled to and focused instead, with a warning in development.
4. **Where the cursor goes.** A pick that adds a line scrolls that line into view with the cursor in its quantity box (each screen
   names the box of a line; an item kept in packs takes its packs first). The line is found by the keys of the lines before and
   after the pick, never taken to be the last one, so a screen that sorts or merges its lines still focuses the right box. The
   add, the close and the focus run inside the tap (`flushSync`), as iOS opens the keyboard only for a focus made during a tap,
   and when the keyboard then shrinks what can be seen the box is scrolled into view again. Count stock already moves the cursor to the picked
   item's count and keeps doing so. A pick that adds no line (an item already on the sale, which says so) or Back leaves the cursor
   on the button without scrolling, so the page stays where it was.
5. **Drafts and offline.** The button adds lines through the screen's own state, so a form kept on the phone (ADR-137 and the
   drafts of each screen) keeps them as before, and offline Sell opens its offline picker, which carries the same id.
6. **Layout guard.** `layout/add-item-below.layout.test.ts` opens the real Record a sale and Buy stock forms at 360 and 412px and
   puts 20 lines on each through the picker and the button: the button is under the last line and before the payment, 48px,
   inside the screen with no sideways scroll; a pick adds the 21st line in view with the cursor in its quantity, still in view
   when the keyboard takes half the screen, and the page never goes back up; Back leaves the page where it was. The last line and
   the button are read in one frame, as the 20th line lands and again once the form is still, and the button must not move.
   On Buy stock three more lines (a stock read that fails, one with no stock rows, and a long unit word with a large stock whose
   hint wraps at 360px) keep the height they had when they landed, each hint two lines high.
7. **Nothing under the last line jumps.** A Buy stock line says each branch's stock ("In stock now ...", issue #967) once the
   item's stock is read, a moment after the line is drawn. Where the person reads stock, that hint is a block two lines high
   (`.stock-hint`, `min-height: 2lh`) from the first draw: held empty while the stock is read, and when none comes (no stock rows,
   a failed read). So the card does not grow and push Add an item down under the person's thumb (about 58px with two branches,
   found by the layout guard on CI after PR #1046; 42px more when a long unit word and a large stock wrap the hint at 360px), nor
   shrink back when no stock comes. Two lines is a little taller than a one-line hint needs; a still button is worth that.

## Consequences

**Better:** a list of 20 items is built without scrolling back up; one picker means one list, one offline path and one place to fix.

**Worse:** "Add an item" also names the Items screen's button that makes a new catalogue item; the two never share a screen. On a laptop the picker opened from the button is a card, while the one at
the top is a box with a list under it.

**Watch for:** a new screen with an item search above its lines must draw `AddItemBelow` with its picker's id, the keys of its
lines and its quantity box; a screen whose add is asynchronous (a line that arrives after a read) gets the button but not the
cursor move, since the line is not there when the picker closes. The keyboard opening on iOS for that focus is not proven by a
test: the layout guard runs Chromium, and no real iPhone was available. A stock hint longer than two lines (a
very long unit word with the amount the person may read) would still grow its line; none of the guarded cases does. The button is also never opened onto a picker the screen switched off (`disabled`): the search at
the top is offered instead.
