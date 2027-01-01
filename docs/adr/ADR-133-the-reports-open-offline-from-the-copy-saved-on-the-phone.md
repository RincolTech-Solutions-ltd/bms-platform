# ADR-133: The reports open offline from the copy saved on the phone

## Status

Accepted (issue #976, asked by a pilot shop on 28 Nov 2026: "You can't see the reports when you are offline", which AppSheet
did). Amends ADR-116 (decisions 1, 4 and 7) and NFR-OFF-09. Amended by ADR-261 (issue #1864: every other report too). No migration, no endpoint, no permission.

## Context

ADR-116 keeps the figures last loaded on the screens a shop reads every day in the phone's `bms-offline` store, per business
and person, capped and cleared at sign-out, and shows them offline under one banner. Four reports the owner reads most were
not all covered: Daily profit, Sales analysis and Cash summary were not on its allowlist, so offline they showed a skeleton
for ever, and All sales was kept but never said, on the report itself, that its figures were saved ones. A report is read as
the truth about the shop's money, so a saved copy must never pass for live figures.

Three ways were weighed:

- **The service worker caching the report answers** (vite-plugin-pwa, Workbox runtime caching). It knows nothing of the
  person or the business on a shared phone, cannot be cleared reliably at sign-out from the page, has no size cap per person,
  and would keep tokenless copies of authorised answers in Cache Storage. Refused.
- **The saved drafts** (`sessionStorage` per form). They last only for the tab and hold what the person typed, not what the
  server answered. Refused.
- **The read cache of ADR-116.** Already per business host and person, only answers fetched from the server, checked against
  the person's rights, capped at 2,000,000 JSON characters newest first, dropped after 30 days and cleared at sign-out with
  memory first. Chosen.

## Decision

1. **Kept.** The allowlist of ADR-116 decision 1 gains the reads of Daily profit (`retail/profit`), Sales analysis
   (`retail/sales-analysis`) and Cash summary (`retail/cash-daily`). All sales (`retail/sales` and its summary groups) was
   already on it. Each read is kept under its own query key, which carries the shop (or all shops) and the period, so offline a
   report shows the copy of the same period and shop it was loaded with, and another period or shop is another read.
2. **A chosen period is kept whole or not at all.** The sales list of a chosen period (All sales opened on a day or a group,
   whose key carries a start date) is kept whole while that start is inside the 30 days of ADR-116 decision 4, and not kept
   when it starts earlier, so a saved day is never part of the day shown as all of it, credit sales still owing included:
   a day older than 30 days is not saved, and offline it says so (decision 6). The undated lists, Credit sales still owing
   among them, keep the cut of decision 4, so the debts still owed stay readable offline. The reports carry no sale rows and are kept as loaded, under the same size cap and 30 day age.
3. **The report says it is saved.** At the top of each of the four reports, a tinted inline line with the info icon (the
   neutral tint of the offline banner, `.saved-report`, no coloured edge) says "Saved at 28 Nov 2026 14:05, you are offline.
   You can read this but not change anything." The time is the oldest load among the kept figures on screen, in the
   business's time zone, through the one date formatter, counted over that report's own reads only (`REPORT_READS` in
   `saved-report.tsx`). A sale opened from saved All sales carries the same line, so a saved balance is never shown unmarked. This amends ADR-116 decision 7: on these four reports the banner under
   the bar is joined by this line, which belongs to the report, so a screenshot or a glance at the figures alone still shows
   they are not live.
4. **Never shown as live.** A read put back from the phone is remembered with the time it was loaded (`isSavedCopy` in
   `read-cache.ts`) until the server answers it again. Online, while a report still shows such a copy, the line reads "Saved at
   28 Nov 2026 14:05. Getting the latest figures." and goes only once the server's answer has replaced the copy; when that
   read fails it says "Saved at 28 Nov 2026 14:05. The latest figures could not be loaded, so these may be old." instead. Both are said only of figures on the page: a read that puts none there (whether an item has sizes, whether there is a first sale) brings no line, and sales that could not be read say "The sales could not be loaded." and why, with Try again (issue #1810). The memory is
   cleared with the kept reads at sign-out and when the rights change.
   *Since #1535:* a read put back is always asked for again when a screen uses it with internet, however young the copy is.
   Reads that count as fresh for some minutes were not, so the line on All sales never went away when the app was opened
   again within that time. A read the app already holds, as new as the copy or newer, is not put back and is never taken for
   a saved one, so the line does not show when the staff area is left and opened again in the same tab.
5. **Read only.** Offline, no sale listed anywhere (`SaleList`, on every path) carries Record payment or Mark as paid, and a
   sale opened offline offers no payment, Delete, Write off, Return goods, document or receipt to share (a receipt from a
   saved copy would reach the customer with a balance that may be old). Online, a sale or a list of sales still showing the
   copy put back from the phone (the server has not answered, or reading it again failed), or the rows of the last filter shown
   while the next one loads, offers none of them either, so a
   balance that may be old is never acted on. Every change already fails at once offline and is never sent later (ADR-116
   decision 6, NFR-OFF-04).
6. **Nothing saved.** Offline with no copy for that period and shop, the report says so in the same line, instead of loading
   for ever or showing a network error (a read the network dropped while the phone still says online counts as offline;
   an answer the server sent stays the screen's own error). Under figures already on screen, a read the network dropped
   shows no error of its own (`shownError`): the Saved at line already says the phone is offline or the figures may be old. Every wording is true for the person and the read, so nobody is
   promised a copy that will never be kept (`nothingSavedWords` in `saved-report.tsx`):
   - a report: "You are offline and this report is not saved on this phone yet. Open it once with internet and it will be
     here next time.";
   - the sales of a chosen period that starts more than 30 days ago, never kept (decision 2): "You are offline. Sales older
     than 30 days are not saved on this phone, so these open when you are back online.";
   - a sale, kept only while recent or owing (ADR-116 decision 4): "You are offline and this sale is not saved on this phone.
     A sale opens offline after you have seen it with internet, if it is from the last 30 days or still owes money.";
   - a person whose phone keeps no copy (decision 7): "You are offline. This report opens when you are back online." (or
     "This sale").
   Offline, the rows of another filter kept on screen while a new one loads never stand in for it: a filter, shop or way of
   paying never saved says nothing is saved, and Show more is not offered on a saved list. The shop totals beside All sales
   and Sales analysis (issue #975) say Not saved, with "The shop totals are not saved on this phone. They show when you are
   back online.", instead of loading for ever.
   A report that waits for a shop to be chosen is not "nothing saved": Sales analysis and Daily profit ask for the shop as
   they do online.
7. **Who.** As ADR-116 decision 3: the copy is made only for a person with offline support (who may sell, or record a daily
   form kept on the phone), per business and person, thrown away when their rights change, and cleared at sign-out. The Owner and
   every administrator hold `retail.sale.create`, so they have it. A person who only reads reports (no selling, no daily
   form) gets no copy in this change: keeping one would start the phone's offline store, its sign-out clearing and its rights
   check for people who never had them, a change to the boundary of ADR-116 decision 3 that needs its own decision. Until
   then they are told plainly that the report opens back online (decision 6), never promised a copy (the Dev Lead's fallback
   on the review of #977).

## Consequences

**Better:** the owner reads Daily profit, Sales analysis, Cash summary and All sales with no internet, as with AppSheet, and
always sees on the report itself that the figures are saved ones and from when.

**Worse:** reports add to the copy on the phone and share its cap, so on a busy phone an old report may be dropped first; a
report opened offline for a period never opened online has nothing to show; an owner without offline support (who neither
sells nor records a daily form) gets no copy, and is told plainly that the report opens back online; a credit sale still
owing on a day more than 30 days ago is not readable offline from that day's group (it still is from Credit sales, still owing).

**Watch for:** a report whose query key stops carrying its shop or period (the copy would then answer another period); the
allowlist kept in step when a report changes its key; the size of a long Sales analysis on a large shop. The line of All
sales counts every mounted `retail/sales` and `retail/sale` read, so a sale opened from Credit sales shows the same line, and
its time can be pulled down by another sales list mounted at once (acceptable: the time is then older, never fresher). The
memory of the copies put back (`restoredAt` in `read-cache.ts`) is one map for the tab, not per query cache, cleared at
sign-out and when the rights change; a change of business reloads the page.
