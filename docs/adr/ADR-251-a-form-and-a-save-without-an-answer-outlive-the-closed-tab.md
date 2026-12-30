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
   own. It writes the entry in its own record first and then removes it from the old one. A tab that dies in between leaves it in two records of closed
   tabs, and the next one takes it once. A form that already has work in this tab is never written over: the other draft waits for a later start.
4. **A tab copied by the browser (Duplicate tab) starts empty.** It finds the lock of its name held, after 1.5 seconds, and leaves everything to the first.
5. **How long.** A draft that was never sent stays 24 hours from when it was first kept, as in ADR-137. A save without an answer stays 30 days, so its
   person can still check it, but is sent again only while the server knows its key.
6. **After 6 days a save is not sent again.** The server keeps a key for 7 days, and after that would record the payment a second time. The form then says
   "This was sent earlier, so check whether it was recorded before you enter it again." Clearing it starts a new entry, and asks first, as before. Offline
   it does not go to the outbox either.
   - The age counts from when the key first went, by the server's clock (the `Date` header of its answers), never by the phone's. Between two answers
     the time is counted on by whichever clock of the phone says that more has passed.
   - What cannot be judged counts as too old. Before a save is sent again and the server's time is not known, the app asks for it.
   - A sale is the exception. The server knows it for good by its own number (`client_sale_id`, ADR-067 decision 5), so it may go again however old.
7. **Sign-out clears what was only typed.** A save without an answer stays, for the same person in the same shop alone. Sign-out asks first: "A save has no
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

**Worse.** Names and amounts typed in a money form are now on the phone after the app is closed, for a day at most, or 30 days for a save without an
answer. They are readable by somebody who can open the browser's storage on an unlocked phone, as the outbox and the kept forms already are.
The first screen waits for the take-over, a few milliseconds as a rule and 3 seconds at most.

**To watch.**
- A tab that is open does not get what another leaves when it closes; the next start does.
- A tab with the old version writes no record, so the others do not know of its saves until it has the new one.
- A mark whose form is gone (a screen that keeps its key in memory only) ends with the tab, and nothing can send it again.
- The outbox has no such limit of its own for an entry that was sent and got no answer: #1740.

Tests: `tab-work.dom.test.ts` (a tab that dies at each write, sign-out, no room, no locks, the clocks), and `layout/tab-work*.layout.test.ts` with real
tabs in Chromium and WebKit.
