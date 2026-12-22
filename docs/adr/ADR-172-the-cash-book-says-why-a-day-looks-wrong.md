# ADR-172: The cash book says why a day looks wrong

## Status

Accepted, decision 4 (the optional sentence) ended by ADR-214 (issue #1380). (Issue #1146, the lead's ask after the owner's cash book problems of December 2026: opening cash below zero because
rent and salaries paid from savings were saved as shop cash, a false "expected to bank" (fixed by #1132 and #1133), restocks paid
from the bank but saved as cash, and weeks with no banking recorded). Builds on ADR-022 (the cash book is derived from the
records), ADR-166 (a void corrects the record's own day), ADR-167 (an expense says where its money came from) and ADR-169 (a
report page is only a report). Uses the Ask BMS providers of ADR-096 through the `core.help` port `FigureNotes`, the same port
the evening close report of #1144 (pending ADR-170) uses. No migration, no new permission.

## Context

When the cash book of a day looks wrong the owner sees a number (opening cash of minus UGX 400,000, or a banking that is not what
was expected) and nothing that says why. The cause is almost always one record saved the wrong way: an expense paid from savings
saved as shop cash, a restock paid from the bank saved as cash, a mobile money sale saved as cash, a banking never recorded, or a
record entered days after its day. Finding it means scrolling every list of every day back to when it went wrong. A free AI
answer would be quicker to build but could invent a figure, and a figure the owner cannot trust is worse than none.

## Decision

1. **Three signals, worked out by the server from the derived cash book**, only for a day kept in BMS and only for a person who
   reads profit (opening, expected to bank and unbanked cash are already profit-gated):
   - `opening_below_zero`: the day's opening cash is below zero; `since` is the day the cash went below zero and stayed there,
     looked for over the last 31 days with movement (absent when the run began before them);
   - `banked_differs`: something was banked and the day's flag is shortfall or surplus; the amount is banked minus expected. A
     catch-up banking is not a surplus: when the unbanked cash carried in from earlier live days (with the tolerance) covers
     the amount banked over the day's expected amount, there is no signal and no record is blamed;
   - `unbanked_growing`: more than the tolerance waits to be banked, nothing was banked for 3 days or more (or ever since the
     shop went live), and the cash waiting has grown since 3 days before.
   The daily cash summary carries them as `checks` on each row (`GET /retail/reports/cash/daily`), so a screen shows the Why?
   control without a second call. Both read the branch's cash book the same way (`CashGapRules.Book`: the live days from the
   first live day, so the unbanked running total and the last banking agree, and the ledger positions), so a day's `checks`
   and its why page always agree. Each signal is a lookup in sorted maps (`floorEntry`, a set of banking days), and the walk
   back for `since` stops after 31 days, so the daily report stays cheap over a long range.
2. **Likely causes come from fixed rules over the records** (`CashGapRules`, pure and unit tested), at most five, most likely
   first; the records are read for the 31 days before the date only:
   - for opening below zero: a shop-cash expense or a cash restock in the 31 days before whose amount is more than that day's
     cash takings (ranked first on the day it went below zero), and late records in that window;
   - for less banked than expected: a cash sale with the same total as a mobile money sale of the day, no bigger than the gap
     plus the tolerance (each mobile money sale matched once; first when it equals the gap within the tolerance). An edited
     sale (`money_day` set, ADR-044 decision 7) is left out, since its money counts on another day;
   - for more banked than expected (not a catch-up): a cash expense or restock of the day equal to the gap or larger than the
     day's takings;
   - late records of the day: only those that take cash out of the drawer (a cash expense, savings, a banking or a cash
     restock), entered more than 1 day after their day in the business time zone. A withdrawal brings cash in and is never one;
   - for unbanked cash growing: banking not recorded, with the days and the amount waiting.
   Each cause carries its record (kind and id), its day and amount, and plain words built from those figures. The words say
   the real way to fix the record: change Paid from on the expense; open the purchase and use Edit to change how it was paid
   (`POST /retail/purchases/{id}/replace`); open the sale and use Edit this sale (ADR-044 decision 7).
3. **A new endpoint `GET /retail/reports/cash/why?branch_id=&date=`** returns the signals and causes at once, branch scoped,
   under the cash book's permissions (`retail.cashbook.read` plus the till), checked before any parameter (403 first); a future
   day is 422; a branch outside the caller's scope is 404 `unknown_branch`, and to a caller over every branch another business's
   branch is an unknown id, the 422 field problem `unknown_branch` a closed branch also gets (issue #257), so neither says it
   exists; a person without profit gets empty lists. The cause list is also exposed in process through
   the port `retail.reports.CashGapCauses`, so the evening report (#1144) can list it without depending on the cash book module.
4. **An optional one-sentence summary, grounded, asked separately.** `GET /retail/reports/cash/why/sentence` (same branch, day
   and checks) answers `{sentence?}`; the page asks it only after the causes show and adds the sentence when it arrives, so the
   rules never wait on a provider. For a tenant named in `BMS_CASH_GAP_AI_TENANTS` (empty by default, so off), the server asks
   the Ask BMS provider chain (never Claude) through `FigureNotes` for one sentence on the top cause. The model gets structured
   facts only: each signal and cause as its code, amount, date and record kind, never the causes' words or any name, note or
   other text a person typed, so a crafted item name cannot steer it. The instructions are a constant so the provider can cache
   them. A validator keeps the sentence only when it is at most 280 characters, spells out no number ("four hundred", "half",
   "percent"; a number word the facts use themselves, as in "below zero", is their own wording and is kept) and every number in it appears, as written, in the facts; otherwise, or when no provider is set or it fails, there
   is no sentence. For a tenant not named, or with no provider set, the route still runs the same checks but does not read the
   day again. Kept sentences are cached in memory by tenant and the facts themselves (never a hash of them); each new one counts towards the business's daily
   limit (`BMS_CASH_GAP_AI_DAILY`, 50 by default, counted on the server per UTC day), past which there is no sentence.
5. **The screens stay as they are, with one small Why?** The cash summary's day card and the banking done screen show one small
   Why? link beside the day's name only when `checks` is not empty and the person may open the why page (the cash book, the till
   and profit read). It opens its own page `/staff/retail/cash-summary/why?branch=&day=`, titled "Why the cash looks wrong":
   what looks wrong in one tinted note, the sentence when it has arrived, then the likely causes, each a full-width row that
   opens its record (Change the expense, Open the purchase, Open the sale, Add banking, Open banking, Open savings). The report
   pages keep no explainer of their own (ADR-169).

## Consequences

**Better:**
- The owner goes from a wrong number to the record that caused it in two taps, and fixes it there (Paid from, the purchase, the
  sale).
- Every figure on the why page comes from the records; the AI sentence cannot add one, and the page works fully without it.
- The evening report can reuse the same causes through the port, so the two never disagree.

**Worse:**
- The rules are heuristics: a big cash expense on a slow day may be right, and a cash sale may match a mobile money amount by
  chance. The page says "likely" and the person decides.
- To agree with the daily report, the why endpoint reads the branch's live days from its first live day, as the daily report
  does on every open; the records the rules look at are read for 31 days only. A shop with years of live days would make both
  slower together; a stored running total would fix both.
- The daily limit of sentences is counted in the API's memory: a restart or a second API instance starts it again.
- One more route and page tour.

**Watch for:**
- New cash sources or record kinds (for example a new way to pay a restock) need a rule here, or the page will say "No record
  stands out".
- The validator compares numbers as written; a provider that rewrites "UGX 400,000" as "400k", or says "one" or "half", loses
  its sentence, which is the intended fallback.
- Keep `BMS_CASH_GAP_AI_TENANTS` to tenants that agreed to the providers of ADR-096.
