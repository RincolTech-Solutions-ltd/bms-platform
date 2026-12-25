# ADR-239: Each record is a page of its own

## Status: Accepted

Issues #1563 and #1565, found in the reviews of #1555 and #1560.

## Context

The router keeps a page drawn when only the id in its address changes: with Back, or a link from one record to another. When the second
record had been read before, no loading stood between them, so a form opened on one loan stayed open over the next, with its amount. The form
takes the loan from the page, so the money went to the second one. Tests on the code before this showed it for a loan, a savings account, an
investment, a payment to a supplier and a supplier's credit note. A few pages had a `key` against it; most did not, and nothing said when one
was missing.

## Decision

1. **One rule, in the router.** `defaultRemountDeps` in `app/router.tsx` is `recordOf` (`app/record-pages.ts`): a page is drawn anew when an id
   in the path of its address changes. It holds for every page, a new one too, and no page or route has a rule of its own.
2. **A record named in the query is listed.** Seven forms open on a record in the query (`?supplier=`, `?bill=`, `?memberId=`, `?advance=`,
   `?edit=`, `?again=`). `RECORD_IN_QUERY` names them, and each one's route hands the name on with `validateSearch`.
3. **Any other change of the query leaves the page as it is**: days, filters, a shop, a place in a list. A form open there stays. A list has no
   id, so it is never drawn anew by this rule, and Back finds its place as before.
4. **A draft belongs to its record.** A form with a kept draft has the record in the draft's name. The supplier payment and the supplier credit
   note had one draft for all; opened for a supplier or an invoice they now have one each. When another was picked by hand in such a form, the
   form starts empty the next time, with a new idempotency key.

## Consequences

**Better:** money and decisions stay with the record they were typed for, on every page, with no `key` to remember. What was typed for the
first record is there when the person goes back to it, where the form keeps a draft.

**Worse:** a form without a draft (a member's details, an appraisal, a decision) loses what was typed when the person goes to another record. It
did not belong to that record.

**Watch for:** a new form that opens on a record named in the query must be added to `RECORD_IN_QUERY`; the test cannot know that a new name is a
record. New landed cost (`?receipt=`), Sell (`?item=`) and Count stock (`?item=`) are left out on purpose: they add what the address names to one form.
