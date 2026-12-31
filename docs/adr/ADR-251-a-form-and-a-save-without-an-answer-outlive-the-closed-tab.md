# ADR-251: A form and a save without an answer outlive the closed tab

## Status: Accepted

Issue #1734. Amends ADR-088 decision 14 (the words of the update screen) and ADR-067 decision 9 (the question at sign-out). Builds on
ADR-137 (kept forms) and chapter 7 section 7.8 (idempotency keys).

## Context

A money form keeps its draft and its one `Idempotency-Key` in the tab's `sessionStorage`, with a mark when a request went out under the key and no
answer said for certain what became of it. A page load keeps these. Closing the app does not, and a phone closes apps by itself. The draft is then
gone, and so is the key: the same payment typed again goes under a new key and is recorded twice.

The outbox (ADR-067) already keeps what was saved offline. This is about the forms: typed and not sent, or sent with no answer.

One thing must never happen: one payment sent from two places, or under two keys.

## Decision

1. **`sessionStorage` stays what a tab works on.** Beside it each tab writes one record in `localStorage` (`app/tab-work.ts`), under the person and a
   name for the tab. It holds the drafts somebody typed in, their keys, the marks, and the bodies that were sent. It is written at once, before a request
   goes. An untouched form and a finished one are not in it.
2. **A record belongs to one tab that lives.** A tab holds a browser lock (Web Locks) as long as it lives. The browser gives it back when the tab ends,
   however it ends, so nothing has to be guessed from a clock.
3. **At the start a tab takes over what closed tabs of the same person left**, before any form opens. One tab at a time does this, under a lock of its
   own. It writes the entry in its own record first and then removes it from the old one. A tab that dies in between leaves it in two records, and the
   next one takes it once, with the marks of both: that it was sent wins over a copy that does not know it, and the first time over a later one. When
   two open tabs find that both hold one key, the later one gives it up. A form that already has work in this tab is never written over: the other draft waits for a later start.
   - **A tab that the phone ended comes back with its `sessionStorage`, but its record may be gone.** The tab remembers that all it held was in its record.
     What is missing there was taken over, or answered, by another tab, so its own copy goes before any form opens.
   - **Amended for issue #1793: the locks say who has an entry, never the storage.** WebKit shows another tab's change of `localStorage` late, also to a tab
     that gets a lock after that change (measured: 100 of 800 reads under one lock were old; none in Chromium). Two tabs that opened at once so both took one
     entry, in 6 of 100 runs of the test. A tab now takes a lock for each entry, by its key, before it takes the entry over or goes on with it after a page
     load. It holds the lock until the entry is finished, discarded or given up, or the tab ends. A tab that does not get it leaves the entry where it is, whatever it reads, and writes nothing for it.
   - **When in doubt an entry is shown in two tabs, never in none.** A tab that comes back with an entry whose lock another tab holds waits 1.5 seconds. It then
     gives its marks to that other tab's record and lets the entry go, but only when a record says that it is there. Otherwise it keeps it.
     A tab never gives up an entry whose lock it holds. So of two tabs that load again together with one entry, one keeps it and the other gives it up.
   - **One entry in two tabs is still recorded once.** The server keeps one entry for a key, also when both arrive at the same moment, and refuses a changed one: "The first
     entry sent from this form was saved, and this is a different one, so it was not saved." With no internet the outbox keeps the first one. A changed one is refused there
     too, and for a sale as well, which before said "Sale saved on this phone" and was gone: "Not saved. This form already saved another entry on this phone". The same is
     said of one a manager discarded. Nothing is called saved on this phone that is not there: it is added once more, and else "Not saved on this phone. Try again."
   - **What makes another sale is what the server compares:** the shop, the way of paying, and for each line the item, the pack, the quantity and the price, by their ids. An item renamed
     between the two tabs changes nothing. Two different customers make two sales, but a sale tried online may leave its customer out, so one without a customer is the same sale.
     When only the customer, the name or the phone differs, the first one stays. The receipt says so when this form names one that the first sale does not have (issue #1801), and not where it names less, since an online request
     leaves a customer out though nobody took them off.
   - **Amended for issue #1798: a sale never goes under the id of another one that is past its day.** The outbox shows a sent or a discarded sale for a day. The server refuses the id of a
     discarded one for good, so a changed sale saved under it later ended as discarded by a manager, though nobody discarded it. A changed sale is now refused as above and has a new key for the next tap. For
     this the phone keeps of a discarded sale for 30 days: its id and key, the shop, the way of paying, the total, when it was made and discarded, and the words of the discard. Not what was sold, nor to whom, nor where. A sent one is known only to a tab that saw it. The same sale, sent, may go again under its id.
   - **The same sale that waits on the phone is sent by the outbox alone, also with the internet.** The copy made offline has every price, and an online request only a changed one, so the server would take the second to
     arrive for another sale and say "Start a new sale for the changes" (since issue #1801 it compares them by the price that was charged, see below). While the form of another tab still waits for its answer, this one sends the very request that went from there.
   - **The server knows the same sale by the price that was charged (issue #1801).** One recorded online in one tab, and then saved with no internet in another, came back as refused with "Start a new sale for the
     changes", though nothing was changed, and whoever does that records it twice. When the fingerprints differ (ADR-067 decision 5), the server now compares the request with the recorded sale: the shop, the way of paying and each line in
     its order by the item, the pack, the quantity and the price of one. A pack is compared by its own price, never by the rounded price of a piece. A line without a price stands for the price of now, by the same list. For a sale paid now, one without a
     customer is the same as one with; a credit sale always compares who owes. Anything else is another sale, and only that is still told to start a new one. A manager is not asked about a refused copy that is the recorded sale.
   - **Amended for issue #1803.** The item's own unit named on a line is the same as no unit. A customer who is named only on the copy that came second is not put on the recorded sale; the phone tells the seller so
     (ADR-253 decision 9).
4. **A tab copied by the browser (Duplicate tab) starts empty.** It finds the lock of its name held, after 1.5 seconds, and leaves everything to the first.
5. **How long.** A draft that was never sent is given to a later tab for 24 hours from when it was first kept, as in ADR-137. The tab it was typed in
   keeps it as long as that tab lives, also when the phone put it to sleep, so nothing goes from under somebody who is still at it. A save without an answer stays as it is for 6 days,
   as long as it may be sent again. Then the names, the amounts, the body and everything else that was typed go. Until day 30 only the form, the key and the
   time it was sent stay, so the form can say that it was sent earlier. That is done at a start of the app, whoever signs in then, and so not on a
   phone where nobody opens it, nor in a tab that stays open all the time.
   - One clock decides all of this: the server's. The days begin when the server is first heard with the draft, or with the save once it went out without
     an answer. While it is not heard, or a clock of the phone was moved since, nothing goes and nothing begins: the next start at which it is heard decides. So a wrong clock,
     or one put right, never empties a form that was typed a minute ago, and never makes the app forget a save.
6. **After 6 days a save is not sent again.** The server keeps a key for 7 days. After that it would record a payment a second time on every route but those of ADR-249, such as a
   loan repayment or a member's savings. The app has one rule for all of them. The form then says what it was and when,
   "An expense was sent on 22 Dec. Check whether it was recorded before you enter it again." The amount is gone by then, so it is not said. Offline it does not go to the outbox either.
   - **What is left is a note at the top of the form, not in it.** The note keeps the old key. The form is free and has a key of its own from the start, so what is typed
     there is an entry of its own, whatever becomes of the old one and whether the form is left meanwhile. The note is the app's tinted warning, read before
     anything is typed. Its button asks "Have you checked it?", then takes the note away with all that is stored of it, and what was typed stays, so the question has no red button.
     Sell shows the note alone until the cashier has answered it, with Start a new sale as its main button: two taps, however many notes there are. A form can have more than one note.
   - **The outbox is the owner of what it holds.** An app that dies while a save is on its way leaves it twice under one key: in the outbox and in the form. What
     the outbox sends is not asked how old it is, and the form says at its top what it is and how it stands there ("A sale of UGX 45,000 is waiting to be sent."). While it waits, is being sent or is
     sent, a new entry takes one tap. When the server refused it, or the outbox gave it up after 8 tries, the form offers Send again (the same key) and asks before a new entry.
   - **"Not recorded" only when it is certain.** After a try with no answer, or with an answer that does not say what became of it (408 or 5xx), nobody knows whether it was recorded. The
     screens then say "This may already be recorded. Send again to check; it is never recorded twice.", until the server has refused the key twice since (the bound of ADR-067
     decision 13(e), now for a sale and for the outbox's own tries too). Send again is the main button of such a form, in place of Save, until the person answers or starts a new entry. One
     that was refused for certain keeps Save, since it can be put right in the form. Save there has the outbox send it again, so none is left behind that Fix would later record under a new key.
     The promise holds for every route the outbox uses, since each records an entry once for good (ADR-249). A form's own save outside the outbox does not have it, and has the 6 days.
   - **Another tab may have settled it.** Fix and Discard leave a sign under the old id, "put right" or "discarded", in the same transaction that takes the entry off the phone. It is in the
     outbox's own database, so every tab finds it, whenever it reads the outbox and also after a restart. Before Send again, and before Save, the tab looks for it: nothing goes under that id any
     more, and the form or the list says what happened ("This was put right already. Check whether it was recorded before you enter it again."). The sign holds nothing of the entry, only the id, which of the two, and
     when. It goes after the same 30 days by the server's clock. When the phone
     cannot write it, Fix and Discard say "This could not be changed. Try again.", and the entry stays. Only a refused entry can be taken off, so when one tab sends it again first, Fix and Discard in the other do nothing and that tab shows how it stands.
   - **A try that the end of the app cut off** counts as one without an answer: an entry read back as being sent may be recorded, whatever the next answer is.
   - The age counts from when the key first went, by the server's clock (the `Date` header of its answers), never by the phone's. Between two answers the
     time is known within bounds only. The mark is given the earliest it can be, counted on by the clock of the page, which nobody can move. The age is
     judged by the latest it can be, by whichever clock says that more has passed. The next answer puts both right.
   - What cannot be judged counts as too old: a mark in the future, and one from before the server was heard once its page is gone. Before a save is sent
     again the app asks the server for the time when it does not know it, when the clocks of the phone went apart by more than an hour, and before it calls
     the save too old.
   - A sale is the exception. The server knows it for good by its own number (`client_sale_id`, ADR-067 decision 5), so it may go again however old,
     while the phone still knows what was sold. After 6 days, once that is gone, there is only the note, as for the others.
7. **Sign-out clears what was only typed**, in every tab. It changes a value kept for the person; an open tab hears that, and one that slept compares it
   before it writes anything, also when another person signs in there. A save without an answer stays, for the same person in the same shop alone. Sign-out asks first: "A save has no
   answer yet", "It may be recorded already. If you sign out, it stays on this phone for you to check.", Stay signed in or Sign out. With entries of the
   outbox waiting too it is one dialog, the one of ADR-067 with that sentence in it. The next person on the phone is told nothing, not even a number.
   The outbox does tell them, since what it holds is still to be sent. An answer that comes after the sign-out still settles the save.
8. **What is kept is what is needed to send the save again**: the form as typed, the key and the body. No photo.
9. **The update screen asks every open tab** (ADR-088 decision 14). While a save has no answer in any of them it never says to close the app. A draft is
   named as lost only when it would be: in a browser with no locks, or on a phone with no room for it.
10. **A mark ends with its form.** Clearing the form takes the mark away. Before, it stayed as long as the tab.
11. **Without Web Locks or without storage all is as before**: this tab only. With no room for everything, what was sent is kept before what was only typed,
    and an older record that does not know of the sending is removed, never left in its place.
12. **A mark that the tab's storage has no room for is never lost without a word.** What is written is read back, since some storages drop a write and say nothing. The page
    then keeps the mark itself and puts it in its record, and nothing loads the page by itself, the ordinary update (ADR-088) included: a button, Update now too, says first what may be
    lost, and the next tap loads. A mark that is safely stored holds no ordinary update up, so nobody stays on an old version without need. The page that comes after takes the mark from the record. A new tab with no room for a draft leaves it in the record it was in.

## Consequences

**Better.** Closing the app, or the phone doing so, loses neither a draft nor the key of a payment. The update screen can say to close the app without a
warning in nearly all cases.

**Worse.** Names and amounts typed in a money form are now on the phone after the app is closed, for a day at most, or 6 days for a save without an
answer. They are readable by somebody who can open the browser's storage on an unlocked phone, as the outbox and the kept forms already are.
The first screen waits for the take-over, a few milliseconds as a rule and 3 seconds at most.

**To watch.**
- A start that takes over 3 seconds (a browser slow to give its locks). The forms are open by then, so nothing is changed under them: what the tab holds stays, and
  what closed tabs left waits for the next start. If another tab took an entry over while this one slept, its key is then in two open tabs, and a mark set by the other
  is not seen here. That is accepted: it takes a tab that the phone ended, another one opened meanwhile, and a slow start, and within 7 days the server still knows the key.
- A form that is open while another tab puts its entry right or discards it learns of it when it reads the outbox again (a sync does), or when Send again or Save is tapped, not before.
- A tab with an older version leaves no sign. Its Fix or Discard is noticed only by a tab that still showed the entry as refused.
- After a try without an answer Fix and Discard of a refused entry come one Send again later than before.
- The same two copies at the very same moment (corrected by issue #1803): the second one finds the key taken. The server now looks once more for the sale that took it and gives
  that sale back, so nobody sees a refusal. Before, the row said "a different one, so it was not saved", Send again was not offered, and only the report to the server healed it.
- A line sent without a price, when the first sale has one, is compared with the price of now. After a price change it is therefore refused, though the person may have changed nothing.
- A tab with a version from before issue #1793 takes no lock for an entry, so beside such a tab the old race is still there until it has the new version.
- A tab that is open does not get what another leaves when it closes; the next start does.
- A tab with the old version writes no record, so the others do not know of its saves until it has the new one.
- A mark whose form is gone (a screen that keeps its key in memory only) ends with the tab, and nothing can send it again.
- An entry of the outbox needs no such limit: the server records it once however late it comes (ADR-249).
- A sleeping tab that never found room for its record keeps its own copy. No other tab can have it.

Tests: `tab-work.dom.test.ts` (a tab that dies at each write, a tab that sees the storage late, sign-out, no room, no locks, the clocks, a slow start), `outbox-owns-its-saves.dom.test.tsx`
(the real outbox and a form with the same save, put right or discarded in another tab), `offline-sale.dom.test.tsx` (a sale that another tab saved already), `RetailIdempotencyProtocolIT` (one key sent twice at the same moment), `sync-engine.test.ts` (the sign), and `layout/tab-work*.layout.test.ts` with real
tabs in Chromium and WebKit.
