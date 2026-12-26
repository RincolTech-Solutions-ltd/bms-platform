# ADR-239: Each record is a page of its own

## Status: Accepted

Issues #1563 and #1565, found in the reviews of #1555 and #1560.

## Context

The router keeps a page drawn when only the id in its address changes: with Back, or a link from one record to another. When the second
record had been read before, no loading stood between them, so a form opened on one loan stayed open over the next, with its amount. The form
takes the loan from the page, so the money went to the second one. The same happened to a record named in the query (`?supplier=`), and to one
opened in place over its list (`?sale=` on Credit sales, `?advance=` on Advances). Tests on the code before this showed it. A few pages had a
`key` against it; most did not, and nothing said when one was missing.

## Decision

1. **An id in the path: one rule, in the router.** `defaultRemountDeps` in `app/router.tsx` is `recordOf` (`app/record-pages.ts`): a page is
   drawn anew when an id in the path of its address changes. It holds for every such page, a new one too, and no route has a rule of its own.
2. **A record named in the query is listed.** `RECORD_IN_QUERY` names the eight pages that are about one: New loan application and Register
   collateral (`?memberId=`), Repay an advance (`?advance=`), Change an expense (`?edit=`), Buy stock again or edited (`?again=`, `?edit=`),
   supplier credit note (`?bill=`), supplier payment (`?supplier=`) and Imports to sign off (`?run=`).
3. **A record opened in place over its list has its own key.** The page must stay, so the list keeps its place, and what is drawn for the
   record carries `key={id}`: a sale on Credit sales and Controls, an advance, a stock move, a count waiting for the owner, the price of an item,
   a price list, and an investment product (that one is in the page's state, not in the address).
4. **Any other change of the query leaves the page as it is**: days, filters, a shop, a place in a list. A form open there stays.
5. **A draft belongs to its record.** The supplier payment, the supplier credit note and Repay an advance had one draft for all records. Opened
   on a record they now have one each. When another supplier, invoice or advance is chosen in the form, that is going to that record's page: what
   is typed goes to its draft with the same idempotency key, and the address names it (`handTo`, `useRecordAddress`). A save whose answer was
   lost and that is repeated after a reload is therefore one payment. Two exceptions: work already typed for the other record is never written
   over, so then each keeps its own; and what may be recorded already (`api/sent-keys.ts`, not a clear refusal) stays with the record it went for, with its key, so the other one
   starts with nothing of it. The choice waits while a save is on its way.
6. **A form keeps the draft it opened with.** The address changes before the page does, and the shell draws the old page once more in between, so
   a page that reads the address itself has the next record for a moment. `usePersistedDraft` therefore keeps the name it was first given, and
   a form whose draft names a record has that record in its `key`. Without this, Repay an advance wrote the draft and the key of one advance over
   those of the next. The tests draw their pages under a root that follows the address as the shell does.

## Consequences

**Better:** money and decisions stay with the record they were typed for. What was typed for the first record is there when the person goes
back to it, where the form keeps a draft.

**Worse:** a form without a draft (a member's details, an appraisal, a decision) loses what was typed when the person goes to another record. It
did not belong to that record. Clear this form on a supplier payment keeps the supplier the address names.

## A save answered after the page moved on (issue #1568)

A save still on its way when the page moves on keeps its own record, draft and key. Its answer used to take the person off the record they were
now on, and a failure that came that late was shown nowhere.

7. **A late answer leaves the page alone.** A form goes to what it saved, back to its list, or closes what is open in place only while it is still
   on the screen and the person is not already on the way elsewhere: `useNavigateHere` and `useWhileHere` (`app/ui/still-here.ts`), also inside
   `useLeave` and `useComeBack`. A count, an item or a payment on one sale closes only itself, never another one
   opened since. What the server said a sale still owes is kept either way.
8. **A late failure is told where the person is.** Every staff mutation names what it writes in `meta.what`, or states above it that it saves
   nothing (`busy-guard.test.ts`). When it fails and no form on the screen shows it any more, or while the next page is still being fetched, a
   notice at the top of the page says it. These notices are a list of their own: no toast hides one, and each stays until the person closes it.
   The newest is shown with how many more there are, so several leave a form on a small phone usable. A write that sends parts (a changed item,
   prices to check, a list of items or of names) tells each refused part, or how many, the same way.
   The words and the key are taken once, as the write is sent, since the form may be filled in for another record by the time the answer comes.
   With the form still there, the form alone says it. The loan application, its appraisal and
   decision, a member and an item of collateral save without a mutation and do the same with `failureTeller`. The other forms that save by hand
   still fail in silence when they were left; they are listed on issue #1576. None of them moves money: they are settings, people, sign-in,
   the notes and sending of an application, and the valuation, custody and release of collateral.
9. **A lost answer is not called a failure.** Only a clear refusal by the server is "not saved"; otherwise the notice says that it may be saved
   and to check. The app updating is no such refusal, and neither is any answer while an earlier try under the same key has had none
   (`keyMayBeRecorded`). An application whose last answer was lost is looked up first. Nothing one person sent, saved or failed, is told to the
   next at a shared phone: a sign-out takes the notices away at once, also with no answer from the server.
10. **A delivery opened to edit has one draft for the whole visit.** Found voided later, by a colleague or by the edit itself when its answer was
   lost, it is entered again with what was typed and the same key, so the server refuses it rather than recording a second delivery.

**Worse:** a notice lives in the page, so a reload before it is closed loses it. The draft and the key, where the form has them, are kept.

**Watch for:** `record-pages.dom.test.tsx` holds the list of every name a route or a page reads from the query, each declared as a record or not,
and fails on a new one. It reads the ways of asking for the query that the app uses today; a page that asks in a new way is not seen. A record
kept only in a page's state is not seen either: rule 72 of `docs/ui-rules.md` is the reminder. New landed cost (`?receipt=`), Sell, Count stock
(`?item=`) and Move stock are declared as no record on purpose: they add what the address names to one form.
