# ADR-221: A form saves over the record it opened on

## Status

Accepted (issue #1436, 23 Dec 2026). Builds on the optimistic concurrency of chapter 7 section 7.9 and amends ADR-055: the roles of a
person are replaced only over the version they were read with. Follows the customer forms of #1424.

## Context

A form copies a record into its fields when it opens. The app reads records again by itself, for example when the person comes back to
it. On save, most forms compared their old fields with the newest record, or sent every field, and went out with the newest version. The
server accepted it, and what a colleague had saved in between was undone without a word: a supplier's bank account number, an item's
category or price, a person's phone. Tests with a record that changes under an open form showed each of these on main. The roles of a
person had no version at all, so the last save won, and a role one administrator had taken away came back from another's open form.

Freezing the version alone is not enough. An item's version also moves when stock of it is bought or a photo is added, and a person's when
their phone changes, so a form that only refuses would refuse ordinary saves all day.

## Decision

1. **One helper, `useEditForm` (`frontend/src/app/ui/edit-form.tsx`).** A form remembers the record as it was when it opened. What the
   person changed is told against that record, only that is sent, and it goes with that record's version.
2. **A refusal is looked at before it is shown.** The newest record is read. When nothing this form shows has changed, the same save
   goes once more over the newest version, unless the form was closed meanwhile: a form
   that left the screen counts as closed, whatever closed it. A save with a one-time code asks for the next code instead. Otherwise the form
   starts again from the newest record, says that someone else changed it, and shows what the person had put in.
3. **It never looks saved when it is not.** Save tapped again with nothing put in keeps the form and says that nothing is saved.
   An answer that comes after Cancel does not open the form again.
   A long form does not start again, since that would cost the person their typing (member, collateral, loan application: step 2). A
   field only this person changed keeps their text, and one they left alone takes the newest. Values are compared, not how they are
   written, so an own save whose answer was lost is blamed on nobody. The refusal stands right above the Save bar, with the focus.
   - Member and collateral: "Use their changes and keep mine" keeps the person's text in a field both changed and says what the other had
     put in before Save replaces it (`keepMine`).
   - Loan application (`mergeApplication`): for a field both changed, both values stand beside Send with "Keep mine" and "Use theirs",
     and Send waits for the choice, so no amount, term or guarantee goes for appraisal that the person did not choose. What they left alone
     and someone else changed is named there with both values. Sent by someone else meanwhile, the form says so and names what was
     typed here and not saved.
   - A buyer's credit limit, the approval rules and who must use two-step sign-in decide money or permission too (step 3, `useClash` in
     `app/ui/clash.tsx`): what was typed stays, what someone else changed elsewhere is named, and the save waits for the same choice.
   Every form of step 3 takes an own save whose answer was lost as saved when the newest record already holds it (`already`).
4. **Roles go over a version, on the server.** `PUT /users/{user_id}/roles` needs `If-Match` (428 `precondition_required` without it, 409
   `version_conflict` over an older one) and moves the person's version. The person's row is locked first, so of two changes at once
   one is refused. The rules on who may change whom come before the version, so a refusal tells it to nobody else.
5. **A guard.** `edit-form-guard.test.ts` lists the uses of a record's version in the screens and fails on a new one.

## Consequences

**Better:**

- A colleague's change is never undone by an older form, and a role that was taken away stays away.
- An ordinary save still goes through when only something outside the form moved.

**Worse:**

- After a real clash the person puts their change in again.
- An app from before this release cannot change roles until it has updated: its request has no version and is
  refused, with the words "This app is out of date. Load the page again,
  then change the roles."

**Watch for:**

- `fields` in a form must name everything the form shows of the record. One left out would let a clash there go unseen by the second try,
  although an untouched field is still never sent.
- A page that is always open (approval rules, two-step sign-in, the business settings, the daily digest, the name of an expense) follows the
  newest record until the first edit, and remembers it from then on. Before, the two-step page offered to save the old choice back with
  nothing touched.
- The settings for text messages and their wording, the evening report, minimum profit, purchasing and the assistant's limit start again
  when the record changes (a key on its version). That undoes nothing, but what was typed is gone without a word.
