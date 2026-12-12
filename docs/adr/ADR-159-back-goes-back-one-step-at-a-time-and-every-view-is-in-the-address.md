# ADR-159: Back goes back one step at a time, and every view a person can go back to is in the address

## Status

Accepted (issue #1075, the owner's request of 12 Dec 2026 with a screenshot of the AppSheet back arrow). Amends ADR-140
(decision 1, the Back wiring of the drill-down, and its Watch for on raw history entries) and ADR-155 (decision 1, which kept
that wiring for All). Frontend only: no migration, no API change, no permission added. The service worker and the boot path
are unchanged.

## Context

The owner (Hatibu) reported that going back in the new app jumps straight to the home page. In AppSheet a back arrow at the
top left of every screen goes back one step at a time, in the order the screens and views were opened. Three things in our
app worked against that:

1. **No back arrow in the header.** The staff top bar (issue #526) holds the menu, the business, Refresh, Search, Ask and the
   person menu. On a phone the breadcrumb shows one "Back to" crumb under the bar, which goes up to the route's parent, not
   back to where the person came from.
2. **The drill-down levels were not in the address.** ADR-140 kept the open path of a dated record list (shop, year, month,
   salesperson, day, category, item) in component state, and pushed raw history entries with no address of their own
   (`useDrillHistory`, `drill-ui.tsx`) so the phone's Back could go up a level. A reload, a link and the router knew nothing
   of the level: the history entries all carried the same address, and five review rounds of tagging, counting and
   reconciling entries after a remount (the tests of `sales-chain.dom.test.tsx`) were needed to keep them in step.
3. **Sheets took no history step.** A sheet or dialog open over a screen closed only by its own button, Escape or a tap on
   the scrim; the phone's Back left the screen under it.

## Decision

1. **A back arrow at the top left of the staff header** on every screen except Home (`/staff`, and `/staff/retail`, the
   phone layout's shop home of ADR-132): the arrow icon in the header's own ghost button, a 48px target, "Back" for a screen
   reader, no new colour (`BackArrow` in `frontend/src/app/back.tsx`). On a phone it takes the menu button's place on
   those screens, as AppSheet's does: the bar has no room for one more 48px target at 360px without cutting the business and
   branch names (rule 19), and the More tab and Home still open every area and the menu's foot.
2. **One step back is one rule** (`stepBack`): the previous step of this session when there is one (the router numbers its
   history steps from 0 on a fresh open, `__TSR_index`), so the arrow, the phone's own Back button and swipe-back all go to
   the same place in the order opened. With no earlier step (a link opened fresh, the app just started) it goes up instead:
   one drill-down level in place, then the screen's breadcrumb parent (the same trail the breadcrumb draws, FR-UXN-01, or a
   detail view's own `useCrumbTail` back), and Home only when Home is the parent. Going up replaces the current step, so it
   never grows the history.
3. **Every drill-down level is in the address.** The open path is the `drill` search parameter: a JSON list of
   `[level:key, label]` pairs from the top down, All written as `*` (for example
   `?drill=[["branch:b1","Gayaza"],["year:2026","2026"]]`). Opening a level, tapping a crumb, All and Start again each push
   one history step; a changed Group by replaces the current step (it is not a place to come back to). The screen reads the
   address on every step (`useDrillOpen` in `drill-ui.tsx`, replacing `useDrillHistory`), so Back, the phone's Back and a
   reload land on the same level, and Back from an opened sale or record finds the list where it was. A path in the address
   wins over the remembered place (ADR-140 decision 4) and the sale page's handback (issue #933); with none, the remembered
   place or the cash book's newest-first start is opened one pushed step per level over the top, as if each had been tapped.
   A path that names a level the list does not have, or (the cash book) groups its rows no longer hold, is the top.
   The drill-down's own Back button under the title takes the same `stepBack` as the header arrow.
4. **An open sheet or dialog takes one history step** (`useBackCloses`, used by the kit's `Sheet`): the phone's Back,
   swipe-back and the header arrow close it first and leave the screen and its address as they were. Closed any other way, the
   step is taken off again with a counted `history.back()` (the pattern `ItemCombobox.tsx` already uses), so no step goes
   nowhere. The sheet's step keeps the router's index, so a fresh open with a sheet up still counts as having no earlier step.
5. **Tabs and filters that only narrow a list stay in the screen.** A Segmented view switch, a period or a filter changes
   what a list shows, not where the person is; putting each into the history would make Back undo filter taps one by one.
   They are kept per person where a screen already keeps them. A record opened from a list already has its own address
   (issue #933, issue #336), so it is a history step of its own.

## Consequences

**Better:** the arrow, the phone's Back, swipe-back and a reload agree on one level, in the order opened, as the owner asked.
A deep level can be shared or bookmarked. `useDrillHistory`'s tag, depth and reconcile bookkeeping is gone: the address is the
state, and the tests check it directly. Sheets behave like the native dialogs people know on Android.

**Worse:** on a phone the menu's drawer opens only from Home; elsewhere the More tab is the way to another area. The address of a drill-down is long and not pretty (a JSON list, encoded); the labels travel in it so the
breadcrumb can be drawn without a request, which also means a label renamed since the link was made shows its old words
until the level is tapped again. A sheet whose own action navigates leaves its step under the new screen, so Back from there
lands once on the screen the sheet was over before going further.

**Watch for:** a screen that navigates with the router while a drill-down is open: a route whose `validateSearch` lists its
own parameters drops `drill` from the router's view of the search, so a navigation built from that search loses the level
(the screens read and write `drill` through `window.location`, not the router's search). A new phone-only Home must be added
to `HOMES` in `back.tsx`. A new kind of overlay that is not the kit's `Sheet` must call `useBackCloses` itself.
