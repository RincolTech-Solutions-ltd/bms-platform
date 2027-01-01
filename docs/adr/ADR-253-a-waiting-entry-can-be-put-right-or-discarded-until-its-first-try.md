# ADR-253: A waiting entry can be put right or discarded until its first try

## Status: Accepted

Issues #1741 and #1803. Amends ADR-067 decision 13 (e) (Fix and Discard were for a refused entry only) and corrects ADR-251 ("To watch", the two
copies at the very same moment). Web app, and one read in the server. No migration, no new route, no permission.

## Context

A seller with no internet saves an expense of 50,000 that should be 5,000. The phone says "Waiting to be sent" and offers nothing. They have to wait for the
internet, let the wrong amount be recorded, and then find and correct it. Or they enter the right one too, and both are recorded.

A refused entry already has Fix and Discard, because the server said that it did not record it. A waiting one has no such answer. What it has is what the phone
knows: whether anything ever left it. Three things make that hard to say:

- A try with no answer may have arrived. So may one that a form sent before it left the entry to the outbox, and one that ended with the app.
- The outbox sends by itself, at any moment, so also while the seller has the question in front of them.
- Two tabs share one list on the phone, and each has its own copy of it in memory.

## Decision

1. **Only what was certainly never sent.** `neverSent` in `offline/outbox.ts` is the one place that decides. An entry is unsent while it waits, no form sent it, and
   every try was made with no network at all, before and after the try. Everything else counts as sent: a try without an answer, also when the phone was
   connected and only the internet behind it was gone; an answer that is no answer (the server busy, or a newer app needed); an entry once refused and sent again;
   and an entry kept by an older version that has tries and does not say how they went. So a mistake is on the side of "it cannot be changed here", never of a second one.
2. **Fix and Discard, the same two words as on a refused entry**, under Saved on this phone and in the list behind the dot. Fix opens the form on what was typed. A new item,
   category, unit, supplier, customer or beneficiary is changed where it stands and keeps its temporary id, so what uses it stays right. Discard asks
   first: "Discard this entry? It was not sent yet, so it is not recorded."
3. **Where it cannot be done, the entry says why.** "It cannot be changed while it is being sent." "It may already be recorded, so it cannot be changed
   here. Once it is sent, you can change it in its list." No new entry is offered in that place, because that is how one is recorded twice.
4. **Sent or taken off, never both.** Before a try the engine marks the entry as on its way, in one step on the phone, and sends what is there at that moment. Fix, Discard and the
   change of a new record are each one such step too, and judge again inside it. So of two tabs, or of a tap and a send at the same moment, one wins. When the send wins the person
   reads "It was already on its way, so it was not changed. When it is recorded, you can change it in its list." What was taken off leaves its sign (ADR-251 decision 6), and
   nothing is kept on the phone again under its old id.
5. **An entry that is being changed stays on the phone, and is not sent.** Fix marks the entry with the key of a form (`fixing`), and then writes the draft in that form under this key. An app that dies in between leaves a marked entry, which Fix opens again, and never a filled form beside an entry that still goes. It stays in the
   list as it was: "You are changing this entry. It is not sent until you save the change." So it is as safe as while it waited: it is there after a sign-out, a day later, on a closed app, and for
   its maker alone, while the draft in the form is not. The list and the dot count it as one that needs attention, and a sign-out says which entry is not finished. **Send as it was** leaves
   the change. Saving the form writes the changed entry and takes the first one away in one step of the phone's store, so there are never two and never none, also
   when it was opened in two tabs. With no room on the phone the mark is taken off again; with other work in that form nothing is marked; and the entry says so.
6. **What others on the phone use stays.** A new item that a waiting sale sells cannot be discarded: the server would refuse the sale, whose money was taken. Its name and price can be put
   right. An advance with a kept repayment, or a delivery with wholesale prices that wait for it, cannot be changed at all before it is sent. The other way round, nothing is
   saved on the phone, and nothing goes from a form, that names a record that was discarded, in this tab or another. The store looks for the sign in the step that adds the entry (`addItem`), not in what the tab
   last read. The wholesale list that a discarded delivery was to make leaves its sign too, unless another entry makes the same one: "Not saved. Test Soap was discarded on this phone. Take it off, then save again."
7. **A sale has neither.** The goods are gone and the money is in the till. Only a manager discards a sale, with a reason (ADR-067 decision 8), and a seller who could take one off the phone
   could keep the money with no trace. The list says "A sale cannot: change it in Sales once it is sent." A seller who may not change
   sales reads "A sale cannot: once it is sent, ask a manager to change it." Money entries other than a sale follow the rule of
   the refused ones: their maker may discard them.
8. **Two copies of one sale at the very same moment (issue #1803).** The second one finds the `Idempotency-Key` taken by another request. The server now looks once more for the recorded sale of that
   `client_sale_id`. When it is the same sale it answers with it, as for any later copy. When it differs it answers `client_sale_conflict`, as before. The report to
   the server that healed this until now stays for older phones.
9. **A customer named only on the copy that came second (issue #1803)** is said, not added: "It was recorded without the customer, so it is not in that customer's sales.", as a
   message, on the receipt and under Sent in the last day. To change a recorded sale behind the seller's back, from a phone that may be hours late, could undo what
   somebody else put right in Sales meanwhile.
10. **A line in the item's own unit is a line without a unit (issue #1803)** when the server compares two copies of a sale. What is charged is not touched.

11. **The changed entry keeps the time of the first one**: when it was made, and when the phone was last online then. So a banking or a withdrawal of the evening that is put right after midnight stays on its
   day, and a delivery stays before the sale of its goods. Its own day asks for no reason. Only another day chosen in the form gives it a new time. A stock count has the time of its own review, as always.
12. **Fix loses no choice.** What the form gets is what the entry holds: the money and how it was paid, the shop, the day, the supplier or the customer, also where the form had filled it in by itself, such as the
   cash to bank or the shop in use. Add many items is given only the rows that are in the entry. A list kept by an older version does not say how it was paid, so that is read from the entry: with no `paid_from` it is
   stock the shop had, never a purchase. When another shop is in use, Fix goes to the shop of the entry (see 13). Stock used keeps the place where it was recorded. Savings are the exception: an amount left to the suggestion is the
   suggestion of the moment of saving, because the server takes no older one. When it is another one by then, the form says both beside the amount, and someone who may change the amount can type the first one. A payment on a sale that is counted when the buyer pays is the other: saved
   again on a later day it is dated that day (ADR-043). The note at the top says so before it is saved, and what Send as it was does: the server keeps the day the
   money was taken when that is one day back, so only if it is sent today, or older for someone who may enter earlier days (ADR-152 decision 2). For anyone else an older day is refused, and the note says that too.
13. **Fix never opens the form of another shop (issue #1815).** The form of one shop has its draft under that shop, so with another one in use it would open empty, and the entry could be typed a second time.
   When Sell holds a count that is not saved, the shop cannot be switched; when the person no longer has the shop, it is not theirs to switch to. In both cases no form opens, the entry stays as it is, not
   marked, and says why and what to do. The owner is not told to ask the owner: a shop that is not theirs
   any more was closed, so they are told to reopen it. It is asked first whether the shop can be switched (`branchHeld`), and it is switched only as the form opens: a Fix that opens no form, because the entry was on its
   way already or the phone has no room, leaves the person in the shop where they were. `chooseBranch` answers false when the shop is not in use after it.
   Sell may begin to hold the shop between the question and the switch. So the steps for a refused entry are: keep its draft in the tab, switch the shop, take the entry off the phone, open the form. **No form reads the draft before the entry has left the phone** (`holdDraft`), whichever
   page opens meanwhile, or the entry could stand in the list and in a form at once and be saved twice. When the switch is refused or the entry cannot be taken off, the draft goes, the entry stays in the list and says
   why, and what was typed in that form before or meanwhile stays (`dropHeldDraft`). One that
   waits is on the phone all along: it stays marked, and the next Fix opens it.
   **The page of the form may be open already.** A form that is on the screen reads the draft when it is told of it (`sayRestored`). What reads it only as it opens (Count stock, the price of an item) is opened
   again, and what stands in the place of a form (the last one is saved, or waits on this phone, or the two buttons of a sale) makes way for it (`useWhenRestored`).
   **While a save of that form has no answer yet, Fix does not open it.** The entry says so ("Wait a moment, then tap Fix again."), and nothing is marked, switched or taken off (`beingSaved`); a save that begins while Fix is at work ends before the form opens (`savesEnded`).
14. **To the one who just discarded it, "Discarded. It is not sent." (issue #1815)** "This was discarded already" is for an entry that another tab or an earlier visit discarded.
15. **A refused payment is changed where it stands too (issue #1829).** Its form is there only while something is owed, so an entry that left the list with Fix could end where nobody saw it. A payment of a sale, a
   payment on account and a repayment that the server refused for certain (`refusedPayment` in `offline/outbox.ts`) is therefore marked by Fix as in 5, and stays until its change is saved or it is discarded. While it is
   marked no tab with this version sends it, also not by Send again, which judges in one step on the phone. A tab that still has an older version does not know this and can send it again. Then the mark counts no more: Save in the form is refused
   with "It was already on its way, so it was not changed", and nothing goes twice. **Leave as it was** takes the mark off and sends nothing. One that may already be recorded cannot be marked, so it is never opened under a new
   key. Whether its form shows is worked out from the entry as it is now and from what is owed now, never kept from the tap on Fix. With no form, the page names the payment and offers Discard. Other refused entries leave the list with Fix as before: their form is always there.
   **Its time.** The changed payment keeps the time of the first one (11), so money taken yesterday is not moved to today without a word. The exception is a payment refused for that time: the phone's clock was behind
   (`offline_clock_behind`), it was kept for too long (`offline_entry_too_old`), or the phone had never been online before (no `online_as_of`). With the same time it would be refused for ever, so its change is an entry of now, with a
   fresh `online_as_of` (`refusedForItsTime`, from the codes of the server). "Now" is the time of the server where it is known (ADR-257), because the clock of the phone may still be wrong. The form says "It will be saved as an entry of today.", or, when it gives an
   earlier day, "It will be dated 7 Dec. Check the date before you save it."; for a repayment that day asks its reason again. A day whose till is closed (`offline_day_closed`) is not such a refusal: that time is right, and stays.
16. **Fix stays on the page where the form is (issue #1844).** Under Saved on this phone the form stands right there, so Fix only takes that panel away: it moves to no other address, and it does not do what Done does, such as
   leaving the page. Before this the payment form took Fix for Done: the page stepped back while Fix moved on, and whichever came last won. In the list behind the dot Fix first closes the list and takes the list's own step off the
   history (`leaveOverlayStep`), and then opens the address of the form, unless a form of that name is on the screen already (`formOpen`). A payment of one sale remembers the page it was taken on: the Record payment page with its
   sale (`?sale=`), which also opens with no internet, and not the page of the sale, which often does not. One that was kept by an older version still opens the page of its sale. That page, and the Record payment page while its
   figures cannot be read or customer accounts were switched on since, names the payment, as in 15.
17. **An app that closes in the middle of Fix (issue #1824).** The draft of a refused entry that is being taken off the phone says which entry it is of (`fixes`), in the draft itself, so it goes along to the tab that takes the work over. As long as
   it says so no form reads the draft, also after a restart. The next start finishes it (`useFinishFix`): the entry leaves the list, its form has it, and the app says "An expense of UGX 400 that you were fixing is in its form. It is not saved yet."
   When the entry had left the phone already, the draft is all there is of it, and the form gets it. When another tab discarded it, the draft goes. When the phone cannot take it off, its form is that of a shop that is not in use, or it may be
   recorded by now (another tab sent it again and had no answer), the draft goes and the entry stays in the list, as it is offered there. When it is gone and the phone has no sign of why, its form has it and says "The app closed while you were fixing
   this. Check the list before you save it: it may be recorded already." (`lookFirst`), until it is saved or cleared. So it stands in one place, whichever step the app closed at.
18. **After Send as it was, a payment shows Saved on this phone again (issue #1824)**, with Fix, Discard and Done, and so does a refused one after Leave as it was. Before this a fresh form for the rest of the debt stood there, which looks like a last
   step and takes a second payment. It holds for a payment of a sale, a payment on account and a repayment, also when it was left in the list (`useWhenLeft`). Other forms are empty after it, as before.
19. **Savings opened with Fix for a day that has savings already (issue #1827)** cannot be saved. The form says so with the amount, and **Clear this form** empties it. A waiting one that is being changed has Send as it was in its own note.

## Consequences

- A wrong amount typed with no internet is put right in three taps, and only the right one ever reaches the server.
- A phone that shows a connection but has no internet behind it uses up the first try, and the entry can then no longer be changed on the phone. This is the price of
  never recording twice.
- An entry that nobody finishes stays on the phone, unsent, until its maker saves, leaves or discards it. That is why the dot shows it as needing attention.
- While a delivery is being changed, a sale of its goods, or at the wholesale list that it makes, does not wait for it: the money was taken, and the server records the sale with the stock it knows. A count being changed holds nothing back either.
- The rows of the open list stay in their places while entries go, and one that was sent stays there until the list is opened again, so no button moves under a finger.
- Whoever discards an expense that was never sent leaves no trace on the server, as with a refused entry until now. The server never knew of either.

## To watch

- A tab with an older version knows no mark. It sends the copy it holds in memory, writes that copy back without the mark, or sends an entry although the mark is on it. So the step that marks an
  entry also writes a sign `changing` under the key of the form (`settled:<scope>`), which the older version leaves alone. A save under a key with that sign, for which no unsent entry carries the mark any more, is
  refused by `addItem`, with and without internet: "It was already on its way, so it was not changed. When it is recorded, you can change it in its list." What was typed stays in the form, and a new entry is a
  choice of its own. So the entry is recorded once, as it was. Every form shows these words, and a way to a new entry.
  A stock count is the exception: a count sets what is there, so one saved after the first went is right as a count of its own, and it is kept. The page says "The first count was already sent. This is saved as a new count." What is left is one moment: the older tab has just read an entry from the phone to send it, and in the milliseconds before it writes it back
  the change is saved. Then both are recorded. It ends with the update of that tab.
- An app that closes in the middle of a send leaves the entry as on its way. The next start sends it again under its key, and it can no longer be changed.
