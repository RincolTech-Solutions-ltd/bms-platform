# ADR-135: The item picker opens full screen on a phone

## Status

Accepted (issue #996, owner request of 2 Dec 2026 with phone screenshots, clarified by the product owner the same day). Amends
the item picker of issue #534 (FR-UXN-07). No migration, no endpoint, no permission. Amended by ADR-156 (issue #1068): the name
and code are never cut; they wrap onto as many lines as they need and the row grows to fit (decision 3).

## Context

On a phone the Record a sale screen shows the staff bar, the title and a label above the item search, so the box sits in the
middle of the screen and the list under it shows two or three rows. The owner compared it with AppSheet, where a tap on the item
field opens a list that uses the whole screen.

## Decision

1. **One shared picker, full screen on a phone.** `ItemCombobox` takes `fullScreen`. Under 720px a tap on the box (drawn as a
   button, "Find an item") opens a screen over the whole page: a 48px Back button and the search box fixed at the very top, the
   list under them taking every remaining pixel and scrolling inside itself. On a wider screen the box and its list under it stay
   as they were. Every place an item is picked sets `fullScreen`: `ProductPicker` (sale, purchase and goods received, usage and
   damage, transfer, orders, quotations, labels, price lists, scan assign), Count stock, the sizes join and the offline sale picker.
   The feature search of the staff bar is not an item picker and keeps its sheet.
2. **Results load as the seller types** (the 250 ms search of `useLiveSearch`, unchanged); the full screen lists up to 50.
3. **A row is short and plain:** the name and code on one line (cut with an ellipsis), then the price, the stock and a short badge,
   Out or Low, as words with a tint, never colour alone. No photo, no Add word: the whole row is the 48px target.
4. **Picking closes the screen and adds the item once**, through the same `onAdd` as before, so quantities, stock checks, the
   barcode scan and the busy flows are the screens' own and unchanged. Back and Escape close
   without adding. The search is emptied on close and the cursor goes back to the button that opened the picker, unless the add
   moved it on (a new line's quantity, a dialog). A key typed on that button (a keyboard or a wedge scanner) opens the screen with
   that key in the box, so the next item is typed straight away. A barcode is read by the Scan box, which is unchanged. (Since issue #1407 the
   scan button of a form that scans stands inside the end of this button on a phone: ADR-070 decision 11.)
5. **The keyboard.** Chrome Android 108 and later, and iOS Safari, resize only the visual viewport for the keyboard, so `100dvh`
   does not shrink. The viewport meta stays as it was (the tab bar relies on no `interactive-widget`), and the screen sets its own height
   and offset from `window.visualViewport` (resize and scroll), so the list ends above the keyboard in both. While the screen is
   open the page behind does not scroll, and the phone's Back gesture closes the screen (a history step is pushed and taken off
   again), not the page.
6. **Inside a Sheet.** The screen is drawn in the nearest `[role=dialog]` the button stands in, else in the page, so a Radix modal
   does not treat a tap or focus on it as outside. The Sheet leaves an Escape typed in the screen to the screen, which closes
   only the picker. No item picker sits in a Sheet today; the rule keeps one from breaking when it does.
7. **The sizes join keeps its box in the page.** Joining sizes ticks several items, so its tick picker is not full screen; the
   picker that names the item to add sizes to is.
8. **Layout guard:** `layout/item-screen.layout.test.ts` opens it at 360 and 412px with a 400px visible height (page resized by the
   keyboard) and, over an 800px tall layout viewport, with a 400px visual viewport (the keyboard model of Chrome Android and iOS),
   and asserts five whole rows above the keyboard, the box at the top, 48px targets and no sideways scroll. Screenshots at 412 by 900
   and 360 by 800 with an emulated keyboard are in `docs/ui/item-screen-996/` (`keyboard-*.png`); a real device was not available.

## Consequences

The idea of collapsing the staff bar and the title while searching is dropped. The `combobox` role and label of the search stay,
now inside the opened screen on a phone, so tests that type into it on a phone open it first.
