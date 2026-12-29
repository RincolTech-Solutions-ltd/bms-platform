# ADR-249: An entry of the phone is recorded once, however late it is sent again

## Status: Accepted

Issue #1740. Amends ADR-067 (decisions 5 and 13) and adds to ADR-120 decision 8. Migration `V203`.

## Context

The phone sends each entry it keeps under the entry's own id, as its `Idempotency-Key`. The server kept a key for 7 days and then
deleted it, with the answer it stored. An entry whose answer was lost, on a phone that came back after more than 7 days, was
therefore a new entry to the server. For a member of staff an expense or a banking of that age is refused, and the phone said "Not
recorded" of an entry that was. For the owner, who may enter an older day, it was recorded a second time. Sales were safe: their
`client_sale_id` is on the sale for good (ADR-067 decision 5). So were new items, suppliers and the like (ADR-151, ADR-153).

Quick add was only half safe. Its temporary id kept the item from being made twice, and its opening stock was added again.

A stock count could do more than repeat itself. Sent again, it was judged as a new count, and it put the stock back to what was
counted then, although the counter had recorded usage since.

## Decision

1. **The server keeps what each entry became, for good.** `recorded_entries` holds one row per entry: the business, the key, the
   person, the route, what was sent (decision 4) and the id of the record. It is written in the transaction of the record. The
   answer itself is still deleted after 7 days, and no typed words of the entry are kept.
2. **Which routes.** Every entry the phone keeps that had nothing permanent of its own: expenses, savings (both routes), bankings,
   withdrawals, deliveries, stock moves, usage, stock counts, sale payments, account payments and their reversals, price changes,
   advances, repayments, Quick add, and a list of items. They call `Idempotency.onceForGood`. A new route the phone may keep calls it
   too. A Quick add keeps its item's id and is answered with the item as it is now, with no quantity, as nothing is added.
   Every kind the phone's outbox keeps (`EntryKind` and `ENTRY_PATHS`), and whether its id is kept in `recorded_entries`:

   | Kind | Route | Kept | Why not |
   |---|---|---|---|
   | `sale` | `/api/v1/retail/sales` | no | its `client_sale_id` is on the sale for good, unique in the business |
   | `expense` | `/api/v1/retail/expenses` | yes | |
   | `savings` | `/api/v1/retail/savings`, `/api/v1/retail/savings/sales-staff` | yes | |
   | `banking` | `/api/v1/retail/bankings` | yes | |
   | `withdrawal` | `/api/v1/retail/withdrawals` | yes | |
   | `purchase` | `/api/v1/retail/purchases` | yes | |
   | `transfer` | `/api/v1/retail/transfers` | yes | |
   | `usage` | `/api/v1/retail/usage` | yes | |
   | `stocktake` | `/api/v1/retail/stocktakes` | yes | |
   | `items` | `/api/v1/retail/products/import` | yes | |
   | `sale-payment` | `/api/v1/retail/sales/{id}/payments` | yes | |
   | `account-payment` | `/api/v1/retail/customers/{id}/payments` | yes | |
   | `payment-reversal` | `/api/v1/retail/customers/{id}/payments/{id}/reverse` | yes | |
   | `price` | `/api/v1/retail/products/{id}/prices` | yes | |
   | `advance` | `/api/v1/retail/advances` | yes | |
   | `repayment` | `/api/v1/retail/advances/{id}/repayments` | yes | |
   | `quick-add` | `/api/v1/retail/quick-add` | yes | |
   | `item` | `/api/v1/retail/products` | no | its temporary id is kept for good in `retail_new_item_refs` and the item made first answers |
   | `category` | `/api/v1/retail/categories` | no | its temporary id is kept for good in `retail_new_record_refs` |
   | `unit` | `/api/v1/retail/units` | no | as a category |
   | `party` | `/api/v1/retail/cash-parties` | no | as a category; a name already there answers with the party it names |
   | `supplier` | `/api/v1/retail/suppliers` | no | as a category |
   | `customer` | `/api/v1/retail/customers` | no | as a category |

   A record alone may rest on its temporary id. An entry that also moves money or stock may not, which is how Quick add was
   missed. A test of the phone (`entries.test.ts`) reads this table: a new kind without a row fails, and so does a "no" for a kind
   that has a day.
3. **Sent again after 7 days, the record answers as it is now**, with `Idempotent-Replayed: true`, and nothing is written. Within the
   7 days the stored answer is replayed as before. A record voided, undone or reversed since is answered with that state, and the
   phone says "It was recorded before and has been voided since." It is never shown as refused. An expense that waited for approval is
   answered with the expense it became, or with the request and how it ended.
4. **Another entry under the same key is refused, however late.** The phone's outbox never changes an entry under the same id, but
   an open form does: after an error of the server it keeps its key, and the person may change the amount or the day and save. Within
   the 7 days such a request is refused with 422 `idempotency_key_reused`, by a hash of the request. After them it is refused the same
   way, so the form keeps what was typed and says that the first entry was saved. Another person's key and another route's are refused
   as before.
   - **Kept is what was sent, not a hash of it.** A hash covers every field, but it changes when a release adds a field to a request
     (an empty field is part of the JSON) and stops matching when a data key is retired. The phone's own entry would then be
     refused, and entered again it would be there twice. So the row keeps the facts of the request, in `sent`: its numbers,
     days, ids, yes or no, how it was paid, whether goods were used or damaged and what a package is for. A list of items is kept as its SHA-256.
   - **Compared field by field, by name.** A field that is empty, false or 0 now and unknown to the kept request is a field a release
     added, and decides nothing. A kept field that the request does not have any more decides nothing either, unless it is one that a
     request leaves out when it is not chosen (`SentFacts.LEFT_OUT` and the choices above). The phone leaves "paid from" out for shop
     cash, so an expense first paid from the bank and then from shop cash is another entry. `SentFactsTest` finds these fields in the
     requests. Every other difference in what is kept makes it another entry.
   - **Never compared with the record.** A record voided, undone, reversed or changed since is still answered.
   - **Other text is not kept**, as typed words can hold a name or a telephone number. When only an explanation, a note, a reason, the
     name of a new item, the time of a banking or withdrawal, or the version of the item a price was set on is another one, the late
     request is answered with the first entry, and the change is not saved.
   - **Keys that `V203` copied.** Their request was never kept, only its answer: the record as it was first recorded. The copy makes
     the facts from that answer, and what the server filled in itself is not compared. Another amount, shop, item, quantity or way of
     paying is refused as above, where the answer names it. The answer of an expense that waited for approval names only its amount.
     Refused too is another day of an expense, savings or a payment, and of the others when a reason was sent with it; without a
     reason the server may have used the day the entry was made on the phone, so the day proves nothing. What is not noticed for
     such a key is listed under Consequences.

   So that a difference could not pass unseen where none of this applies, the phone says the amount and the day of the server's record
   beside a sent entry when they are not the ones of the entry: "The server has it as UGX 2,500 on 26 Oct 2026." The day of the entry
   is the one chosen in its form, else the day it was made.
5. **A list of items** makes many records, so its row keeps the lines it skipped instead of an id. The phone shows them again with
   Fix, and their quantities are not lost. The rest of the answer is read from the list that is sent. For a list that `V203` copied
   the row has every line with its quantity, and a list with other lines or quantities is refused.
6. **An entry that never reached the server is judged as before**, however old it is. No row means a new entry: the owner's is
   recorded on its own day, and a member of staff's older than 7 days is refused.
7. **Where it stands in the lock order** (ADR-120 decision 8). The lock of the business and the key is the first lock of the request,
   as before. The row is read and written only under that lock, so no other request can be writing the same row and the insert
   waits for nobody. It comes last, after the work, and adds no lock to the order.

## Consequences

**Better:** an entry is there once, whoever sent it and however late. The phone no longer says "Not recorded" of an entry that was.

**What stays open:**
- `V203` copies the keys still held when it is deployed. An entry whose key was deleted before that cannot be recognised: sent
  again, it is judged as new, as it was until now.
- An entry recorded by the release before this one, after `V203` ran, keeps its key for 7 days only. That is the short time of a
  deploy, or the time spent on that release after a rollback.
- After the 7 days the change of a text that is not kept is not noticed (decision 4).
- Of a key that `V203` copied these changes are not noticed either:
  - of an expense that waited for approval: anything but its amount;
  - of a delivery, a Quick add or a list of items: a price, how the goods are shared over the shops, and wholesale prices;
  - of a delivery: the unit or the pack size of a line, as five pieces and then five boxes;
  - of a Quick add: the packages, the category and unit of the new item, and the supplier owed when it was bought on credit;
  - of a list of items: which line was which item, and how it was paid;
  - of a count: whether it was to be saved at once, and which big drops were ticked as right;
  - of a payment on account: which sales it was for;
  - of an advance: who took the money;
  - of savings recorded by someone who may not see the amount: another amount;
  - a day without a reason, other than of an expense, savings or a payment;
  - a day or another field that was added or taken away, such as the person on an expense. "Paid from" of an expense or a Quick add
    is noticed both ways.

  They are the entries of the 7 days before the release, and only when the form was kept open and changed for more than 7 days.
- The late answer of a list of items does not name the categories and units it made, nor its purchase.

**Costs:** one small row per entry, never deleted while the business exists. `bms_app` may only read and insert, and a trigger
refuses a change, as on the audit log.

**Watch for:** a new route the phone may keep must call `onceForGood`, or it has the 7 days again. `RetailEntrySentAgainLateIT` is the
test to add it to; it also sends every kind again as `V203` copies it. A release may add a field to one of these requests, or take away one
that is not in `SentFacts.LEFT_OUT` or its choices. It may not fill in, before `onceForGood`, a field that a phone left out, nor read an old field under a new name: an entry still
on a phone would then be refused as another one.
