# ADR-136: The phone item picker holds the whole list and filters on the phone

## Status

Accepted (issue #999, HATS owner request of 2 Dec 2026). Amends decision 2 of ADR-135 (results load as the seller types). No
migration, no endpoint, no permission.

## Context

The full screen picker of ADR-135 asks the server for each typed term (a 250 ms pause, "Searching", at most 50 rows, "Type more to
narrow"). The owner compared it with AppSheet, which loads every item before the first key and then filters as the seller types.
A shop with 1,167 items on a cheap Android phone, on a weak connection, should see all of them at once and every key should answer
at once.

## Decision

1. **On a phone the picker reads the whole list once.** `GET /retail/products` with `active=true` and `branch_id`, 200 a page, the
   pages followed by cursor (`retail.listAllProducts`), name, code, unit, price and the stock at the branch. It is a React Query
   entry under `['retail', 'products', 'all-active', branch]`, so it is kept in memory, read while the screen with the picker is
   open (before the picker is tapped), and read again by every write that already invalidates `['retail', 'products']` (a sale, a
   restock, a count, a transfer, an item change). Fresh for 2 minutes: opening the picker past that refreshes it in the background,
   and the old list stays on screen until the new one is in. It is held 30 minutes unused.
2. **The phone filters.** The words typed match in any order, on the name and the code, ignoring case and accents (the folding of
   `fold.ts`, equal to the database's). A name that starts with the first word, or a code equal to what was typed, comes first.
   Every key filters at once from the text in the box, not from the debounced term; there is no "Searching" and no limit of 50. The
   list shows in full before anything is typed.
3. **The rows are windowed.** Every row is 56px, so only the rows in view and six either side are drawn between two spacers, and
   5,000 items are about 25 rows in the page. Arrow keys move through the whole list. The rows are the short rows of ADR-135.
4. **When the list cannot be read.** A read that fails once is tried once more; with a list already held, that list stays in use. With
   none, the picker asks the server per term as ADR-135 decided, and the offline copy of the phone's catalogue (ADR-067) serves when the
   phone is offline: the sale's offline picker lists the whole saved list the same way. Count stock filters its sheet the same way.
5. **Not changed.** A laptop (720px and wider) keeps the box with a list of 10 under it and the server's search; so does every other
   use of `ProductPicker` there. The focus, the history step and the keyboard height handling of ADR-135 are untouched, and so is
   Add: a pick goes through the screen's own `onAdd` with the time the list was read.

## Consequences

The first read of a large catalogue costs one request per 200 items (6 for 1,167, 25 for 5,000) and is held in the phone's memory only,
not stored on it; a business with tens of thousands of items would want the server search back above a size, which is not built.
Stock and price on the rows are as old as the list (at most 2 minutes at opening, and refreshed by the writes above); the sale itself
still checks stock and price on the server.
