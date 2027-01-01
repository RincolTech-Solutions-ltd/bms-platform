# ADR-258: A count is saved once, and leaves the sheet whoever is looking

## Status

Accepted (issue #1828, FR-RET-08). Builds on ADR-154 (counts on the phone) and ADR-158 (the owner approves a count).

## Context

Count stock keeps the count on the device until it is saved. The page took the saved numbers off the sheet when the answer came, so a person who
left the page during the save came back to numbers that looked unsaved. Saving them a second time made a new count, with the stock of that moment as
what the app holds. When something was sold between the two, the second save put the sold goods back into stock. A lost answer did the same.

## Decision

1. **The device notes which numbers each save took**, beside the count, under `<count key>.saves` in local storage: per save its id (the draft of the
   server, or the key of the entry on the phone), and for each item the moment its number was typed. A number typed again since is another number.
2. **When a save ends, the numbers it took leave the count kept on the device, whichever page is open.** An open sheet drops them at once and says
   "The count you saved has left this page". The person is told on the page, or in the app's own message when they have left it. What was typed
   during the save stays.
3. **While a save runs, the sheet the person comes back to says "Your last count is still being saved."** and its button waits.
4. **A save without an answer is asked about before its numbers go again.** Opening the sheet reads the count by its id. Before a new review the page
   asks the server to discard that count. Discard and commit take the same lock, so exactly one of them wins: discarded, it can never go in later, and the
   numbers are free, also of the time they carried; `stocktake_committed` means they went in, and they leave the sheet. The review ends there whenever
   a save turns out to have gone in, whoever found out first: this question, the one the sheet asked when it opened, or another tab. The sheet stays
   open while it asks, so the numbers and the times they were typed are taken together before the question; when one was typed meanwhile, nothing is
   reviewed, and the page says "Your counts changed. Review them again."
5. **When the server cannot be asked, the numbers carry the time of the first save** (`since`, ADR-154), so the server judges them against everything
   that moved since, the first save included. What moved is refused with `stock_changed_since_count` and counted again. For such a line any movement
   is a clash, also when the movements add up to nothing: one more counted and one sold since is 0 in the sum, and the piece is gone all the same.
   The server says each of the person's own entries as what it was, with its own quantity (a sale, a count saved earlier, another entry; issue #1874),
   and somebody else's as one sum, "(in and out)" when it is 0. Other lines go by the sum as before, except when a count is among the movements (somebody else counted one more
   and then sold one): a count puts the app right and moves nothing on the shelf, so it cannot cancel a sale out. This amends ADR-154 decision 3.
6. **A save tapped again is the same save.** A commit answered `stocktake_committed` is read and shown as saved. A count kept on the phone has one key per
   review. A count sent to the owner goes under such a key online too, so a lost answer never puts the same count before the owner twice.
   While the form of such a send may still hold it on the phone (an app that was closed during the send, or another tab; about 13 seconds), a new one
   waits: "Your last count is still being saved."
7. **Only what was sent leaves an open sheet.** Someone who sends to the owner can go on typing during the send. A box whose number is no longer the one
   that was sent keeps it, on the page and on the phone, also when the send is refused.

## Consequences

- On the server only the check of decision 5 changed (`StockRepository.movedSince`); there is no migration. The lock, the discard and the key were there.
- A carried line whose item was moved and put back (one sold, the sale deleted) is now counted again, where it used to go in. Safe, one check more.
- The notes are on the device. Somebody who saves on one phone and types the same count on another is outside this rule, as before.
- A sheet left during a save over a dead connection asks for a recount of the items that moved, where it used to take the numbers.
- A count opened with Finish it, never typed on this sheet, still leaves the sheet alone (issue #730).
- Tests: `count-saved-once.dom.test.tsx` goes through the real page: left during the save, answer lost, asked about twice,
  typed over meanwhile, offline, and sent to the owner. Its server judges moves as the real one does, which `RetailOfflineCountsAndAdvancesIT` tests.
