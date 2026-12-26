# ADR-233: The stock forms work like Sell, and packages are asked before the prices

## Status

Accepted (issue #1508, part of #1501). Amends ADR-174 decision 3 (the place of the package question on Quick add) and the words of the
package question in ADR-106. No migration and no change on the server.

## Context

The check of all pages on 25 Dec 2026 found that Buy stock, Quick add, Count stock, Move stock and Usage each had their own search, their
own line and their own buttons. The search said no price on four of them and no stock on two. Buy stock drew boxes inside boxes. Quick add
asked for boxes or cartons last: a person who buys by the carton had typed the price, the pieces and the payment before the form said it
could take a carton, and then had to go back. A shop that buys cable or cloth by the roll was not told that a roll is a package too.

## Decision

1. **One search.** Buy stock, Move stock, Usage and Count stock show each match as Sell does: the price, what the branch holds, and Out
   of stock or Low (`PickerRow` and `PickerOption` in `ui.tsx`). Which items match is not changed.
2. **What a person may see does not change.** Buy stock asks for the stock of the branch in use only where the person may read stock
   there; anyone else sees the price alone. On Count stock the stock, Out of stock and Low show only to whoever sees the app's number on
   the count itself (ADR-157), and it is that number; whoever counts blind sees the price alone. The count sheet does not say at what
   quantity an item is low, so that comes from the item list, read when the search is first used and only for whoever sees the number.
3. **Buy stock takes its prices from the server while online.** The form writes the selling price it was given back to the item, so a
   price from the copy on the phone, which may be some minutes old, could undo a change made elsewhere (`live` on `ProductPicker` and
   `ScanBar`). Offline it uses the newer of the two, the list this screen has read or the copy, by the phone's own clock
   (`Catalogue.readAt`), and an item read later still, in another search, brings its prices. The copy alone is used only when nothing
   newer was read, so a price changed elsewhere since then is still not known offline.
4. **One line.** The lines stand in one card (`.line-cards`), each with the head of a sale's line (`LineHead`: the name, what is left, the
   cross) and minus and plus around the quantity. Buy stock asks Bought by as Sell asks Sell by, with "Last paid" and the last buying price of each unit
   for whoever reads buying prices.
5. **Packages before prices.** Quick add asks "Do you also buy or sell it in boxes, cartons or rolls?" right after the single unit and
   before the prices, the stock and the payment, so the buying price is asked in the unit the person buys in:
   Buying price per (the piece or the package) stands before the price, with its title in sight.
   Pressing it once a price is typed clears that price and says so (ADR-174), as the form cannot tell which unit it was right for. The
   stock is counted in single units. Every package question names rolls.
   What is sent, and how a carton price becomes a piece cost, is unchanged (ADR-174).
6. **What is needed now and then is folded.** The receipt photo, the note of a move and Clear are one row each under the payment
   (`FoldedRows`, ui-rules rule 66). On Buy stock the Supplier stays the last field before Save (ADR-084).
7. **The button says what it does.** Quick add's button carries the amount that is paid, and Usage says Record usage or Record damage.
8. **A barcode is never a quantity.** Usage takes scans now, so a barcode a hand scanner types into a quantity is looked up and the
   quantity goes back to what it was, as on Count stock. So is one scanned with the cursor in Reason or on a button of a line, which is
   then not pressed. Enter in a quantity or in Reason never saves, and a number of eight digits or more is refused.
   Plus on an empty quantity gives 1 on every form.

Count stock, Move stock and Usage take no money, so they have no question about payment.

## Consequences

**Better:** a person who can sell can also buy, move and count. Fewer presses to a carton price. A pack scanned on Usage counts what it holds.

**Worse:** the cost of one package on Quick add shows only once the buying price under it is typed. The receipt photo is one press further.

**Watch for:** Quick add does not offer Bank, which Buy stock does, because the server does not take it there (ADR-174 decision 5).
