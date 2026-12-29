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
   person, the route and the id of the record. It is written in the transaction of the record. The answer itself is still deleted
   after 7 days, so the table holds no amounts and no words of the entry.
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
4. **The request is not compared again.** Within the 7 days a key sent with another request is refused, by a hash of the request.
   After them the person and the route decide: another person's key and another route's are refused as before. A hash kept for
   good would stop matching as soon as a release adds a field or a data key is retired. The phone's own entry would then be refused,
   and Fix, which makes a new id, would record it twice. The phone never changes an entry under the same id. So that a difference
   could never pass unseen, the phone says the amount and the day of the server's record beside a sent entry when they are not the
   ones it shows itself: "The server has it as UGX 2,500 on 26 Oct 2026."
5. **A list of items** makes many records, so its row keeps the lines it skipped instead of an id. The phone shows them again with
   Fix, and their quantities are not lost. The rest of the answer is read from the list that is sent.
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
- The late answer of a list of items does not name the categories and units it made, nor its purchase.

**Costs:** one small row per entry, never deleted while the business exists. `bms_app` may only read and insert, and a trigger
refuses a change, as on the audit log.

**Watch for:** a new route the phone may keep must call `onceForGood`, or it has the 7 days again. `RetailEntrySentAgainLateIT` is the
test to add it to; it also checks that the copy in `V203` finds the record of every kind.
