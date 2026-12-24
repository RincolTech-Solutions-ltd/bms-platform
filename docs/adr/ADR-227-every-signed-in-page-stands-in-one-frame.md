# ADR-227: Every signed in page stands in one frame

## Status: Accepted

Issue #1505, part of #1501. Amends ADR-086 (the foot of the side menu) and ADR-216 (the title of a page on a phone).

## Context

Each page drew its own title and chose its own width. On a laptop the title was 36px and the content started at one of three left edges,
so it jumped from page to page. On a phone the title was 18px, 28px or not there at all. A laptop had two shop pickers on every page and
three or four ways into the help, which opened different things. Some pages lit no row of the menu. The owner asked for one look on every
platform, with nothing removed.

## Decision

1. **One title.** `PageTitle` draws the only `h1` of a signed in page: 22px, one row (48px on a laptop, 36px on a phone), in the
   same place under the bar, always in sight. ADR-216 hid it on a phone where the tab names the page; it now shows there too.
2. **One left edge and three widths.** Nothing is centred. A page is up to 70rem wide, a form 45rem, a page with facts beside its work
   100rem. `PageColumns` is the shared part for work and facts. The breakpoint of two columns is 1200px.
3. **One shop picker.** On a laptop it is the one at the top of the side menu. The row above every page is gone. On a phone it is in the bar.
4. **One help button on a laptop**, How do I...? at the top right. It opens one sheet with every way to help that the four older places
   opened. The menu's How do I...? and Help and feedback rows, How this page works and the ? are no longer drawn there. A phone keeps all of
   its rows in the drawer and the account menu.
5. **The breadcrumbs are in the bar** on a laptop, so the title is the first thing under it.
6. **One lit row.** `page-home.ts` says which page a page belongs to, for the menu and for the phone's tabs.
7. **A test holds it.** A page that draws a title of its own, a second picker or a second help fails.

## Consequences

- A person finds the title, the shop and the help in the same place on every page. The page is one or two rows shorter on a laptop.
- How this page works is two taps away on a laptop, where it was one.
- A phone list that showed no title has one 36px row more. Its first row still starts within 260px and seven rows show on a small phone,
  but for two cases that show six: Collateral, whose rows have three lines, and My stock with a notice over it.
- On a very wide screen, space is left at the right of a page with no facts. Facts move into the second column page by page, in later
  changes under #1501.
