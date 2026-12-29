# ADR-136: The phone item picker holds the whole list and filters on the phone

## Status

Accepted (issue #999, pilot shop owner request of 2 Dec 2026). Amends decision 2 of ADR-135 (results load as the seller types). No
migration, no endpoint, no permission. Amended by ADR-156 (issue #1068): the rows are not all 56px; each drawn row is measured
and the window is laid out from those heights (decision 3).

## Context

The full screen picker of ADR-135 asks the server for each typed term (a 250 ms pause, "Searching", at most 50 rows, "Type more to
narrow"). The owner compared it with AppSheet, which loads every item before the first key and then filters as the seller types.
A shop with 1,167 items on a cheap Android phone, on a weak connection, should see all of them at once and every key should answer
at once.

## Decision

1. **The list is the copy the phone already keeps, where there is one.** The offline copy of ADR-067 (`offline/catalogue.ts`: the
   active items of each selling branch with their stock and prices, refreshed by `refreshCatalogue` every 15 minutes) is the list of
   the picker online and offline, for the branch in use. There is no second store and no second fetch. Opening the picker past 2
   minutes after the copy was made refreshes it through its own path (`refresh` of the offline context, only while online), and a
   sale, a stock change or an item change, which already invalidate `['retail', 'products']`, make the picker refresh the copy the
   same way (a small query that only a screen with the copy keeps active, refetched by that invalidation; it does nothing on mount).
   The list is that branch's items only, never another branch's stock. A branch whose copy is empty is still listed from the copy (no full read
   of the server for nothing). The offline context hands a second `refresh` the read already on its way, and a refresh invalidates no
   query, so the small query above cannot call itself again.
   **A screen with no copy for its branch** (Buy stock, damaged or used items, Move stock, orders, a store, a business whose person
   may not sell) reads the whole list when the picker first opens, not when the screen opens: `GET /retail/products` with
   `active=true` and the branch, 200 a page (the server clamps `limit` to 200, `CatalogueService.MAX_LIMIT`), the pages followed by cursor (a list is whole or the read fails: a page that fails, or a cursor the server repeats, fails the whole read, so no partial list is ever held, shown as complete or offered as the basis of "create a new item"), kept in memory under
   `['retail', 'products', 'all-active', branch]` for 30 minutes unused, fresh for 2 minutes, refreshed in the background on opening
   past that and by every write that invalidates `['retail', 'products']`.
2. **The phone filters.** The words typed match in any order, on the name and the code, ignoring case and accents (the folding of
   `fold.ts`, equal to the database's) and on the category too, since the box is labelled name, code or category. A name that starts with the first word, or a code equal to what was typed, comes first.
   Every key filters at once from the text in the box, not from the debounced term; there is no "Searching" and no limit of 50. The
   list shows in full before anything is typed.
3. **The rows are windowed.** Every row is 56px, so only the rows in view and six either side are drawn between two spacers, and
   5,000 items are about 25 rows in the page. Arrow keys move through the whole list. The rows are the short rows of ADR-135.
4. **When the list cannot be read.** For a screen with no copy, a read that fails on any page (page 4 of 6 included) is tried once more
   from the start; no page of a failed read is kept; with a list already held, that
   list stays in use, and with none the picker asks the server per term as ADR-135 decided (the saved copy's search serves when
   the phone is offline; when it must merge the items of every saved branch, because the branch has no list, the rows show no stock, since another branch's figure is not this one's). The sale's offline picker and Count stock filter their own lists the same way.
5. **Not changed.** A laptop (720px and wider) keeps the box with a list of 10 under it and the server's search; so does every other
   use of `ProductPicker` there. The focus, the history step and the keyboard height handling of ADR-135 are untouched, and so is
   Add: a pick goes through the screen's own `onAdd` with the time the list was read.

## Consequences

A screen with no copy pays one request per 200 items on its first open (6 for 1,167, 25 for 5,000), held in memory only; a business with tens of thousands of items would want the server search back above a size, which is not built.
Stock and price on the rows are as old as the list, and the list can be old: a refresh starts when the picker opens past 2 minutes, but
the rows shown until it lands are the held ones: for the offline copy, as old as the last successful refresh (the 15 minute cycle runs
only while the app is awake, so after the phone sleeps it can be hours); for a list held in memory, as old as its last read for as long as
the screen stays open (it is dropped 30 minutes after the screen closes); and unbounded offline or after a refresh that failed. The writes above refresh only the phone that made them. The sale itself
still checks stock and price on the server. For the same reason a miss is never taken from the held list alone: online, a search that finds
nothing in it is confirmed by one server search before the picker says there is no such item or offers to add one, and an item the
server has and the list lacks is shown and can be picked; offline, the miss stands and the offer is made from the copy.

Measured in real Chromium on 5,000 items (`layout/item-list.layout.test.ts`; a key's work is script, style and layout to two animation
frames after it, paint not in it; the median of 3 passes of a 16 key word is gated): the worst key is 5 to 19 ms at full speed and 17 to
44 ms with the CPU slowed 4 times, on both the query cache path and the sale screen's offline copy path, over the whole layout suite
running in parallel, four runs. Both gates are under 100 ms. Mounting the page with the offline copy (sort and folding of 5,000 items)
takes 62 to 114 ms and, slowed 4 times, 160 to 470 ms (gate 750 ms for the best of the mounts). These stand in for a cheap phone; they are not a real phone.

Since issue #1694 a key's work is the time the page's own thread worked, and not the time that went by, multiplied by 4 for a phone four times
slower than the machine. By the clock, with Chromium's own slowing, a busy CI machine failed pull requests that did not touch the picker. The gate
is still 100 ms for the second-worst key of the median pass. The suite also makes the list slower on purpose, once in script and once in layout, and
sees the gate fail, and holds the thread for 60 ms without work, and sees it pass. A page that really stands still at each key is caught by a loose
guard by the clock: 250 ms for the second-worst key of the best pass, not multiplied.
