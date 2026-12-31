# ADR-159: Back goes back one step at a time, and every view a person can go back to is in the address

## Status

Accepted (issue #1075, the owner's request of 12 Dec 2026 with a screenshot of the AppSheet back arrow; revised on the review
of 12 Dec 2026, which asked for every screen, page and view, not Sales only). Amends ADR-140 (decision 1, the Back wiring of
the drill-down, and its Watch for on raw history entries) and ADR-155 (decision 1, which kept that wiring for All). Frontend
only: no migration, no API change, no permission added. The service worker and the boot path are unchanged. Staff screens
only: the member portal and the platform console are out of scope and have no arrow.

Amended by ADR-216 (issue #1395): a phone's list with the one-row top bar, My stock first, has no back arrow except where a link
opened it for one item; the phone's own Back and swipe-back are unchanged. Amended by ADR-219 (issue
#1404): a business that only lends has tabs of its own.

## Context

The owner reported that going back in the new app jumps straight to the home page. In AppSheet a back arrow at the
top left of every screen goes back one step at a time, in the order the screens and views were opened, and he asked for the
same on "all screens and pages and views". Four things in our app worked against that:

1. **No back arrow in the header.** The staff top bar (issue #526) holds the menu, the business, Refresh, Search, Ask and the
   person menu. On a phone the breadcrumb shows one "Back to" crumb under the bar, which goes up to the route's parent, not
   back to where the person came from.
2. **The drill-down levels were not in the address.** ADR-140 kept the open path of a dated record list (shop, year, month,
   salesperson, day, category, item) in component state, and pushed raw history entries with no address of their own
   (`useDrillHistory`, `drill-ui.tsx`) so the phone's Back could go up a level. A reload, a link and the router knew nothing
   of the level, and five review rounds of tagging, counting and reconciling entries were needed to keep them in step.
3. **Views and records lived in component state.** Tabs (Insights, Advances), the step shown on Orders, All sales' period,
   way of paying, item and Cash or Profit switch, and records opened in place over a list (a stock move, an advance, a count
   waiting for the owner, an item's form, a price list, a sale on Controls, the rows behind an Insights figure) were not in
   the address, so Back skipped them and a reload lost them. Only some records (a sale on All sales, issue #933) had their own
   address.
4. **Overlays took no history step.** A sheet, dialog, drawer, menu, tour card or the camera closed only by its own button,
   Escape or a tap outside; the phone's Back left the screen under it.

## Decision

1. **A back arrow at the top left of the staff header** on every screen except Home: the arrow icon in the header's own
   ghost button, a 48px target, "Back" for a screen reader, no new colour (`BackArrow` in `frontend/src/app/back.tsx`). Home
   is the person's own layout's Home (ADR-132): `/staff` in the office layout, `/staff/retail` in the phone layout; the other
   layout's home is an ordinary screen with an arrow. On a phone the arrow stands before the menu button, which stays on
   every screen, and the bar then always takes its two lines (the arrow, the menu and the names on the first, the other
   controls on the second), so the business and branch names keep the room rule 19 asks for at every phone width. While the
   arrow shows, a phone draws no breadcrumb under the bar: its one "Back to" crumb would be a second way back next to the
   arrow (review of 3b52dde). Wide screens keep the whole trail.
2. **One step back is one rule** (`stepBack`): the previous step of this session when there is one (the router numbers its
   history steps from 0 on a fresh open, `__TSR_index`), so the arrow, the phone's own Back button and swipe-back all go to
   the same place in the order opened. With no earlier step (a link opened fresh, the app just started) it goes up instead:
   one drill-down level in place, then the screen's breadcrumb parent (the same trail the breadcrumb draws, FR-UXN-01, or a
   detail view's own `useCrumbTail` back), and the person's Home only when Home is the parent. Going up replaces the current
   step, so it never grows the history. Sign-out replaces its step, so Back after signing out never lands on a staff screen,
   and a page that cleans its address (accept invitation, reset password) keeps the router's step when it does.
3. **Every drill-down level is in the address.** The open path is the `drill` search parameter: a JSON list of
   `[level:key, label]` pairs from the top down, All written as `*` (for example
   `?drill=[["branch:b1","Gayaza"],["year:2026","2026"]]`), and `[]` for the top chosen by the person. Opening a level,
   tapping a crumb, All and Start again each push one history step; a changed Group by replaces the current step. The screen
   reads the address on every step (`useDrillOpen` in `drill-ui.tsx`, replacing `useDrillHistory`), so Back, the phone's Back
   and a reload land on the same level. Only a first arrival (no `drill` at all), a path that no longer fits (the cash book's
   rows changed) or the sale page's handback opens a remembered place or a list's own start (the cash book's newest-first),
   pushed one step per level over the top; a remount at `[]` stays at the top. A write to the same screen's address through
   the router (a period, a branch, an opened sale) keeps `drill` and the view parameters of the screens open now
   (`useAddress` in `screen-link.tsx`): a parameter is held only while a screen that reads it is mounted (`useViewParam`), so
   one a screen visited earlier left in the address (`item`, `sale`) is cleared by `go(path, {})` (review of 3b52dde). A
   `drill` that is not JSON is dropped there, never thrown. A choice the
   level's rows do not hold (a stale, paged or hand-typed key) asks for the next page while there is one, then cuts the path
   back to its deepest part that holds, replacing the step (`useMissingChoice`), never Loading for ever; a level whose read
   failed with nothing in hand says so with Try again. On Sales the header
   arrow is the only Back; the other lists keep their Back under the title, which takes the same `stepBack`.
4. **Views and records are history steps too.** A tab, a filter that changes what a list shows and the Cash or Profit switch
   are in the address (`useAddressText`, `useAddressValue`), each change one history step that Back undoes and a reload keeps;
   typed words (a buyer, an item search) are kept there too but replace the step, so Back never undoes letters one by one. A
   value the arrival brings with no parameter (what the sale page kept) is written into the step it opened on, and once a
   view has been in the address a missing parameter means its empty value (All, Any way of paying, Group by amount off), so
   a filter set back to nothing never jumps back to the kept one (review of 01ace95). A
   record or a table opened in place over a list is its own step (`useAddressRecord`, `useAddressJson`); closing it goes back
   that step when it was opened here, or replaces it with the list when it was opened by a link or a reload. A handoff from
   another screen (`?price=` on Items, `?show=` on Advances, from Fix on an entry the server refused) opens its view in place
   of the handoff's own step, so one Back leaves the screen (review of 3b52dde). Built on: All sales (`days`, `paid`,
   `product`, `view`, `amounts`, `buyer`, `item`, and `shop`, the shop chip as `<top bar choice>|<shop>`), Insights (`tab`,
   `rows`, `range` (a preset by name, whose days follow today on a reload, or `custom~<from>~<to>`), `grain`, `product`,
   `officer`), Orders (`step`, `source`), Advances
   (`tab`, `advance`), Controls (its groups on `useDrillOpen`, `sale`), Stock moves (`move`), the counts waiting for the owner
   (`review`), Items and a category's page (`item`), and Price lists (`list`). A stale handback from the sale page (the next
   business day, or All sales reached another way, issue #933) starts fresh and clears these from the address.
5. **Every overlay closes first on Back.** The kit's `Sheet`, the menu drawer, the person menu, the tour card, the sync
   sheet, the sign-out question and the camera scanner take one history step of their own while open (`useBackCloses`); the
   item picker's full height screen does the same through the same helpers. Each step carries its depth, so one Back closes
   only the overlay on top when two are stacked (a picker over a sheet). Closed any other way, the overlay takes its step off
   again, counted so it is not read as the person's Back, and only once the router has written any step the same press asked
   for and only while its own step is still current, so a navigation is never undone. The tour card, which moves from
   screen to screen, takes its step off before each move and pushes it again on top of the new screen (`leaveOverlayStep`),
   so Back closes the card first there too and leaves no step behind that reopens the screen before (review of 3b52dde).
   A view that takes an overlay step's place gets the router index after the step under it. A drawer link replaces the drawer's
   step with the page it opens, and a drill-down level opened while an overlay's step is current takes that step's place and
   closes the overlay, so no step that goes nowhere is left behind. That is for a level the person opens. The levels a list
   opens by itself on arrival (the cash book's newest month, a remembered place) are not: issue #1166 found Choose the days,
   tapped on Cash summary before its days had loaded, shut by itself when they arrived and pushed their levels over its step.
   Such a seed waits while an overlay's step is current and is written once the history is back on the screen's own step.

**Amendment of 2026-12-31 (issue #1814).** Days chosen that leave out an opened period close it. Where the days are no step of their own
(Past usage, a named choice on Past purchases and the cash lists), the closed levels' steps are taken off the history (`within` in
`drill-ui.tsx`), or Back would show the same screen again. Each level's step says which path it was opened from (`drillUnder`), so only
steps opened one level at a time are taken off; any other is corrected in place.

**Added on 2027-01-01 (issue #1816).** The rule is now about what the person sees: a step that shows the same screen as the step under it, because
a period closed, is taken off. That holds however the step came to be: a remembered place opened outside the days, a crumb tapped from
deeper, or the browser's Forward onto a closed period, which returns to the open step. It is looked at when the days change and after every step.

## Consequences

**Better:** the arrow, the phone's Back, swipe-back and a reload agree on one place, in the order opened, on every staff screen
with a view of its own, as the owner asked. A deep level, a tab or an opened record can be shared or bookmarked.
`useDrillHistory`'s tag, depth and reconcile bookkeeping is gone: the address is the state, and the tests check it directly.
Overlays behave like the native dialogs people know on Android.

**Worse:** on a phone the top bar takes two lines on every screen but Home. The address of a drill-down is long and not
pretty (a JSON list, encoded); the labels travel in it so the breadcrumb can be drawn without a request, which also means a
label renamed since the link was made shows its old words until the level is tapped again. A sheet whose own action opens
another screen leaves its step under the new screen, so Back from there lands once on the screen the sheet was over.

**Watch for:** the screens read and write these parameters through `window.location`, not the router's search: a route whose
`validateSearch` lists its own parameters drops them from the router's view, so a navigation built from the router's search
loses them unless it goes through `useAddress().go`. A new view or record shown in place must use the address helpers of
`back.tsx` instead of `useState`; a new overlay that is not the kit's `Sheet` must call `useBackCloses`.
