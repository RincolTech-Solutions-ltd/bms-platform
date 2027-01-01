# ADR-154: The whole stock count, and a repayment of a kept advance, are kept offline; what stays online says so first

## Status

Accepted (issue #1055, final slice, the pilot shop's owner's report of 7 Dec 2026: "you cant add an item when you are offline ... same
should apply to sales, expense, purchases, savings and all entries"; the owner leaves AppSheet only once every entry works
offline). Amends ADR-067 decision 13 and NFR-OFF-04 again; builds on ADR-151 (a temporary id the server resolves), ADR-152 (the
same outbox, the day an entry was made never changed) and ADR-153 (records added offline, `retail_new_record_refs`). Carries out
the "Next" rows of the inventory of #1058. Migration `V162` (the kind `advance` in `retail_new_record_refs`); no new endpoint,
no new permission.

## Context

After ADR-151 to ADR-153 a phone with no data could sell, buy, record the daily entries, take payments and advances, change a
price and add every kind of record. Four things still waited for the network:

- **The stock count.** Counts were kept on the device as typed (#681), but Review the difference and Save the count need the
  server: the review is a draft the server makes (`POST /stocktakes`, the balance of each line read then as `expected_qty`) and
  the commit writes `counted - expected` as an adjustment. A count made offline and sent hours later must not be measured
  against a balance that moved meanwhile: a sale recorded at the till after the count would be undone by it.
- **New item here on Count stock**, said to need the internet (ADR-151), because the count route did not resolve a temporary id.
- **Move stock and usage of an item added offline**: their routes did not resolve a temporary id, so their pickers did not offer
  one (review of #1056).
- **A repayment of an advance itself still on the phone**: a repayment names its advance in its route, and an advance kept
  offline had no id the server would know.

The brief also asks every screen that stays online (voids, corrections, a sale edit, a write-off, approvals, user and role
changes) to say so before the person starts, not after typing.

Two ways were weighed for the count:

- **Send the phone's expected figures** (what its copy of the sheet held) and commit `counted - phone's expected`. Refused: the
  phone's copy is as old as its last read, and its own offline sales are not in it, so the figure is wrong in the common case.
- **Commit against the server's balance, unless someone else moved the item after the count was made (chosen).** The outbox
  sends entries in the order they were made, so the counter's own sales made before the count are already in the balance when
  the count arrives and those made after it come after. Only someone else's movement recorded after the count was made can
  make the count disagree with the shelf, and then the honest answer is to ask, not to guess.

## Decision

1. **The whole count is one entry.** Offline, Review the difference is worked out on the phone against its copy of the sheet,
   said so ("System is what this phone last loaded"), with the same ticks for a big drop (#636). Save the count keeps the whole
   count in the outbox as an entry of kind `stocktake` for `POST /retail/stocktakes`: every counted line, `commit: true`, the
   ticked big drops in `acknowledged`, and the `offline` block (when made, when last online), under its own Idempotency-Key.
   The counts leave the device once kept, as a saved count's do; online again by the press, it is sent at once and answers as
   a saved count.
2. **Created and committed once.** `POST /retail/stocktakes` takes an optional Idempotency-Key (covering the request without its
   `offline` block), `commit`, `acknowledged` and `offline`. With `commit` it records the count and commits it in the same
   transaction, by every rule of the commit route (a big drop not ticked is 409 `big_drop_not_acknowledged`); the same key again
   answers the same count, `Idempotent-Replayed`. A refusal keeps nothing under the key. Without `commit`, or without a key, the
   route is as before.
3. **Never undoes what others recorded.** With an `offline` block, a count is refused with 409 `stock_changed_since_count`,
   naming the items and how much moved ("Test Rice (2 out)"), saying whose it was ("someone else recorded stock of ..." or
   "your own sale of ... made after the count reached the server first") and that nothing recorded is undone, when a counted
   item at that branch moved, net of what came back, in a way the count would undo:
   - someone other than the counter recorded a movement of it after the phone was last online (`online_as_of`: the server's
     own time, from the Date header of its last answer to the phone, `offline/connectivity.ts`; review of #1059: never the
     phone's own time of the count, which a fast phone clock would put after a colleague's sale);
   - or the counter's own sale made after the count reached the server first: a sale kept offline by its time on the phone
     against the count's time on the same phone, a sale made online by when the server recorded it against `online_as_of`,
     so each comparison is of one clock.
   The counter's other movements are kept in order by the phone: a stock entry made after a count still on the phone that names
   a counted item (a sale, a delivery, a move, usage, Quick add, another count) waits for the count ("Waits for the stock count
   to be sent first."), so a count waiting on a refused new item never lets a later sale go ahead of it. A count that was
   refused holds back the later deliveries, moves and usage of its items until it is fixed, but not the sales (review of
   #1059, round 3: a day's sales never sit only on the phone). A count sent again as it was meets such a sale as the counter's
   own later sale, a clash the server refuses. A count fixed on the phone is made again later, so the server can no longer see
   the sale as after it (review of #1059, round 4): Fix therefore brings back empty, to be counted again, every counted item
   this phone sold, bought, moved or used after the refused count, as well as the items the refusal names, so no count typed
   before a sale is ever saved over it. The server holds the same line too (round 5), for own sales the phone no longer holds
   (made online, or on another device): a line Fix carries over keeps the times it was first counted in (`lines[].since`,
   the refused count's `occurred_at` and `online_as_of`), so every movement of that item since then is judged a clash, the
   counter's own included, whatever it is (a sale, a delivery, a move, usage, Quick add, a count; round 6), and a line with
   `since` is judged even without the count's own offline block; a line counted again is judged from its new count. A count with a carried line is reviewed on the
   phone and sent with those times, online too. A movement that nets
   to nothing (2 sold, 2 back) is no clash, except on a line with `since`, or when one of them is a count (issue #1828, ADR-258). The phone shows the refusal with Fix, which puts the counts back on Count stock,
   merged into a count in progress there (an item recounted there since keeps its newer count: the counts brought back are
   as old as the refused count), with the server's words naming the items to check; the items the refusal names come back
   empty, on the list, to be counted again (round 3), and so do the items this phone moved after the count (round 4); the
   person reviews and saves again against the balance now. A phone never online with this app has no server time of its last
   contact, so it does not review a count at all ("Connect once, then review the difference."). The
   count is made when its difference is reviewed on the phone, and keeps when the phone was last online as of that review,
   so a ping answered between the review and Save never moves the window past a colleague's sale (round 3).
4. **Dated the day it was made.** A count kept offline moves stock and posts its difference on the day it was made
   (`OfflineEntry.day`, the 7-day and backdate rules of ADR-067 decision 13), never the day it arrived, and is audited
   `retail.entry.recorded_offline`.
5. **A new item is counted, moved and used offline.** `POST /retail/stocktakes`, `/transfers` and `/usage` replace a temporary
   item id by the item it became before anything else (the key, the checks, the audit), as sales and deliveries do (ADR-151);
   an id unknown as either stays as sent and is refused by the route's own check, so online behaviour is unchanged. Count
   stock's New item here keeps the item offline and puts it on the sheet at once; Move stock and Damaged or used items list a
   new item in their pickers (`newItems`), the stock of a new item is not judged on the phone.
6. **A repayment of a kept advance.** A new advance carries a temporary id (`client_ref`, the form's key, new after each save).
   `POST /retail/advances` makes it once under it (a row of kind `advance` in `retail_new_record_refs`, `V162`; the same id
   under another key answers the advance already made), and `POST /retail/advances/{id}/repayments` resolves a temporary id in
   its path before anything else. Repay lists an advance kept on the phone, owing what was advanced less the repayments kept
   for it; the repayment names it in its route, waits for it ("Waits for the new advance to Test Owner to be sent first."),
   and goes after it. The outbox reads an entry's route as well as its body to know what it waits for. A refused advance stays
   in the outbox while it is fixed in its own form, under the same temporary id, so its repayment keeps waiting; the fixed one
   takes its place.
7. **Online only, said before.** A void of any saved record, a correction, a sale edit, a write-off, receiving or taking back a
   stock move, a return, a stock correction, an approval and a user or role change stay online: offline, the button that
   starts each is replaced by one plain line ("Deleting a sale needs the internet. It is not kept on this phone. Connect, then
   do it here."), and the screens that are wholly online (Approvals, Staff users, Branch roles, Take goods back, a stock
   correction) say it at the top and show none of their starting buttons offline (Approve, Reject, Invite someone, Change
   roles, Save the right quantity). Retail has no screen that closes a day: the till is closed by Banking, which is kept offline
   (ADR-067 decision 13).
8. **Same rules.** One outbox, oldest first, a key per entry, the chosen day kept and never changed, a refusal in plain words
   with Fix, a failed entry never holds up one that does not depend on it, a dependent entry says what it waits on, and a second
   kept change of the same record is judged against the first (a second repayment never more than what is left; a second count
   of the same items is measured after the first, the counter's own).

## Consequences

**Better:**

- Every daily entry of the staff app works with no data; what cannot is said before the person starts. The pilot shop's owner can
  leave AppSheet.
- A count made offline never undoes a sale someone else made meanwhile: it is refused and checked, not guessed.
- One more kind on the existing table; no new route.

**Worse:**

- A count is refused when anyone else moved a counted item after the phone was last online, even when that movement happened
  before the count on the shelf (a colleague's sale while the phone was offline but before the count, another phone's sale kept
  offline and sent late): the person checks those items again. Safe, sometimes one extra check.
- In a count's own window, the counter's own deliveries, moves or usage recorded after the count (made on another device, or
  online on the same phone after reconnecting) are not seen as a clash (only their own sales are, by the sale's time); on the
  same phone, those kept offline wait behind the count. Once a count is refused and fixed, every line it carries over judges
  all of the counter's own movements since the first count as a clash (round 6), so the gap is the first send only.
- A line Fix carries over and that is never counted again is refused again while its item has moved since the first count;
  the next Fix brings it back empty, as an item named in the refusal, and the Fix note says so.
- A count reviewed offline compares with the phone's last copy of the sheet; the server's figures decide.

**Watch for:**

- How often `stock_changed_since_count` is answered in the field: if busy shops see it daily, a per-line recount on the phone
  may be worth a later change.
