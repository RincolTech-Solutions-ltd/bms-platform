# ADR-200: The Money tab opens with four shortcut buttons: Bank cash, Save, Expense and Advance

## Status

Accepted (issue #1276, parity gap 2 of the AppSheet parity audit of 18 December 2026). Builds on ADR-086 (one grouped menu,
the bottom tabs of issue #539) and ADR-169 (every cash book entry form on its own page). Decided and reversible.

## Context

The spreadsheet app the pilot shops used before BMS had Add banking, savings, expense and advance on its bottom bar: one tap
each. In BMS each is one or two taps deeper: Money tab, then Banking, then the round + (ADR-169). Shop staff record these four
every evening, so the extra taps are paid daily, and the standing rule is that a shop never finds something the old app did
better.

The bottom tabs are already full (Sell, My stock, Retail, Money, More, at most five, FR-UXN-08), so the four cannot become tabs
of their own without pushing out a daily job.

## Decision

1. **The Money page (`/staff/money`, the Money tab) opens with four big shortcut buttons**, in this fixed order: **Bank cash**
   (`/staff/retail/banking/new`), **Save** (`/staff/retail/savings/new`), **Expense** (`/staff/retail/expenses/new`) and
   **Advance** (`/staff/retail/advances/new`). Each opens its entry page as it is today (ADR-169), so the form, its draft, the
   day and the branch rules do not change. The list of money pages follows under them, unchanged.
2. **Each button shows only to someone who may record it**, by the same check as its entry page (`canUse` of the screens
   `recordBanking`, `recordSavings`, `recordExpense`, `recordAdvance`): banking and savings need the till (ADR-055), Save is
   also offered to a seller while the owner lets salespeople record the savings (ADR-115), an advance needs
   `retail.advance.create`. None shows without the retail module. A session with none of them sees the page as before. The
   Money tab and the page follow either list: a session with a button but no money page to list still gets the tab and the
   button, and No access shows only when both are empty (review of #1278).
3. **They are the shared navigation tile** (`Tile` and `TileGrid`, `.tile-grid`), two per row on a phone, an icon above the label
   and a short hint under it, with no new style. The Money tab stays the current tab on each entry page.
4. **The Owner choosing the phone tabs is not built now.** The issue allows it "later if needed"; the shortcuts close the gap
   without it. If shops still ask, it is a later decision with its own ADR.

## Consequences

**Better:** the four evening entries are two taps from anywhere on a phone (Money, then the button) and one from the Money page,
with no change to the forms, the permissions or the server. The tab bar keeps its five daily jobs.

**Worse:** the Money page grows by one row of tiles above its list, so on a small phone the list starts lower. Done on an entry
form still goes back to its own list (ADR-169), not to the Money page.

**Watch for:** a fifth evening entry (a withdrawal) asked for as a shortcut: add it to `MONEY_SHORTCUTS` in
`areas/staff/tabs.tsx` only if shops record it daily, or the row stops being short. If the Owner's choice of tabs is asked for,
supersede point 4 here.
