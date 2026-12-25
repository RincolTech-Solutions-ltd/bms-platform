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
   one in the page. If two bars ever meet, each sticks in its own place, so neither covers the other.
6. **Where it does not apply:** a sheet or a dialog (its buttons are at its foot), a page of several cards that each save on their own
   (settings), a small panel inside a card, and the page that says a record is saved. Existing loans keeps Record beside the answer it
   records, away from Check, so that two quick taps on Check never record a loan (issue #1412).
7. **Paper.** The bar is not printed.

## Consequences

- The main button is in the same place on every page, and nobody scrolls to save.
- A list on a phone has a bar of one row over the tabs where a circle floated; its first screen shows a row or two less, and nothing lies
  over the last row. On a phone of 360 by 760 that is 6 whole rows on Items, Customers who owe and Members, and 5 on Loans and Collateral,
  where ADR-216 and ADR-219 asked for 7 (6 on Collateral since ADR-227). At 412 by 915 all of them still show 7 or more.
- A person who knew the + reads the name of the button now. The page tours that pointed at it say so and show once more.
- A new page puts its button in `ActionBar`. A second bar on a page is seen at once: neither is held to the bottom of the screen.
