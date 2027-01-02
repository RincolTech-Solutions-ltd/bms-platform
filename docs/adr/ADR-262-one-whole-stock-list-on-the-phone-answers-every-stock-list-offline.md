# ADR-262: One whole stock list on the phone answers every stock list offline

## Status

Accepted (issue #1391, asked by a pilot shop more than once since December 2026). Amends ADR-116 (decisions 1 and 4) and ADR-261 (decision 3).
No migration, no endpoint, no permission.

## Context

My stock said "This list is not on this phone yet. It shows when you are online." to an owner with more than a thousand items and several shops,
who had used it with internet the same day. Two causes:

- Every list is a read of its own: each shop, All shops, each category, each search, negative only. Only those opened with internet were kept.
- The daily reads share 2,000,000 characters, newest first, and a read that does not fit is left out whole. All shops of 1,500 items in 4 shops is
  about 1,000,000 characters, each shop's list half of that and more, and each search was kept like a list. So the list most needed went first.

## Decision

1. **One list is the source.** The list of My stock on All shops with no filter holds each item with its quantity in every shop the person may read.
   With no internet every other list is made from it: a shop from its quantities, a category, a search (the search rule of the items list) and negative
   only, on My stock and on Prices and stock. A person with one shop has that shop's list instead.
2. **Read without being asked.** The app reads it, with the categories its chips are made of, three seconds or more after it starts, after the items
   copy and when nothing else is being read; then whenever it is older than 25 minutes, looked at every 15 minutes, so in practice every half hour.
   It is the same read as the page's (one key, one function), so a list on screen is not read twice. It never shows an error, tries again as a page would and then after two
   minutes, and stops at sign-out and when the person or their rights change. It costs about 60 KB compressed for 1,200 items in 3 shops and 440 KB for
   5,000 items in 6 shops, each time.
3. **A record of its own.** It is kept in the store on the phone beside the daily reads (`stock:<host>|<user id>`), so nothing pushes it out, it pushes
   nothing out, and a daily read never writes it again. It may take 6,000,000 characters: 5,000 items in 6 shops, each with two packages, take 4,750,000. A longer list is
   not kept; its pages say "Your list of items is too long to keep on this phone. It shows when you are online.", and the single lists opened with
   internet are kept as before.
4. **The newest figure wins.** A stock list that was asked for after the whole list puts its figures in it, and the totals are added up again. What counts
   is which read started first (`read-order.ts`), not which was answered last: a long list comes in several pages. Of two copies put back from the
   phone the time decides. The whole list keeps the time it was read whole, so the time on the page is never newer than the figures. A list the phone
   holds itself stays when it is as new or newer, and a shop's own list that is newer is what its searches and categories are made from, so an
   item added since is found there; it is on All shops once the whole list is read again, at the next look. When the internet is back every list made on
   the phone is read from the server.
5. **A save costs little more.** After a save ADR-240 reads the changed items one by one. The whole list takes the row read for the shop of the save (the
   items copy of Sell, or the shop's list), and only that row. Nothing is asked for it alone when every shop the save names is read anyway. Otherwise
   (a price, which names no shop, or a shop with no copy on the phone) one row over all shops is asked for, after the other small reads, so no list on screen waits for it.
   While a page shows All shops it is read for as before. A read of the whole list that a save interrupts starts again after two minutes. The record
   is written at once when the list was read whole; changed rows are written at most every 5 minutes and when the app is left. A phone
   that stops dead in between has the figures of the last writing, under the time of the list.
6. **Searches are not kept, and neither is a list the whole one covers.** A shop's list is kept only while it says something the whole one does not. So
   the space of the daily reads is free for the sales and the rest.
7. **What the list does not hold is said, in one line.** Inactive items and closed shops: "Inactive items show when you are online." Which items are
   low or out is the server's to say (ADR-235: it depends on sales): the chip has no count, and opened it shows what the server said last, with when, or says that it
   needs the internet. The totals by category and by shop are added up by the server: the items are shown in their place. The buying price of one
   shop is the average of all the shops, and the page says so; for a person who may see it in some shops only the whole list has none, and the price is
   the one the shop's own list had.
8. **The rights are those of ADR-116.** The list is what the server answered this person. Made under other rights it is not shown, and goes. Where the
   owner keeps other shops' stock to each shop (`own_shop_stock_only`) no list names another shop's quantity. A buying price is there only when the
   server sent it. Signing out deletes both records.

Considered: a larger space for the daily reads (every list would still have to be opened once, and a busy morning would still push it out), keeping each
shop's list (several times the size for the same figures), and the quantities inside the items copy used to sell (another route, with one shop only).

## Consequences

**Better:** My stock and Prices and stock open with no internet on every shop, chip and search after one short time online, and nobody has to open them first.

**Worse:** the copy on a phone may be up to 6 million characters larger, and a phone that stays open reads the list every half hour. Writing it takes
about 2 ms at 1,500 items and 7 ms at 5,000, and reading it back 3 ms and 15 ms, measured on a laptop in Node with the same way of copying as the
browser's store; a cheap phone is several times slower. Both happen away from the first screen.

**Watch for:** a new filter on the stock lists must be added to `stockAsk` (`offline/stock-lists.ts`) and `madeFrom` (`offline/whole-stock.ts`), or it says offline that it is not on
the phone. `offline/read-cache.ts` is in the script the app starts with, so it imports the keys
of the stock lists from `offline/stock-lists.ts` and never `whole-stock.ts`, which brings the staff area's code (`shell-pack.test.ts`). The start script had come within
a thousand characters of the size at which a pack is closed, so the pack of the shell (ADR-150) is now kept whole at any length. Two tabs of one person write the same record, and the last one stands. Only a person whose phone keeps reads (ADR-116) has the list: who may
read stock but neither sells nor records anything has no copy, as before.
