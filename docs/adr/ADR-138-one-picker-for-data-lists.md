# ADR-138: One picker for data lists

## Status

Accepted (issue #1008, owner request of 4 Dec 2026). Extends ADR-135 and ADR-136 from the item search to every drop-down that
chooses from data. No migration, no endpoint, no permission.

## Context

The sale item search (`ItemCombobox`, ADR-135, ADR-136) opens on every item A to Z and filters as the seller types. The rest of
the app chooses from data in other ways: 113 native `<select>` elements, two `<datalist>` elements and a hand-built category
combobox (`docs/specs/picker-audit.md`). A native select shows no search, so a shop with 300 categories or 1,000 customers scrolls
a long list, and each screen behaves differently. The owner asked for consistency: one behaviour for every list of data.

## Decision

1. **Every drop-down that chooses from data is the shared picker.** `ItemCombobox` is the one component: on open it lists every
   entry in alphabetical order (name, case blind, the folding of `fold.ts`), typing filters at once, and on a phone it opens full
   screen. A screen keeps what it has: required fields, add on the spot (the add sheet of `useAddInPlace`, ADR-101, which moves onto
   the picker as its last row, so rule 26 of `docs/ui-rules.md` stands and `PickerWithAdd` is retired as its selects are converted), the offline copy where it has
   one. A screen with no copy reads the whole list once when the picker opens, as ADR-136 decided, and holds it in memory.
   A form field that holds a value is `DataPicker` (the `ChoicePicker` of issue #1007, ADR-137, is the same pattern for a short list held on the screen with its own `choices` and `prompt`; the two are to be one component, and until then both sit on `ItemCombobox`), the one wrapper over `ItemCombobox`: the field shows what is chosen, opens
   full screen on a phone and as a card in the middle of the page from 720px, and may end with a blank row and an add row.
2. **A short list that the code fixes stays.** A payment method, a status, a reason, a calendar month, the file type of a report
   is not data a person searches. It stays a segmented control or a plain select. A list read at run time is data unless the guard
   names it as fixed with a reason.
3. **The guard fails a new offender.** Rule 27 of `frontend/src/app/ui/design-guard.test.ts` fails CI on a new `<select>` over a
   run-time list, a `<datalist>`, a `SelectField` over a run-time list, or a hand-built `role="combobox"`. The offenders that
   existed on 4 Dec 2026 are an allowlist, `PICKER_ALLOWLIST`, each entry naming the area that converts it. The allowlist may only
   shrink: CI also fails when a listed file no longer has its offender, so a converted screen cannot come back and the list is
   emptied as the work lands.
4. **The work is by area, one pull request each:** records (customer, unit, supplier, category, party), branches, packs, sales,
   lending, admin. The Expenses and Savings pickers belong to issue #1007 and are listed under `#1007`.
5. **Not changed.** The picker for items (`ProductPicker`), its history step and its keyboard handling, and the segmented controls
   of short lists.

## Consequences

**Better:** one behaviour for every list; a builder who adds a select over data is told at once, with the rule and the component
to use; the audit is a page that is kept true by a test.

**Worse:** a plain select is the fastest control for a list of 3 or 4 entries, so the line between fixed and data must be kept by
reviewers; a list read in full on open costs one request per 200 entries on a screen with no offline copy.

**Watch for:** the guard keys a line by the file and the text of the list (cut at 60 characters for a `SelectField`), so a reformat
of that text makes a listed line stale and its offender new: fix it by renaming the line, never by adding one (the ceiling is exact
and a reviewer sees the constant move); a second offender of one kind in a file is `#2`, by position, so converting the first leaves
`#2` stale and the line to delete is `#2`; a fixed list held in a lowercase name reads as data (list it as fixed with its reason) and
a list of data held in an upper case name does not read as data (review catches it); a report's enum values come from the server and
are 7 or fewer by the report's definition, not by the guard; a fixed list that grows into data (a status list that is read from the server); the guard reads the name of the list
a select maps and the keys of the allowlist, so a select that hides its list in a helper is for review to catch; lists over 7
fixed options (loan statuses 10, investment statuses 8, order views 9, months 12, the hour of the day 24) stay by the rule above and
the owner is asked to confirm. The work began while issue #1007 (Expenses and Savings) is still open, by the owner's instruction;
the guard leaves those two files alone until it lands.

## Amendment (issue #1030, pilot shop owner, 5 Dec 2026)

The party picker named in decision 4's `records` area (`party-picker.tsx`, docs/specs/picker-audit.md) is converted ahead of the
rest of that area, by the owner's direct ask for the Expenses Beneficiary field (with many names he could not search or type).
`PartyPicker` moves onto `DataPicker` exactly as decision 1 describes, with its own add sheet (`useAddInPlace`, the name and, with
more than one kind to add, a `Segmented` of them, a short fixed list that stays off the guard by decision 2) in place of the
native select and the separate "Add a new beneficiary" button. A party switched off is left off the list a new entry offers, but
one already chosen stays listed, so editing an old record still names it; a record already saved shows the same name, by reading
the party's current name through its party_id (`CashbookRepository`'s joins are never filtered to active parties) rather than any
copy of the name made at the time. Switching off never deletes the row: the clean sheet below is `active = false`, not a purge,
and must stay that way, since a purge or rename would change what every old record shows. This is the one `records` area pull
request this ADR is amended for, rather than a new ADR number, since it is the decision
already made here, not a new one; the rest of the `records` area (customer, unit, supplier, category pickers beyond the one already
converted) still follows in its own pull request. The guard's `PICKER_ALLOWLIST` loses the two `party-picker.tsx` lines and its
ceiling moves from 48 to 46. Since issue #1039 a switched-off party typed again in the add sheet is offered back, switched on
as the same row, instead of being refused as a duplicate (ADR-147).

## Amendment (issue #1049, 14 Dec 2026)

The Buy stock Supplier field (`restock.tsx`, one of the screens behind the `PickerWithAdd` line of `PICKER_ALLOWLIST`) is
converted ahead of the rest of the `records` area, as the driver split it out of issue #1045 on 7 Dec 2026: the owner buys
from many suppliers and could not search a native select. It moves onto `DataPicker` exactly as decision 1 describes, as the
party picker did under the amendment above: every supplier the form may choose A to Z, typing filters on the phone, full screen
on a phone in 48px rows, "+ Add a supplier" last through the same `useAddInPlace` sheet and the one supplier list
(`['retail', 'suppliers']`, kept on the phone for offline as before), none chosen at open and no blank row since the field is
required (FR-RET-107), and the kit's `EmptyChoice` when there is no supplier yet or the list could not be read. FR-RET-119.
One change to the shared picker comes with it: the button of a `DataPicker` with a value chosen carries that value, so the
form's first missing field (`focusFirstMissing`, `docs/ui-rules.md` rule 10) reads a required picker as filled; before, a
button always read as empty and Save could take the person back to a picker already chosen. The `PickerWithAdd` line of
`PICKER_ALLOWLIST` stays (the order, invoice and other supplier, unit and customer selects still draw it), so the ceiling is
unchanged; the other supplier fields (`purchasing-ui.tsx` `SupplierField`) follow with the rest of the `records` area. This is
an amendment rather than a new ADR number for the same reason as the one above: it is the decision already made here.
