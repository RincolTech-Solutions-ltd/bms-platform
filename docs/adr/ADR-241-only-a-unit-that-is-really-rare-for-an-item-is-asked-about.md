# ADR-241: Only a unit that is really rare for an item is asked about

## Status: Accepted

Issue #1610, point 4. Amends ADR-093 decisions 2 and 4 (the unit question, and what a quantity is compared with on Buy stock and Sell).
The rest of ADR-093 stands: rule based, never a block, recorded when confirmed and saved.

## Context

ADR-093 asked "You usually sell this in rolls; you entered 10 metres. Is that right?" whenever a line was in another unit than the one more
than half of the item's last lines used, from three lines up. Many shops sell one item both ways, cable by the metre and by the roll. Three
sales by the roll were enough for the next sale by the metre to be asked about, and after that every sale in the second unit was, for as long as
the first one led. A question asked every day is confirmed without reading, and then the real slip goes through too.

Leaving that question out alone was not enough. The quantity check compared base units over all lines, so 10 metres beside a usual 100 (one
roll) was asked about as a tenth of the usual: the same question in other words.

## Decision

1. **A unit is asked about only when it is really rare for the item.** All three hold: another unit is the usual one (more than half of the
   lines, as before), at least 10 lines were read, and at most 1 of them is in the unit entered. The lines are the item's newest 20, so a second
   way of selling is asked about on its first two sales at most, and never again while it is used now and then.
2. **A quantity is compared with the lines in its own unit** on Buy stock and Sell where a unit can be chosen: rolls with rolls, metres with
   metres, ten times or a tenth as before, from 3 lines in that unit. With 1 or 2 lines in it only ten times more or beyond is asked about
   (200 rolls after 1 roll), never a small one. A unit with no lines is not compared.
3. **The server counts, the screens decide with its figures.** Each of `buy`, `sell` and `move` of the entry norms gains `units`: each unit of
   the lines read, with how many lines and their median in base units. The two limits go with the norms (`rare_unit_from_lines` 10,
   `rare_unit_most_lines` 1), as the other thresholds do. No new read, permission or migration.
4. Where no unit can be chosen (pack sizes off, an item with no packs) and on Move stock and Count stock nothing changes.

## Consequences

- A shop that sells both ways is not asked about the way it sells every week. One roll among many metres is still asked about, and so is a
  metre typed for an item that has gone out in rolls ten times or more, which is the slip the check was made for.
- An item with 3 to 9 lines gets no unit question any more; its quantities in a unit it has lines in are still checked. A wrong unit in an item's
  first weeks is seen on the line itself (its unit, price and total), and more than the shop holds is refused by the server as before.
- A phone that has not updated yet keeps the old question until it does; it reads the same fields as before.
- The limits are fixed, like those of ADR-093.
