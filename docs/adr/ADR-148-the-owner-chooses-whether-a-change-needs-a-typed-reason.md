# ADR-148: The Owner chooses whether a change needs a typed reason

## Status

Accepted (issue #1042, the pilot shop's owner's request of 7 Dec 2026: "asking us to type reasons why there are changes in
sell price, when setting the prices, when editing savings, sales, and everything in the app ... delays the process.
Remove that field"). Made reversible as a per-business setting. Amended before merge by the owner's second decision of
7 Dec 2026 (00:46 IST, recorded on #1042: "Make it uniform for even other clients who will use the app, remember we are
using ours as the baseline"): the setting is **off by default for every business**, new and existing, and an Owner who wants
typed reasons turns it on. Requirement FR-RET-106. Builds on ADR-062 (the Owner), ADR-115 (an Owner-only setting read by
the retail screens), ADR-120 and ADR-137 (entry dates), ADR-044 (correcting mistakes) and ADR-047 (the Controls page).
Migration `V159` writes the explicit `false` for every retail business that holds no value; no new endpoint, no new
permission.

## Context

Over time the retail screens gained a typed "why" on almost every change: a sale line sold at a price other than the
list price ("Why is the price changed? (at least 5 characters)"), a list price change, a sale deleted or edited, an
earlier date chosen by the owner, a cash book record voided, a return, a payment on account or a supplier payment
reversed, an order, a quotation, a transfer or a purchase order cancelled, a usage entry recorded or undone, a goods
receipt released or voided, a supplier invoice that differs from the goods received, a supplier credit, and selling
above a buyer's credit limit. Each reason was added for a good purpose: it shows on the Controls page (ADR-047), in
the audit and in exports. For a busy shop whose owner is also the person who would read those reasons, the field is a
stop on every change: the owner reported a seller blocked at the till by a red empty box while selling at an agreed
price. The reasons he asked to remove are not rules: none of them decides whether the change is allowed.

Three ways were weighed:

- **Remove every reason field.** Simplest for the pilot shop, but every other business loses what it relies on, and the
  Controls page could no longer group the changes by why. Refused.
- **Make every reason optional for everyone.** Changes the behaviour of businesses that never asked for it, and a
  missing reason would leave a blank where Controls and exports group. Refused.
- **One Owner-only setting; off, a reason is optional and a fixed reason is written when nothing is typed.** The audit,
  the Controls page and the exports still have a reason to group by, and an Owner can turn typed reasons on at any time.
  Chosen. It was first written on by default, so other businesses kept the old behaviour and only the pilot shop switched it off;
  the owner then asked that every client behave as the pilot shop does (the pilot shop is the baseline of the platform), so it is off by
  default.

## Decision

1. **The setting.** `require_change_reasons` (boolean) in the business settings, default `false` (absent means off).
   Migration `V159` writes the explicit `false` for every retail business, not closed, that holds no value, and leaves a
   business that already holds one (true or false) exactly as it is.
   Only the Owner changes it (403 `owner_only` otherwise, as ADR-115), through `PATCH /settings`; the change is
   audited as `core.settings.updated` with the before and after values. `GET /settings` and `/me` carry it
   (`require_change_reasons`), so the app knows whether to ask. In Business set-up the Owner sees "Ask for a reason
   when something changes" with one plain sentence on what it does; it is unticked until they tick it. The screens read `/me`, which the
   server always sends; a profile without the field (one saved on a phone before this change) does not ask either, as
   the server reads it. A refusal for want of a reason (a session that read `/me` before the Owner turned reasons on)
   makes the app read `/me` again, so the box then shows as asked.
2. **One server rule, `ChangeReasons`.** A port of `core.tenancy` (implemented by the settings service) that every
   reason check calls. On: the reason is refused when missing or too short exactly as before (the same status, code
   and field). Off: whatever was typed is kept, however short; nothing typed keeps a fixed reason
   (`ChangeReasons.Fixed`): "Sold at another price", "Price changed", "Edited", "Voided", "Cancelled", "Reversed",
   "Undone", "Released", "Used", "Damaged", "Earlier date", "Savings amount changed", "Sold over the credit limit",
   "Credit given", "Invoice differs". The fixed words are written in the same column the typed reason was, so the
   Controls page groups them (it groups by the reason's words, ADR-047) and the audit and exports show them.
3. **What it covers.** Every reason that is only a reason: the price override on a sale line, online and kept offline
   (with the setting off and nothing typed, an offline sale at another price by someone who may change prices is no
   longer flagged `price_typed`), selling above the credit limit (the step stays, as one tap: a save with nothing typed is
   refused with 422 `credit_limit_confirm` and how far over the limit it goes, the screen asks "Sell anyway?" with one
   button, and the request sent again with `credit_over_confirmed: true` is kept as "Sold over the credit limit"; the
   permission `retail.credit.override` still decides, and while reasons are asked for the tap stands in for nothing. A
   sale the server builds itself, from an order delivered or a quotation turned into a sale, counts as confirmed, the
   person having taken that step on its own screen), a list price change, a sale deleted or edited, a
   return voided, a payment on account reversed, a quotation and a customer order cancelled, a cash book record voided,
   the savings amount changed (already optional, now keeps the fixed reason), the owner's earlier date, a usage or
   damage entry and its undo, a transfer voided or cancelled, and in purchasing a restock, goods receipt, supplier
   invoice, landed cost or supplier credit voided, a hold released, a supplier payment reversed, a purchase order
   cancelled, a supplier credit given and a supplier invoice that differs from the goods received.
4. **What it never relaxes.** Rules stay rules whatever the setting: the permissions (`retail.price.override`,
   `retail.credit.override`, `retail.sale.void`, `retail.entry.backdate` and the rest), the minimum profit (a price
   below cost needs `retail.price.below_cost`), the 7-day and first-live-day date rules (ADR-137) and the chosen-day
   handling of an offline entry, closed days, the approval rules (a void or return that needs a second person still
   does; the fixed reason travels with the request), the duplicate-name check of a product (an administrator still
   confirms with words that it is meant), the explanation an expense item asks for (set per item by the Owner, it is
   what the money was for, not why something changed), the bad-debt write-off (a loss decision with its own approval,
   ADR-043) and the discard of a refused offline sale, whose second reason for one's own sale is a control against an
   administrator hiding their own sale (ADR-067 decision 11 d).
5. **The screens.** With the setting on, every reason field is shown and required as before. Off, the field is not
   shown; one small "Add a note" link opens it as optional, and what is typed is sent. An earlier date chosen with
   nothing typed sends "Earlier date" as its reason, so the server still sees the day as chosen (ADR-067 decision 13,
   `OfflineEntry.unlessChosen`).
6. **The audit is complete without typing.** Who, when, the device and the offline flag are recorded as before; the
   before and after values (the list price and the sold price of a line, the old and new prices of a price change, the
   replaced and replacing sale of an edit) are kept as before; only the words are fixed.

**Amended on 23 December 2026 (issue #1476, the same owner's request).** The quantity corrected on My stock (ADR-044 decision 3) was missed and
follows the setting too. The reason is one field that takes any words, with two ready ones as chips that
fill it in. A ready one keeps its code; the person's own words are kept as written under the code `other`, in the history, Controls and exports.
Off, nothing is needed: with none the code is `quantity_changed` and the words "Quantity changed" (`V197` lets the column hold both). It is a
correction like the others, never shrinkage. On, a missing reason is refused on `reason_code`. The review of a stock count asks for no reason. Looked at and left as they are: what a
returned item came back for (it is what the credit note says, not why something changed), the note to a counter whose count is sent back (it is
the message), the note that settles a sale made offline that clashed, and the rules of decision 4.

**Amended on 1 January 2027 (issue #1865, the same owner's request, made again).** Two of the rules of decision 4 turned out to be a rule
and a reason together. The rule stays; the words follow the setting.
- **Writing off a debt (ADR-043).** What guards it is its own permission, the second administrator, the notice to the others and the
  audit row, and none of them changes. The words only said why. Off, nothing needs to be typed and "Written off" is kept, on the
  write-off, in the audit, on Controls and in the request that waits for the second administrator. A request is checked when it is made and
  never again.
- **A second item with the same name (ADR-044).** An administrator still has to say that it is meant: the first save is always refused with
  `duplicate_product_name`, for anyone. Off, saying so is one tap, **Add anyway**, with a note if they like. The app then sends the fixed words
  "Same name, different item" as `duplicate_reason`, which is kept with the item. While reasons are asked for the server takes those words
  as no reason (422 on `duplicate_reason`), so a phone that has not heard of the setting yet is stopped and asks. A new field that only says
  "yes" was weighed and refused: every route that names an item would carry it beside the reason it stands for.
- **Correcting a purchase** was covered by decision 3 on the server from the start, and its page still asked. It no longer does.

Looked at again and left as they are, each being more than a reason: the discard and the settling of a refused offline sale (ADR-067), what
an expense item was spent on, why a returned item came back (the credit note says it), the note to a counter whose count is sent back, the
notes that close a difference in mobile money matching, move or return a payment that matched nothing, close a problem of an import or
start text messages to a person again, everything in lending, and what the platform's own operators do.

## Consequences

**Better:** every shop sells and corrects without being stopped to explain, at the till and offline, the same for the pilot shop
and for every other business. Controls, the audit and the exports keep a reason for every change, so the counts and the
grouping still work, and an Owner who wants typed reasons turns them on at any time.

**Worse:** a business that relied on typed reasons loses them at this deploy until its Owner ticks the setting; the
release note says so. With the setting off, the Controls page shows fixed words where a typed story would have been; an Owner who
reads Controls must ask the person, or turn the setting on. The API accepts a missing reason on these routes, so the
OpenAPI contract no longer marks them required; the server, not the schema, now says when one is needed.

**Watch for:** a new reason added to a screen or a route must go through `ChangeReasons` (and the screen's
`useChangeReasons`), or every business will be asked again. A reason that is in fact a rule (a control against fraud, a loss
decision) must say so here and stay required. If an Owner turns the setting on after records were made with it off,
earlier fixed reasons stay as they are; a reason checked once is never checked again (an approval executed later keeps
what it carries, `ChangeReasons.kept`). An entry kept on a phone is judged by the setting as it was when it was made:
turning reasons on stores the moment (`require_change_reasons_since`, the database clock), an entry made before it is
kept with its fixed reason and one made after is checked as any request is (`ChangeReasons.requiredAt`), so an offline
block alone never gets past the check. One exception, on purpose: a sale kept offline is never refused (ADR-067), so it is judged when it arrives,
and one at a changed price with no note, made while reasons were off and sent after the Owner turned them on, is
recorded as charged with a `price_typed` flag for the Owner to look at, as any unexplained price typed offline is. The
words of `ChangeReasons.Fixed` are stored values that Controls and the exports group by: they are never translated in
place, and changing one is a data change that needs a migration of the rows that carry the old words. A known limit,
older than this decision: the new order and new quotation forms have no reason box, so with reasons on and price lists
on, a typed price there is refused (422 `override_reason_required`) with nothing to fill in, as it was before; with
reasons off, the default, they save. A box on those forms is a change of its own.
