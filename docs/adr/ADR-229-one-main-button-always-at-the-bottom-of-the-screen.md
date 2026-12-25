# ADR-229: One main button, always at the bottom of the screen

## Status: Accepted

Issue #1506, part of #1501. Amends ADR-169 decision 3 (the round +) and builds on ADR-227 (one page frame).

## Context

A check of all 195 pages found the main button in five forms: a blue bar, a round plus, a blue or a white button at the top, a link and a
small grey button. On a laptop the button of Record sale, Buy stock, Quick add and Count stock stood at the end of the form, far below the
screen. A person had to look for the one thing the page is for, in a new place on every page.

## Decision

1. **One place.** The main button of a page is in the `ActionBar`, held to the bottom of the screen on a phone (over the tabs) and on a
   laptop (from the side menu to the edge of the window, the button ending where the page ends). It shows as the page opens, on a short
   page and on a long one, and the page ends with room for it.
2. **One look.** One blue button that says what it does. `AddButton`, `AddLink` and `AddHere` draw it too: the round + of ADR-169 is gone,
   and so are blue buttons at the top of a list.
3. **The amount is on it** when the button records money and the amount is known (`ActionWords`): Record sale UGX 45,000.
4. **What stands beside it** is Cancel or one other thing to do with the same work, plain, before the main button. On a phone they share
   one row while the words have room. Everything else a page offers stays in the page.
5. **One bar at a time.** A page shows one bar. While a record's form is open, its Save has the bar and the button that opened it is a plain
   one in the page. A page on which two forms can be open at once (a member, Price lists, Orders) gives the bar to one of them, and the
   other keeps its buttons in itself, plain, until the bar is free (`ActionBar aside`). If two bars ever meet, each sticks in its own
   place, so neither covers the other.
6. **Where it does not apply:** a sheet or a dialog (its buttons are at its foot), a page of several cards that each save on their own
   (settings), a small panel inside a card, and the page that says a record is saved. Existing loans keeps Record beside the answer it
   records, away from Check, so that two quick taps on Check never record a loan (issue #1412).
7. **Paper.** The bar is not printed.
8. **Two quick presses never do two things.** With every main button in one place, the button of the next step comes up right under the
   finger that opened it: a second tap on Disburse would have paid the loan out. A main button that has just taken the place of another
   therefore takes no press for 600 ms (`bar-guard.ts`, `bar-wait.ts`), with a finger, a mouse, Enter or Space, and the press counts from
   when it began. The one bar does it, so no page has to think of it.
   - What starts the wait: another button in the bar, other words on it, another address or type behind it, a bar that comes up where the
     last press on the page was, or the bar's `step`, for a page that changes what the button does and not its words.
   - A question the first press opens is never answered unread. Where the button that answers it is the bar's own under the same words (a
     count with items not counted), the bar gets a new `step`. Where the answer stands in the page (a price below cost, a savings account
     paid out and closed, your own administrator role taken off), its buttons stand in `<Answers>`, which starts the same wait each time it
     comes up. The same holds when the server's answer changes what is asked under the same words (a waiting count, a suggested saving).
   - What never does: the amount or a count on the button, busy, not ready, and a page opened from somewhere else than its bar. So a
     cashier who adds an item and taps Record sale at once is never held up.
   - The button looks and reads the same through the wait. It is not switched off, so nothing flickers and a screen reader hears nothing.
   - Longer than a double tap (about 300 ms) and shorter than it takes to read the new button.
9. **Not moved yet** (issue #1533): the forms of one investment, the renewal of a loan, and the page of one sale (Share receipt and Record
   payment) keep their buttons in the page.

## Consequences

- The main button is in the same place on every page, and nobody scrolls to save.
- A list on a phone has a bar of one row over the tabs where a circle floated; its first screen shows a row or two less, and nothing lies
  over the last row. On a phone of 360 by 760 that is 6 whole rows on Items, Customers who owe and Members, and 5 on Loans and Collateral,
  where ADR-216 and ADR-219 asked for 7 (6 on Collateral since ADR-227). At 412 by 915 all of them still show 7 or more.
- A person who knew the + reads the name of the button now. The page tours that pointed at it say so and show once more.
- A new page puts its button in `ActionBar`. A second bar on a page is seen at once: neither is held to the bottom of the screen.
- Unit tests press at once, so they run without the wait (`test-utils/no-bar-wait.ts`), and so do the layout pages; the tests of the wait
  itself switch it on. A new form that moves money from the bar joins `two-taps.dom.test.tsx`.
