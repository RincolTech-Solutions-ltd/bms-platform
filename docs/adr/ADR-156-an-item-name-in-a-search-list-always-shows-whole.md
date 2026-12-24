# ADR-156: An item name in a search list always shows whole

## Status

Accepted (issue #1068, pilot shop owner report of 12 Dec 2026 with phone screenshots, Android Chrome). Amends decision 3 of ADR-135 (the
name and code on one line, cut with an ellipsis) and decision 3 of ADR-136 (every row of the windowed list is 56px). No migration,
no endpoint, no permission.

## Context

A shop sells three colours of one roll whose names differ only at their end ("... Sunbird Flex Coil - Black", "... - Yellow Green").
The full screen item picker cut every name to one line with an ellipsis, so on a phone the colours looked the same, and a seller
picked the wrong one, which made a wrong sale on 10 Dec. Count stock's search had the opposite fault: its windowed list gave every
row a fixed 56px, so a name that wrapped to two lines put its "category, unit" line over the next row.

## Decision

1. **An item name in a search or picker list shows whole.** In every item search (the full screen picker of the sale, Buy stock,
   goods received, usage and damage, Move stock, Count stock, orders, quotations, labels, price lists, the offline sale picker, and
   the box with its list on a laptop) the name and code wrap onto as many lines as they need. No ellipsis, no line clamp, no
   nowrap; a long word or code breaks rather than run out of the row (`overflow-wrap: anywhere` on `.cb-text`). The price, stock
   and badge line stays under the name, wrapping on its own.
2. **A row grows to fit.** A row is at least 56px (`ROW_PX`) and as tall as its content; no fixed or capped row height.
3. **The windowed list measures its rows.** The phone's list of 5,000 items stays windowed (ADR-136), but from measured heights:
   a ResizeObserver reads each drawn row's height after layout and keeps it by the item's key, a row not yet drawn counts as
   `ROW_PX`, and the spacers above and below the drawn rows are the sums of those heights. The row under the scroll position is
   found by a binary search over the running totals; the arrow keys scroll the highlighted row into view by the same totals. No key
   forces a layout of its own: the observer reads sizes the browser has already laid out.
4. **A guard keeps it.** `design-guard.test.ts` fails any stylesheet rule on an item row (`.pr-name`, `.cb-text`, `.cb-option`,
   `.cb-list`, `.ip-local`) that sets an ellipsis, a line clamp, a nowrap, or a `height` or `max-height`, and the picker's spacers
   being a count times `ROW_PX`. `layout/item-list.layout.test.ts` opens the picker at 360 and 412px with three long names and
   checks each wraps to two lines, its row is taller than 56px and ends above the next, and the figures stay under the name.

## Consequences

- A screen of long names shows fewer rows at once; the owner chose a whole name over a short row.
- Scrolling up to rows not yet measured can move the list by the difference between `ROW_PX` and their real height; the
  browser's scroll anchoring absorbs most of it.
- The per-key timing gates of ADR-136 (`layout/item-list.layout.test.ts`) are unchanged and still pass.

## Follow-up (2026-12-13, issue #1072)

From the review of #1070. The decisions stand; four gaps are closed:

- **The list keeps its place itself.** iOS Safari has no scroll anchoring, so the second consequence above did not hold there.
  When rows above the view are measured, the list notes the row at the top of the view and how far into it the view starts, lays
  the new heights out before the browser paints, and puts that row back at the top. The browser's own anchoring is off for this
  list (`overflow-anchor: none`), so the two never both move it. Since this takes Chrome's anchoring away on Android too, the
  put back is tested in a real browser on both engines (#1087 review): `layout/item-scroll-checks.ts`, run in Chromium by
  `item-list.layout.test.ts` and in WebKit as an iPhone by `item-scroll.webkit.layout.test.ts`, fills the list with names that
  all wrap, moves it far down, climbs back up 40px at a time through rows never measured, and asserts the top visible row and
  how far the view starts into it are the same within 1px once the frames settle. Without the put back it fails at the first
  step (a 22px jump). A second check climbs 180px at a time and reads the top row a fixed three frames after each step, not once
  the frames settle, as a person scrolling sees it; it found the spacers lagging a frame under reduced motion (`base.css` gives
  every element a 1ms transition, and with the default `transition-property: all` each new padding of the list was a transition),
  a jump of a row, so the list's spacers take no transition (`transition-property: none` on `.ip-local .cb-list`). In WebKit it
  also found the observer's report arriving after the new rows were painted (a jump of one or two rows), so rows newly drawn
  above the view while scrolling up are measured in the same commit and the top row is put back before paint; the observer
  still measures every other row. Only rows above the top row are read, and only while the list is scrolled down, so a key never
  forces a layout. Issue #1166: the fixed three frame reading failed now and then in WebKit on the hosted runner (20px, 3px and
  5px on pull requests that did not touch the picker), because on a busy machine the scroll event, the new rows, their
  measurement and the put back do not always land inside three frames. The second check now waits for a stable layout after
  each step: the top row reads the same (within 0.5px) on three frames running, from three frames on, for at most 2s. Then it
  asserts once, with the 1px tolerance unchanged, that the row is where it was. Put back before paint stays asserted: three
  frames on, the top row is still drawn and has moved less than a counted row (`ROW_PX`, 56px). That bound fails a jump of a
  counted row or more, such as a spacer left over or a put back missing over several rows. It does not reliably fail a put back
  that lands a frame late, like WebKit's late observer report: that moves the row only by what the new rows above it measure
  over 56px, often less than 56px. Such a step, a reading three frames on more than 1px from the settled one, is counted as
  late, and more than 2 late steps of the 12 fail the check: the race seen on the hosted runner hit one step, while a late put
  back in the code is late on nearly every step. Each run prints the late steps and the worst wait for a stable layout (frames
  and ms; at most 12 steps of 2s, about 24s per width). The spacer fix is asserted directly (the list's transition property is
  `none` or its duration is 0s, read on `.cb-list`, which is shown to carry the spacer padding). The climb runs once, as before;
  repeating it would only give a rare race more chances to fail the required check. The slowed mount of the offline copy is
  timed on 3 fresh pages, as #1166's last comment asks (one 1065.6ms mount failed #1162): the median must stay under 1000ms
  and the worst under 2500ms, the same shape as the key gate, so a slowdown of one mount in three passes and one of two in
  three fails. With the stable-layout wait the WebKit check showed the jump was real, not timing (360px, step 11: the top row
  settled 3px off, from -17.625 to -20.625); the cause and its fix are in the follow-up for #1166 below. Issue #1166 stays
  open until repeated CI runs show the check green.
  Whether a written `scrollTop` stops a finger's fling on a real iPhone is not something a desktop WebKit
  shows; that stays the check on a phone before the pilot shop's rollout.
- **A highlight stays in view.** A highlight moved by the arrow keys whose row grows past the bottom of the view when it is
  measured is scrolled up into view, its top kept in view. A highlight under the pointer, or a row the person scrolled away
  from, is not moved.
- **A new width measures afresh.** When the row width changes (a phone turned round), the heights measured at the old width are
  dropped and the rows are measured again.
- **The guard is wider.** It also covers the figures line (`.cb-meta`) and a name drawn as a `strong` under the picker
  (`.ip-box ... strong`), a clamp spelled `display: -webkit-box` and a logical `block-size` or `max-block-size`; `white-space:
  pre-wrap` and `pre-line` wrap, so they pass. A layout test now also opens the offline sale's picker, whose rows are Count
  stock's shape (the name an inline `strong` inside `.cb-text`), and the screenshot script reads the cut on the `.cb-text` block.

## Follow-up (2026-12-14, issue #1091)

From the review of #1087. The decisions stand:

- **A touch fling is tested in Chromium.** The pilot shop's staff phones are Android, and the checks above scroll by script. A layout test
  (`item-list.layout.test.ts`, 360 and 412) sends real touch events through CDP to Chromium with touch emulation, so the browser
  turns a quick swipe into a scroll and, after the finger lifts, a fling, through rows that all wrap and are not yet measured. On
  every frame the content only climbs, no blank space shows, and the fling carries on for rows after the finger lifts, so the
  put back's written `scrollTop` does not stop a fling in Chromium. Its first run found the content stepping back 2 to 4px: the
  row divider was a border on every row but the first drawn one, so a row was 1px shorter while it was the first drawn row and
  its measured height changed each time the drawn window moved. In the windowed list the divider is now an inset shadow, which
  takes no height. Whether a written `scrollTop` stops a fling on a real iPhone is still the check on a phone.
- **A row as tall as counted is read once.** A row measured at ROW_PX is kept as ROW_PX, so the same-commit read of rows above
  the view does not read it again on every pass.
- **The same-commit measurement stays on every engine.** Only the WebKit run fails without it (the observer's report arrives
  after paint there); it is kept everywhere so both engines run one path, and the code says why.

## Follow-up (2026-12-17, issue #1166)

The decisions stand; the put back is fixed, the 1px tolerance is not loosened:

- **The cause.** The same-commit read took only the rows above the top row; rows newly drawn in or below the view were left to
  the observer, whose report WebKit can deliver a frame or more late. Such a row was drawn and seen at its own height while it
  still counted as `ROW_PX`. Scrolled above the top row before the report came, it was then read as a row that had just grown,
  and the put back moved the view by that growth although nothing on the screen had moved: the top row settled too high by
  what the row measured over `ROW_PX` (the 3px to 20px of the hosted runner, the sign always the same).
- **Every new row is read in the commit that draws it**, in and below the view too, while the list is scrolled down, so no drawn
  row ever counts at a height it is not drawn at. A row is still read once (#1091); a key still never forces a layout.
- **The row goes back where it was drawn.** The pin keeps the top row's element and where it was drawn below the view's top before
  the rows above it grew (where it is drawn now, less what they grew). The put back moves the view by the difference between
  that and where the row is drawn after the new heights are laid out, so a height counted wrong elsewhere in the list cannot
  move it; the sum of the heights is only the way back for a row no longer drawn, or after a new width drops every height. A
  browser that keeps whole pixels of scroll (WebKit) cannot write a fractional put back, so what it could not write is carried
  to the next put back while the person has not scrolled, and those parts do not add up over a climb.
- **Tested** in jsdom (`item-names-whole.dom.test.tsx`), with the rows laid out like a browser: the top row stays where it was
  drawn, and scrolling down past rows drawn and read already does not move the view (the old code moved it by a row).
  The WebKit check of `item-scroll-checks.ts` is unchanged.

