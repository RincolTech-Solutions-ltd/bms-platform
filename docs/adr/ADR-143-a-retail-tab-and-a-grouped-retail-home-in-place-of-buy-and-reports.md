# ADR-143: A Retail tab and a grouped Retail home, in place of Buy and Reports

## Status

Accepted (issue #1026, the pilot tenant's owner Hatibu, 5 Dec 2026, relayed by Hillary). Amends ADR-086 decision 3 (the side
menu's Business row was named Reports) and the bottom tabs of issue #539, ADR-033's trade build plan unaffected. Frontend
only: no migration, no endpoint, no permission added.

## Context

On the phone the bottom tabs are Sell, My stock, Buy, Money and More (issue #539's decisions D29 and D31 keep the bar at
five tabs). The shop's own screens, sales records, stock, buying, savings, expenses, banking, reports, sit one tap down inside
Money and More, or behind the side menu's Business row, named Reports even though the page it opens (`/staff/retail`,
`RetailHome`) already lists every shop screen the session may use, as one tile per screen. Hatibu could not find a single
place that showed him everything his shop could do, the way the AppSheet menu he moved from had (View sales data, Expense
records, Add new stock, Low stock items, Stock valuation and so on, each named and grouped).

## Decision

1. **The Retail tab replaces Buy.** The phone's bottom tabs become Sell, My stock, Retail, Money and More: still five at
   most. Retail shows for anyone who may use any retail screen at all (`showRetail` and a non-empty `screensFor`), not only
   a holder of the restock permission as Buy was. It opens `/staff/retail`; Buy stock is still one tap away, as the first
   row of the Retail page's Buying group. Its `to`, `/staff/retail`, is a parent of every retail page, so it is also the
   tab `aria-current` marks on a retail page none of the other tabs name (`/staff/retail/sales`, `/staff/retail/controls`
   and the rest), where before issue #1026 no tab was current at all. The app's own highlight CSS keys only on the
   `aria-current` `currentTab()` sets (`.tab[aria-current='page']`, `design-guard.test.ts`), never on the router's own
   active state; but `Tab.exact` (as `MenuItemLink` already guards Home with it) is not just a guard against some future
   reading of that state, it is needed today: TanStack's `Link` sets `aria-current="page"` itself on its own, non-exact
   active match, the same attribute `currentTab()` sets, and without `exact: true` the two disagreed and both tabs
   carried it at once.
2. **The Retail page lists every shop screen as a plain, grouped list**, not a tile grid: `Card` and `RowList` of
   `ListRow` (title and one-line hint, no icon), under headings that match how the staff menu already groups a shop
   (`staffMenu`, `frontend/src/areas/staff/menu.tsx`): Sell and sales, Stock, Buying, Money, Reports, Controls
   (`HOME_GROUPS`, `homeGroupOf` in `frontend/src/areas/staff/retail/permissions.ts`). `WHOLESALE_SCREENS` is read first
   and decides first: a screen of it keeps its own Wholesale heading after the groups, unchanged (issue #424), whatever
   `HOME_GROUP` says for it. Of what is left, the Money group is exactly the screens of `MONEY_SCREENS`, the same list
   the phone's Money tab already reads, so the two can never drift apart. This is the same screen list `SCREENS` and the
   same `canUse` gate as before (ADR-086 decision 2): a new screen needs no second list to keep in step. The list comes
   before the owner's dashboard (or a seller's own sales), not after: a tap on the Retail tab, Hatibu's included, finds
   the list without scrolling past figures first, which the dashboard's own `rt-wide` page stays wide enough for either
   way.
3. **The side menu's Business row is renamed Retail** (it was Reports, `frontend/src/areas/staff/menu.tsx`): the icon
   becomes the existing, until now unused, shopping bag icon (`icons.retail`), matched on the new Retail tab. A business
   with lending only, and no shop, keeps a Reports row pointed at `/staff/reports`, unchanged.
4. **The tour text that named the tabs follows**: `tabNamesFor` (`frontend/src/tour/tours.ts`) says Retail instead of Buy,
   and the four tours that word the bottom tabs step or the Money page's "tap X to get back" step are bumped
   (`admin-welcome`, `staff-welcome`, `retail-sales`, `page-money`); a fifth, `page-retail-home`, words its first step for
   the grouped list instead of a grid of buttons. No route is added or renamed, so no other tour changes.

## Consequences

**Better:** one tap from anywhere finds every shop screen, grouped the way the owner already thinks about the shop (and
the way the staff menu already groups it); Buy stock stays one tap away; the tab bar still holds at most five tabs.

**Worse:** a very small shop (one or two usable screens) now sees a short, headed list where it once saw a short grid of
tiles; the Retail tab and the Retail page's groups must be read together to see the full picture of what changed, since
neither alone tells the whole story. A business with both shop and lending, and a lending reports permission, had no row
literally named Reports even before this PR, the Business row having always opened the shop's page first (`retail ?
... : lendingReports && ...`, `menu.tsx`); renaming that row from Reports to Retail only makes the absence easier to
notice, since there is now visibly no Reports row at all rather than one that quietly meant something else.

**Watch for:** a new retail screen must be added to `HOME_GROUP`, the full `Record<RetailScreen, RetailHomeGroupId>` that
backs `homeGroupOf`: TypeScript refuses to compile without an entry for it, so there is no silent default group;
`MONEY_SCREENS` and `WHOLESALE_SCREENS` are still read first and decide first, so a screen of either keeps its own entry
here for completeness only. The Retail page's own tour anchors (`retail-tiles`, `retail-${screen}`,
`retail-wholesale-tiles`) are unchanged in name, only in the markup under them, so no other tour needed touching;
`retail-tiles` sits on the page header rather than wrapping the whole list of groups, so its step's spotlight stays a
fixed size instead of growing with however many groups a session's permissions fill in.
`tabNamesFor` has no branch roles read, so it already named Sell for a session holding only `retail.sale.create` even
where every branch turns out to be a store and the real bar shows neither Sell nor Retail; this is the same known
approximation as before issue #1026, now pinned for both tabs in `tours.test.tsx`.
