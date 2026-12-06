# ADR-147: A switched-off cash party is offered back, not refused as a duplicate

## Status

Accepted (issue #1039, the HATS owner's report of 6 Dec 2026: after the clean sheet of 5 Dec, which switched off all 137
old beneficiaries, adding "Shop" in the Expenses Beneficiary field was refused with "that name is already in the app", while
the picker, which lists active names only, could not find it; the owner's operator switched "Shop" back on by hand). Builds on
the ADR-138 amendment of issue #1030 (the beneficiary picker, FR-RET-102) and follows ADR-118 decision 3, where a switched-off
expense item is answered with its own code rather than the plain duplicate. No migration, no new route, no new permission.
Requirement FR-RET-105.

## Context

A cash party (a beneficiary or an advance party, FR-RET-17) is never deleted: it is switched off (`active = false`), and every
old expense and advance keeps naming it through its `party_id`. Names are unique ignoring case within a kind (the index
`retail_cash_parties_name`, `(tenant_id, kind, lower(name))`), and that index counts switched-off rows too, so a name that is
switched off can never be added again as a new party. Before this decision `POST /retail/cash-parties` answered such a name
with the same 409 `duplicate_party` as an active one, the add sheet said "There is already someone with that name in the
list", and the picker (active names only on a new entry, by the ADR-138 amendment) had nothing to show. The person was stuck,
and the only way out was a database change.

Three ways were weighed:

- **Show switched-off parties in the picker under a "Switched off" row with a Switch on action.** It shows the person what
  exists before they type, but it puts 137 retired names back on every Expenses form (the clean sheet's whole point was to
  clear them) and adds a second kind of row to the shared data picker for one field. Refused for now; the add sheet already
  sits exactly where the person meets the problem.
- **Drop the uniqueness of switched-off names, so the add makes a new party.** Old expenses would then name one "Shop" and
  new ones another, and the outstanding-advances report would split one person in two. Refused: the issue asks that old
  expenses keep their link.
- **Answer a switched-off match with its own code and switch the same party back on when asked.** Chosen.

## Decision

1. **A switched-off match is not a duplicate.** `POST /retail/cash-parties` looks the typed name up in the same kind, ignoring
   case and the spaces around it (trimmed, as stored). An active party of that name is still 409 `duplicate_party`, unchanged.
   A switched-off one is 409 `party_switched_off`, whose problem body names it (`existing_id`, `existing_name`,
   `existing_kind`) and says whether this caller may switch it on (`may_switch_on`). When the same kind has no party of the
   name, a switched-off party of a sibling kind is offered the same way: `supplier` and `other` are siblings (the
   beneficiary kinds), and so are `owner`, `staff` and `related_entity` (the advance kinds), so a "Shop" switched off as a
   supplier and typed again as "other" comes back as the one party rather than a second "Shop" the old expenses do not
   name. An active party of a sibling kind is no clash, as before (the unique index is per kind).
2. **Switching on is an explicit request on the same route.** The request carries `switch_on: true`. When the name matches a
   switched-off party, that same row is set active again (its `version` moves on, `updated_at` is set, and the audit log
   records `retail.cash_party.switched_on` with `active` before and after) and answered 200 with the party, not 201. Its name,
   contact and kind are untouched (the typed casing is not copied onto it), so every old expense and advance that names it
   keeps naming it exactly as before. When the name matches an active party, `switch_on` changes nothing: still 409
   `duplicate_party`. When nothing matches, the party is added as before (201) and `switch_on` is ignored.
3. **Only those who may manage the lists switch a name on.** `switch_on` needs `retail.expense.manage`; without it the
   request is 403 `permission_denied` and nothing is written. Anyone who may add a beneficiary (`retail.expense.record`) still
   learns that the name is switched off, with `may_switch_on: false`, rather than the misleading duplicate.
4. **The add sheet offers it back.** In the shared add sheet of the party picker (`party-picker.tsx`), a 409
   `party_switched_off` replaces the refusal with "<name> is already in the list, but switched off." and, for a caller the
   server says may switch it on, one button, "Switch on and choose", which sends the same name with `switch_on: true`, chooses
   the returned party in the field and closes the sheet, as an ordinary add does; the toast says "<name> switched back on".
   For anyone else the sheet says to ask someone who manages the expense lists to switch it back on (the rule is
   `retail.expense.manage`, not the owner alone), and Add to the list stays off until the name or kind is changed.
   Editing the name or the kind clears the offer. If another manager switched the same party on a moment earlier, the
   request finds it active (a switch_on retry looks at sibling kinds whether on or off) and is answered `duplicate_party`;
   the sheet then reads the list again and chooses the offered party (`existing_id`) as the server now holds it, its own
   kind and name, but only if it is on there. Otherwise the duplicate is shown as the refusal it is.

## Consequences

**Better:** the clean sheet no longer traps anyone: a retired name typed again comes back as the same record, with every old
expense still linked to it, by the person who may manage the lists and without a database change. The rule matches the one
already in place for expense items (ADR-118 decision 3), so the two add sheets of the Expenses form behave alike.

**Worse:** a person who may only record learns that a name exists and is switched off, which the active-only picker would not
have shown them; this is accepted, since the old duplicate refusal already told them as much. There is still no list
of switched-off parties to browse; a name has to be typed to be found.

**Watch for:** the name lookup compares `lower(btrim(name))`, which the unique index on `lower(name)` cannot serve, so each
add scans the tenant's parties of those kinds; fine at a few hundred names, worth an expression
index if the lists grow to many thousands. A party whose stored name has spaces around it (an old import) matches the trimmed typed name, so it is the one
offered back; two rows that differ only by those spaces (possible before this decision, since the unique index compares the
untrimmed name) resolve to the active one first, then the oldest. If the owner later wants the browsable "Switched off" row of
the issue's second option, it belongs to the shared data picker for every record list, not to this field alone.
