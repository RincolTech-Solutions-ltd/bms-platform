# ADR-152: Payments, price changes and advances are kept on the phone offline

## Status

Accepted (issue #1055, second slice; the pilot shop's owner's report of 7 Dec 2026: "the app should allow you to add even if you are
offline. same should apply to sales, expense, purchases, savings and all entries"; the owner leaves AppSheet only once every
entry works with no data). Amends ADR-067 decision 13 (the daily entries kept on the phone) and NFR-OFF-04 again; builds on
ADR-151 (a record made offline has a temporary id the server resolves), ADR-137 decision 8 and the #1041 pattern (a refusal shown
on the entry, with Fix, and the entry never dated again by the phone) and ADR-116 (the lists kept for reading offline). No
migration, no new endpoint and no new permission.

## Context

After ADR-151 the outbox carried sales, expenses, savings, banking, withdrawals, deliveries, stock moves, usage, Add many and a
new item. Every other write still needed the network. The ones a shop makes every day, with no data, were:

- a payment on a credit sale (from the sale and from Credit sales), a payment on a customer's account and its reversal;
- a price change on Items;
- an advance to the owner or staff and its repayment;
- a stock count.

Each is already guarded by the server: the payments and the advances take an Idempotency-Key, a price change takes If-Match.
What was missing was a day for an entry made offline (a payment's "dated today" rule would refuse one sent the next morning), a
key on a price change (an answer lost after the change was made would come back as a version clash), and the forms keeping
their work on the phone.

## Decision

1. **The same outbox, the same rules.** A payment on a credit sale (`POST /retail/sales/{id}/payments`), a payment on a
   customer's account (`POST /retail/customers/{id}/payments`), its reversal (`.../payments/{payment_id}/reverse`), a price change
   (`POST /retail/products/{id}/prices`), an advance (`POST /retail/advances`) and a repayment (`.../advances/{id}/repayments`)
   made with no network, or whose answer is lost, are kept in the outbox of ADR-067 as entries of their own kind, each under the
   form's Idempotency-Key, sent oldest first, one at a time. A refusal is shown on the entry in the server's words with Fix, Send
   again and Discard (#1041 pattern); a refused entry never holds up the ones after it.
2. **Entries of a day keep their day.** The payments, the advance and the repayment carry the `offline` block of ADR-067
   decision 13 (when made, when last online), outside what the key covers. The server dates them by when they were made, judged
   as every entry kept offline is (a clock behind refused, older than 7 days the owner's), and audits them as
   `retail.entry.recorded_offline`. A payment keeps the `paid_on` chosen in the form; with none it is the day it was taken.
   The offline block is the client's word, so on a sale counted when the buyer pays (ADR-043) the rule "a payment is dated
   today" counts from the day it was taken only up to one day back (`OfflineEntry.PAYMENT_DAYS_BACK`): a payment taken with
   no data yesterday and sent this morning keeps its day and is never refused as backdated; an older offline day counts only
   for a holder of `retail.entry.backdate` at the branch (the owner, who may backdate a payment online too) and is otherwise
   refused `backdated_payment` as before, shown on the phone with Fix (review of #1057: a crafted block cannot move revenue
   into an earlier period). Nothing is dated again by the phone or by the day it arrives.
3. **A price change and a reversal have no day.** They go exactly as sent online. A reversal is the whole-receipt reversal
   of issue #196, kept offline because the owner asked for every entry to work with no data (the stored #1055 brief names
   payment reversal); it is safe against the state the phone did not see because the server judges it under the receipt's
   lock when it arrives: a receipt already reversed, one whose sale was written off (`payment_not_reversible`) or one the
   person may no longer reverse is refused, shown on the phone, and never applied blind. The account page says so before
   Reverse is pressed. A void of a sale, an expense or another record stays online (decision 6). A price change carries the version it was made
   against (`If-Match`) and now takes an optional Idempotency-Key: under a key it is made once, and the same change sent again
   (a lost answer) is answered again, never refused as a version clash by its own first send. A change made against a version
   the server no longer has (someone changed the price since) is refused, 409 `version_conflict`, and the phone says so plainly
   ("The price of this item was changed after this change was made on the phone ... Tap Fix"); Fix opens the item's price form
   with what was typed, on the price the server has now. A newer price is never overwritten by an older change sent late.
   While a price change or a delivery of the item is still on the phone (waiting, or refused and not fixed), the price form
   says so before anything is typed and saves nothing, since that entry moves the item's version when it is sent and a change
   made now would be refused by this phone's own earlier entry. A price change refused as stale offers no Send again (it would
   be refused again) and Fix only online, on the price the server has now. While it may already be recorded Send again is offered all the
   same, as for every entry (ADR-067 decision 13(e)): it is the only way on until the second refusal.
4. **What a form needs is kept for reading.** The read copy of ADR-116 also keeps a customer's account, what they owe and their
   payments, the advances, and the Items list with its category chips, so these forms open with no network on what the phone
   last loaded. Offline the price form uses the item as the phone's copy has it (its prices and version); an item not on the
   phone says so before anything is typed; an item whose copy has no version is not changed offline at all, so a change is
   never sent with a guessed version. A repayment offline is of an advance the phone last loaded; one saved on this phone is
   repaid once it is sent, which the form says. A sale opened from a list saved for reading offline still offers nothing to
   change (ADR-133, the reviews of #977): a payment on a credit sale is kept on the phone when the network drops on a sale
   page opened online, and with no network at all it is taken on the buyer's account, whose page opens from the read copy.
   Offering Record payment on a saved sale offline would amend ADR-133 and is left to the owner's decision in the next slice.
5. **Said before, never after typing.** Each of these forms shows its offline note at the top while offline ("This payment is
   kept on this phone and sent when the phone is back online"). Count stock says at the top, before anything is counted, that
   the counts are kept on the phone as typed (issue #681) and that reviewing the difference and saving the count wait for the
   network. The next slice of issue #1055 keeps a whole count in the outbox to commit once online. A form that would send a
   day hidden offline (an earlier day left in an advance or repayment draft) sends none: the phone's day is used.
6. **What stays online.** A void of a saved record, an approval, a change of users or roles, closing a day, a return and a credit
   sale need the server's state now; each says so before the person starts (ADR-151 decision 8 and the next slice).
7. **What a kept payment takes off, and for how long (amended, issue #1551).** One rule for every form (`offline/kept-money.ts`):
   - *A form never counts its own request.* Online an entry is on the phone from the moment of save (issue #844); while its form
     waits for the answer it is on its way, not kept, so it takes nothing off and nothing says it is saved on the phone.
   - *A payment that was sent still comes off until what is owed is read again.* When a payment, a reversal, an advance or a
     repayment is sent, the figures are read again at once; until that read is in, the money is said to be sent and the debt is
     not offered a second time, in a row of a sales list too. A read counts only when it *started* after the phone learnt that the
     payment was sent; one that was on its way before is asked for once more. The order is counted in steps of the app, not by the
     phone's clock (`offline/read-order.ts`). Only a copy put back from the phone after the app was closed is compared by the clock.
   - *The app never changes an amount somebody typed.* One above what is owed is refused in words. An amount left alone follows
     the balance.
   - *One key is one entry (issue #1558).* The outbox never writes over an entry. When another entry of the same form is on the
     phone under the same key (the form was opened again while its first request was on its way), the form says that this one was not
     saved, names the earlier one, and keeps what was typed under a new key. The same entry saved again stays one entry. This holds
     for every form that saves through `useEntrySave`. No form sends a day for today, and most send none with no internet,
     so the day is then read from the form's draft (`dayOf`): only the day changed is another entry, in either direction (issue #1604), also when
     neither of the two sends its day (issue #1605). It holds for an expense, savings, a withdrawal, a banking, an advance, a repayment, a stock move
     and a delivery (issue #1737). A changed day is always refused in those words, also when the first save never left the phone: the phone does not
     guess which of the two days is right. What was typed can be saved again on purpose, as one more entry.
     What a second look changes by itself is no part of the entry (issue #1737): savings go again as they first went, since the server's token
     holds the minute the figures were read (ADR-130), and where the phone is (ADR-122) is not compared. An advance put back by Fix gives its
     temporary id to the one already on the phone; what is then saved as one more gets its own.
   - *A form throws its key away only when nothing sent under it can have been recorded (issue #1571).* Clear and Cancel start
     a new entry under a new key, so after a 5xx, a lost answer or a key still being worked on the same entry typed again
     would be recorded twice. The form then says that it may already be saved and to send it again. Clear asks first, as Sell
     does (ADR-067 decision 5), so a server that never answers well does not hold the person in the form. Cancel closes the
     form and keeps what was typed with its key; opened again, the form says the same and offers a new entry, which asks too:
     without the words a second real payment of the same amount would be answered with the first and never recorded. The app
     marks a key in the tab when a request goes out under it and takes the mark off when the server saves it, or refuses the
     first request under it for certain (`api/sent-keys.ts`), so this holds after the form is opened again or the page is
     reloaded. A refusal of a later try, also the one the app sends by itself after a lost answer (ADR-083), settles nothing:
     a missing permission, a feature switched off, a read only business and a field that is not valid are all refused before
     the server looks at the key. The server keeps a key only together with what it saved, so a key it says was already used means
     that the first entry is there: the form says so and to look at it before another is entered, never to enter it again, and Clear
     asks first then too (issue #1576).
     "Choose another invoice" on a supplier credit note leaves such a note on its own invoice's page with its key (ADR-239
     decision 5). It holds for every money form with a Clear or a Cancel, retail and lending.
   - *A form with no Clear or Cancel of its own says it too (issue #1576).* It kept the entry and its key in silence, so a second
     real entry of the same amount was answered with the first one and lost. Every form that keeps its draft with its key now draws
     `UnsureEntry` (`retail/clear-form.tsx`), which shows nothing until an answer is unsure, and then the same words and a way to a
     new entry that asks first: an advance and its repayment, an expense, a banking, savings, a withdrawal, goods taken back or
     received against an order, the void of a purchase, and in lending every payment out, payment link, waiver, renewal, reversal,
     write-off, closing and investment form. `kept-draft-guard.test.ts` fails a new one that draws none of the parts; it
     reads the source only, so not one that draws it at the wrong time, nor one that keeps its key by hand.
   - *Sent again to check, it is the same entry (issue #1576).* Part of a request is worked out as it is sent, and comes out otherwise once
     the entry is recorded or midnight has passed. On an expense, a withdrawal, an advance, a repayment, a banking, a stock move, a
     delivery on Buy stock (issue #1604), a fee handed back, goods taken back and a waiver, the body is therefore kept beside the
     key's mark (`keepSent`, `sentAs` in `api/sent-keys.ts`), for as long as the mark, and the unchanged form goes again with that body. What the entry itself changed
     (less to give back, less still due, less in stock) does not hold it back then; the server judges it. Sent again with no internet it
     goes from the outbox with that same body and its `offline` block (ADR-067 decision 13(c)), so its chosen day and reason stay in it:
     saved the first time, it is found under its key; not saved, it is recorded for the chosen day. The form shows no date box then, so it
     says that day. An entry of an earlier day says that, if it was not saved before, it is recorded for today, when it first went with no
     day in it, or when it goes from the phone with a day that has no reason, which the server does not use. Once the person changes the form it is
     checked and sent as it stands. The amount to bank and what is still to come on an order are kept in the draft as they are sent, and
     taken out again after a clear refusal, also one that comes after the person left. A repayment can be sent again also when it
     took its advance off the list, and a delivery also when it completed its order. Savings say the day they were sent for when it is
     not the day on screen. Forms that act once on one record and keep
     nothing when they are closed (a void, a deletion, a delivery, a stock move received) are left as they are: the server
     refuses the second one.
   - *An edited delivery goes again to the route it first went to (issue #1604).* When the lost edit was saved, the page opens on a voided
     delivery; entered there as a new one, the server would call the same edit another entry. When the server then says that the delivery was
     voided, the edit was never saved, since it looks at the key first: someone else voided it, and it is entered again as a new one
     under the same key. When it says that the key was already used, that was done before and only its answer was lost, so the new entry
     is asked for again and found; until then the key stays marked, so Clear still asks first. An edit stays online only.
   - *A key already used, found by the outbox (issue #1576).* The first entry is saved and the one on the phone is not. It says so in the
     form's words, never the server's, and offers no Send again, which is only refused again, and no Fix, which would record the same money
     twice without a word. "This is a new entry" asks first, then opens it in its form under a new key (an advance also under a new
     temporary id); Discard stays.
   - *A banking kept on the phone is still in the cash to bank (issue #1575).* While one of this shop waits, did not go through, or
     was sent after the figures were read, Add banking fills in no amount and names it with its amount and day. One that someone else kept on this phone empties
     the amount too, and only that it waits is said, with no name and no amount: it is theirs, and goes when they sign in here. Another
     banking can still be typed and saved. A banking whose answer was lost and that the person then clears may be recorded, so the
     figures are thrown away and nothing is filled in until a read that starts after that is in. A banking that is sent has the figures read again, as a payment does.

## Consequences

**Better:**

- The daily money a shop takes and gives out with no data (a debt paid, an advance, its repayment) and a price change are
  recorded at once on the phone and reach the server once, each on its own day.
- A lost answer to a price change no longer looks like a clash with someone else's change.

**Worse:**

- A price change made offline may be refused once online because the price changed meanwhile; its maker sets it again with
  Fix. This is safer than a late change silently overwriting a newer price.
- The read copy is larger by the Items list, accounts and advances; it stays within the cap of ADR-116 (newest reads first).

**Watch for:**

- A payment offline can still be refused once online when the sale was paid or voided meanwhile (`payment_exceeds_balance`,
  `sale_not_payable`): the support runbook says to read the refusal on the phone and Fix or Discard it, never to type it again.
- The one day back of decision 2 is the client's word too: a cashier's payment on a sale counted when the buyer pays can be
  sent online with a crafted offline block of yesterday, so on the 1st of a month it counts in the month before. A closed
  accounting period still refuses it (the ledger's `period_closed` on every posting, as for an offline sale); a day whose cash
  was banked does not, as no payment route checks it today. Every such payment is audited `retail.entry.recorded_offline`
  with the time the client claimed, so Controls can find one; tightening it (refusing a banked day) is a later change.
- A payment or reversal kept on the phone is not on the server's balance until sent: the account page and the sale say what
  waits, a reversal kept is not offered again, and the payment forms count the kept payments off what can be paid (decision 7).
- The key of a payment, an advance or a repayment hashes as before when no offline block is sent (the block is left out of
  the hash when absent), so a key stored before this decision was deployed still replays.
- Any new kind added to the outbox must say whether it has a day (decision 2 or 3) and must be covered by a key on its route.

## Related ADRs

- ADR-067 (the outbox; decision 13 amended here), ADR-151 (a record made offline with a temporary id), ADR-137 decision 8 and
  issue #1041 (a refusal on the entry, Fix, the chosen day kept), ADR-116 (the lists kept on the phone), ADR-043 (when a credit
  sale counts), ADR-120 (the date rules of an entry), ADR-148 (a reason only when the owner asks for one).
