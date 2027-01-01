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
   numbers are free; `stocktake_committed` means they went in, and they leave the sheet.
5. **When the server cannot be asked, the numbers carry the time of the first save** (`since`, ADR-154), so the server judges them against everything
   that moved since, the first save included. What moved is refused with `stock_changed_since_count` and counted again. It is never saved twice.
6. **A save tapped again is the same save.** A commit answered `stocktake_committed` is read and shown as saved. A count kept on the phone has one key per
   review. A count sent to the owner goes under such a key online too, so a lost answer never puts the same count before the owner twice.

## Consequences

- No change on the server and no migration: the lock, the discard, the key and the `since` check were there.
- The notes are on the device. Somebody who saves on one phone and types the same count on another is outside this rule, as before.
- A sheet left during a save over a dead connection asks for a recount of the items that moved, where it used to take the numbers.
- A count opened with Finish it, never typed on this sheet, still leaves the sheet alone (issue #730).
- Tests: `count-saved-once.dom.test.tsx` goes through the real page: left during the save, answer lost, offline, and sent to the owner.
