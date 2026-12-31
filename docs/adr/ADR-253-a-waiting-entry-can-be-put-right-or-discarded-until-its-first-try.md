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
2. **Fix and Discard, the same two words as on a refused entry**, under Saved on this phone and in the list behind the dot. Fix opens the form on what was typed, under a new
   key. A new item, category, unit, supplier, customer or beneficiary is changed where it stands and keeps its temporary id, so what uses it stays right. Discard asks
   first: "Discard this entry? It was not sent yet, so it is not recorded."
3. **Where it cannot be done, the entry says why.** "It cannot be changed while it is being sent." "It may already have reached the server, so it cannot be changed here." No
   new entry is offered in that place, because that is how one is recorded twice.
4. **Sent or taken off, never both.** Before a try the engine marks the entry as on its way, in one step on the phone, and sends what is there at that moment. Fix, Discard and the
   change of a new record are each one such step too, and judge again inside it. So of two tabs, or of a tap and a send at the same moment, one wins. When the send wins the person
   reads "It was already on its way, so it was not changed. When it is recorded, you can change it in its list." What was taken off leaves its sign (ADR-251 decision 6), and
   nothing is kept on the phone again under its old id.
5. **Nothing typed is lost.** Fix writes the draft in the form first, reads it back, and only then takes the entry off. With no room on the phone, or with other work in that form, the entry
   stays as it was and says so. An app that closes in between leaves the entry waiting and a draft beside it, under another key, that the seller sees when they open the form.
6. **What others on the phone use stays.** A new item that a waiting sale sells cannot be discarded: the server would refuse the sale, whose money was taken. Its name and price can be put
   right. An advance with a kept repayment, or a delivery with wholesale prices that wait for it, cannot be changed at all before it is sent. The other way round, nothing is
   saved on the phone that names a record that was just discarded: "Not saved. Test Soap was discarded on this phone. Take it off, then save again."
7. **A sale has neither.** The goods are gone and the money is in the till. Only a manager discards a sale, with a reason (ADR-067 decision 8), and a seller who could take one off the phone
   could keep the money with no trace. The list says "A sale cannot: change it in Sales once it is sent." Money entries other than a sale follow the rule of
   the refused ones: their maker may discard them.
8. **Two copies of one sale at the very same moment (issue #1803).** The second one finds the `Idempotency-Key` taken by another request. The server now looks once more for the recorded sale of that
   `client_sale_id`. When it is the same sale it answers with it, as for any later copy. When it differs it answers `client_sale_conflict`, as before. The report to
   the server that healed this until now stays for older phones.
9. **A customer named only on the copy that came second (issue #1803)** is said, not added: "It was recorded without the customer, so it is not in that customer's sales.", as a
   message, on the receipt and under Sent in the last day. To change a recorded sale behind the seller's back, from a phone that may be hours late, could undo what
   somebody else put right in Sales meanwhile.
10. **A line in the item's own unit is a line without a unit (issue #1803)** when the server compares two copies of a sale. What is charged is not touched.

## Consequences

- A wrong amount typed with no internet is put right in three taps, and only the right one ever reaches the server.
- A phone that shows a connection but has no internet behind it uses up the first try, and the entry can then no longer be changed on the phone. This is the price of
  never recording twice.
- Whoever discards an expense that was never sent leaves no trace on the server, as with a refused entry until now. The server never knew of either.

## To watch

- A tab with an older version does not mark an entry in one step and does not look for the sign. Beside such a tab an entry that was put right in the new one could still go as it was,
  if it had been read just before. It ends with the update of that tab.
- An app that closes in the middle of a send leaves the entry as on its way. The next start sends it again under its key, and it can no longer be changed.
