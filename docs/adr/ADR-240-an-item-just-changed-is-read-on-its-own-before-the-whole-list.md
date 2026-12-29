# ADR-240: An item just changed is read on its own, before the whole list

## Status: Accepted

Issue #1603. Builds on ADR-067 (the items copy for selling offline), ADR-116 (the figures kept for reading offline), ADR-136 (the phone's
item picker) and ADR-235 (what is low and out). No migration, no new route, no new permission.

**Amended by issue #1618 (29 Dec 2026):** the item search and the pictures of Sell say Reading again too (decision 5), and the totals of Stores and
shops wait for a new filter as well (decision 6).

## Context

After adding stock on slow internet, a shop owner with a long list of items waited long for the quantity to change. The server had recorded
it at once. After a save the app reads its lists again, and a list of stock is read whole: page after page of 500, one after the other, and no row
changes until the last page is in. That is about 640 kB, some 13 seconds at 400 kbps, while the old quantity stood with nothing to say so.
The copy of the items for selling offline could be loading on the same line. Every change of stock had the same wait: a delivery, Quick
add, a move, a count, a correction, a sale, a return, usage, and each of them undone.

There was a second fault. A list on its way for the first time was not stopped by the save, so it could come after it with the old number.

## Decision

1. **A save is noticed in one place.** Every write leaves through the API client (`api/client.ts`), from a screen or from the outbox of
   entries kept on the phone. When the server has confirmed one that changes stock or prices, `api/saved-items.ts` tells which items its
   answer names. An undo, a void, a changed record or a quotation made a sale, whose answer does not name them all, is looked up in the
   records on the phone; a list of items sent in at once names the items it added to by code. A refusal, a save that waits for approval, a
   count not yet committed and the trial run of a list change nothing. A fault in reading the figures again never makes a confirmed save
   look refused.
2. **Only those items are read, from the routes the lists come from.** Each is found by its code, so the row that comes back is the very row
   the list will hold: its quantity, what is kept for orders, its prices and each shop's balance. Nothing is worked out on the phone, so two
   people selling at once cannot leave a wrong number. The row replaces the old one in every list held in memory (`offline/item-figures.ts`),
   on screen or not, and in the copy kept for reading offline. The list on the screen comes first, then the lists of the shops the save
   names, six reads at a time and 30 at most for one save. A list that got none keeps the mark of decision 5 and is read whole when opened.
3. **The small reads go before the whole lists.** A whole list, the lists of what is low and out, and the items copy wait for them, for
   3 seconds at most.
4. **A list that left before the save is stopped and asked for again.** Saves and reads are put in order by counting steps in the app, never
   by the phone's clock. A small read of an item that was saved again meanwhile is dropped for the later one.
5. **A row never passes an old number off as new.** From the save until its new figures are here it says Reading again under the quantity.
   If the small read fails it goes on saying so until the whole list is in. More than 20 items in one save are not all read one by one: the
   others wait for the list with that word. So does an item left out by the 30 small reads of decision 2.
   Every place that shows how many there are by the items copy says it (issue #1618): the item search, on Sell and on every form that shows
   the quantity, with and without internet, in place of Out or Low; a picture on Sell, in place of Out of stock or Only N left; and the page of
   an item shown from the phone. An item put on a line meanwhile goes without its quantity, so the line says nothing by the old number.
   A screen that shows the copy has it read again while items of it wait, also when it was opened after the save (`offline/copy-follows.ts`).
   Only an item the copy holds is a reason to: one switched off is in no later copy, so it never makes a sale read the copy again. When
   that read fails it is tried once more after 10 seconds. After that the next save, the internet coming back or the 15 minute timer asks.
6. **One quiet line says that the rest is being read:** "Reading the rest of the list again." The counts of Low and Out show no number while
   a row is newer than the list they come from (ADR-235), and the totals of Stores and shops are not shown until the whole list
   is in, also when that read fails or waits for the internet: one line then says that they come with it.
   After a change of the search or of the filter they are not shown until that list is in, as the rows still there are those of the last one
   (issue #1618).
7. **A list keeps its own time.** One new row does not make the others newer, so the list stays marked to be read again, and a copy
   saved on the phone is still called a saved copy. The mark stays when the screen is left before the whole list is in.
8. **In the items copy only the quantity is changed.** Its prices are all of one time, `prices_as_of`, which goes with an offline sale and
   by which the server judges the price (ADR-067 decision 6). A new price comes with the next whole copy, asked for after the save as before.
   While the Items page shows the copy (ADR-067 decision 15), a row whose price a save has changed since says Reading again until then.
   Every copy that comes is held against the saves made while it was on its way: a quantity read since stands, and for an item not read
   since the copy is read again, three times at most in one refresh.

## Consequences

**Better:** the new number shows within one small request, however many items the shop has. Entries kept on the phone show on the stock
lists as soon as they are sent, which they did not before.

**Worse:** a save asks for one small answer more for each item and each kind of list held on the phone, 30 at most. While the outbox sends
many entries, each one starts the lists on their way over, so a page opened for the first time then waits until the last is sent.

**Watch for:** an item added for the first time is in no list yet, so it comes with the whole list. A request approved on the Approvals page
does not name its items, and there the lists are read when they are next opened. A new list of items must be given its scope in `scopeOfKey`,
or it keeps the old wait. A route that took several item ids would make one request of a long delivery; it needs a change on the server and
was left until long deliveries prove slow.
