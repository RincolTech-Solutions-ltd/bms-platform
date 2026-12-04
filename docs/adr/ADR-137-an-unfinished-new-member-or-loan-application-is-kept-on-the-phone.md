# ADR-137: An unfinished new member or loan application is kept on the phone

## Status

Accepted (issue #1013, a loan officer's report of 4 Dec 2026). No migration, no endpoint, no permission. Builds on ADR-067
(the offline outbox) and issue #576 (the app does not update itself under unsaved work).

## Context

A loan officer filling in a new member and then a new loan application found the app back on the home page with everything typed
gone. The server was healthy. The new member form (`member-form.tsx`) and the loan application form (`application-form.tsx`) hold
their draft in memory only, while the money forms keep theirs in the tab's `sessionStorage` (`usePersistedDraft`) and a sale or a
daily form is kept in the offline outbox (`offline/keep-entry.tsx`). Two causes are likely and we do not know which: the phone
discards the page when staff switch to the camera or another app, and the app's own update reloads at a screen change. The fix must
not depend on knowing.

The auto-update (`app/auto-update.tsx`) reloads "at once" only when no screen has registered unsaved work (`useUnsavedWork`), no
save is on its way and nobody is typing, and otherwise at the next move between screens. Neither lending form registered unsaved
work, so before this change the reload could fire in the middle of either form (for instance while the officer looked at the
screen or chose a photo), and a reload at a move between screens, or a page the phone discarded, lost the draft.

## Decision

1. **What is kept.** The fields of the form as typed: for a new member the branch, name, phone numbers, kind and number of ID,
   date of birth, gender, marital status, work, income and address; for a new loan application the member (id, name and number, so
   the form can show who was chosen; always stored once anything is typed, even the member the form opened with, and named in the
   offer so Continue never switches the borrower unseen), the product, amount, term, purpose, date, guarantors (id, name, number, amount, how they
   know the member) and pledged collateral (id, label, value, amount). This is personal data. Nothing else is stored: never a
   password, a one-time code, a token or a recovery code (neither form has one), and never the ticked "this is a different person
   who shares the phone number", which is asked again.
2. **Photos are not kept.** The photos of the ID (and any file) are not stored. They are large, they are the most sensitive part
   of a member's record, and `localStorage` is small and readable by anything running on the address. The offer says so ("The ID
   photos are not kept on the phone. Add them again after you continue.") and the form shows the photo fields empty.
3. **Where.** The browser's `localStorage` of the business's address, under `bms-kept-form:<host>|<user id>:<form>`: one entry per
   business address, per signed-in person and per form (`member`, `loan`), as `{ at, draft }`. It is not `sessionStorage` (a phone
   that discards the page, or an installed app opened again, starts a new session and would lose it) and not the outbox (the
   outbox holds a finished entry that is waiting to be sent, with sync and states; an unfinished form is not an entry). The
   `DraftStore` shape of the money forms and the unsaved work register are reused; there is no second copy of either.
4. **When it is written.** About half a second after the last key, at once when the page is hidden (`visibilitychange`) or closed
   (`pagehide`), and when the form closes, so a move to the home page keeps what was typed. A form equal to a blank one is never
   written, and an emptied form removes its draft.
5. **When it is offered.** When a new member or a new application form opens and a draft of this person on this business address is
   less than 24 hours old, the offer replaces the form: "You have an unfinished new member from 14:32. Continue or start again?"
   (the time on the business's clock, "yesterday at 14:32" on a later business day). Continue puts the draft in the form and
   carries on keeping it; Start again removes it. Nothing is written while the offer is waiting, so a blank form never overwrites
   it. A form that changes an existing member or loan keeps nothing and never offers.
6. **When it goes.** When the record is saved (the member is created; the loan application's draft loan exists on the server, from
   which the existing draft offer of issue #704 takes over; also when a lost answer is looked up and the record is found to exist), when the person chooses Start again, on sign-out (every kept form of
   that person on that address), and 24 hours after it was first written. Typing and Continue never move that time, so it is a hard limit. The staff layout sweeps every kept form of anyone on the phone when it opens and every hour, so an old draft goes though its form is never opened again. A form still open as the person signs out does not write itself back as it closes. The drop runs only after every step of sign-out that can fail has finished, so a sign-out that stops leaves the draft and its form as they were. A draft that cannot be read, or
   is not shaped as a draft, is removed. Pressing Cancel does not remove it: closing is how a person leaves to look something up.
7. **The app's update waits.** A form with typed entries registers unsaved work, so the app does not reload by itself while it is
   open, until it is saved or closed. A reload at a move between screens (issue #576 lets a draft through there) or a forced update
   (an answer 426 `app_too_old`) can still happen; the draft is written as the page goes and offered when the form is opened again.
8. **Offline behaviour is unchanged.** The draft is on the phone and needs no network; saving a member or an application still
   needs the internet as before.

## Consequences

A name, a phone number and an ID number sit in `localStorage` for up to 24 hours on the phone of the officer who typed them, in
clear, readable by any script of the app's address (the app has no third party scripts). A phone that is shared between officers
shows each their own draft only, and sign-out removes it; a session that simply expires, or a phone that is lost or whose browser
data is read, leaves it until the next sweep after the 24 hours end (the next time the staff layout opens on that phone, or within the hour while it stays open). That is the accepted trade for not losing a long form; the member's ID photos, the
one item whose loss is cheap to repair and whose exposure is not, are left out. A different browser or phone does not see the draft.
Two tabs of the same person on one address share one draft per form; the one written last wins.
