# ADR-135: The item picker opens full screen on a phone

## Status

Accepted (issue #996, owner request of 2 Dec 2026 with phone screenshots, clarified by the product owner the same day). Amends
the item picker of issue #534 (FR-UXN-07). No migration, no endpoint, no permission.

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
   without adding. The search is emptied on close and the cursor goes back to the button that opened the picker.
5. **Layout guard:** `layout/item-screen.layout.test.ts` opens it at 360 and 412px with a 400px visible height (keyboard open) and
   asserts five rows in view, the box at the top, 48px targets and no sideways scroll.
6. **Keyboard, Back and scroll.** The screen is sized to the visual viewport (`visualViewport` height and offset), so the list ends
   above the keyboard where the browser does not resize the page; the viewport meta is not changed, because the bottom tabs rely
   on it. The phone's Back gesture closes the picker (one history step while open), and the page behind does not scroll. After a
   pick the cursor returns to the opening button only if the add did not move it elsewhere. The sizes join keeps its inline
   multi-select picker, since it ticks several items in a row.

## Consequences

The idea of collapsing the staff bar and the title while searching is dropped. The `combobox` role and label of the search stay,
now inside the opened screen on a phone, so tests that type into it on a phone open it first.
