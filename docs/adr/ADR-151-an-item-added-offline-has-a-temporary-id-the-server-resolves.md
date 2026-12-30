# ADR-151: An item added offline has a temporary id the server resolves

## Status

Accepted (issue #1055, the pilot shop's owner's report of 7 Dec 2026: "you cant add an item when you are offline. I think the app
should allow you to add even if you are offline. same should apply to sales, expense, purchases, savings and all entries";
the owner will leave AppSheet only once the app works offline as AppSheet does). Amends ADR-067 decision 13 (the daily entries
kept on the phone) and NFR-OFF-04; builds on ADR-067 decisions 4 and 14 (one outbox, oldest first, one key per entry), ADR-116
(the lists kept for reading offline) and the #1041 pattern of ADR-137 decision 8 (a refusal shown on the entry, with Fix, and
the entry never dated again by the phone). Migration `V160`; no new endpoint and no new permission.

This is the first slice of issue #1055: an item added with Not in the list? Add it here on Sell and on Buy stock, and the sales
and deliveries of it made offline. The next slices use the same mechanism (decision 8). Decision 8 is carried out by ADR-153
(Quick add, Items, and categories, units, beneficiaries, suppliers and customers in the shared add sheet, on one table
`retail_new_record_refs`, migration `V161`).

## Context

Before this decision the outbox carried sales, expenses, savings, banking, withdrawals, deliveries, stock moves, usage and Add
many (ADR-067 decisions 12 and 13, issue #870), but a single new item could not be added offline: Add it here, Quick add and
Items all said "You are offline. Adding a new item needs the internet" after the person had typed it. A shop that meets an item
it has never stocked, with no data, could neither sell it nor record buying it, which AppSheet allows.

A new item is different from every entry the outbox carried: the sales and deliveries made after it on the same phone name it,
and its id is the server's. Three ways were weighed:

- **The phone makes the item's real id.** The phone sends its UUID as the item's primary key and everything else names it
  directly. Refused: the server would take a client's id for a row of a shared table, a collision with another business's row
  would surface as a conflict across tenants, and every other create in the platform makes its own id.
- **The phone swaps the ids itself.** Once the item is sent, the phone rewrites the queued sales and deliveries with the real
  id before sending them. Refused as the only mechanism: a sale's Idempotency-Key and client sale id fingerprint would then
  cover a request that changed on the phone after it was saved, and a sale whose answer was lost before the swap would go again
  as a different request.
- **A temporary id the server resolves (chosen).** The phone sends its temporary id with the item, the server keeps which
  item it became, and resolves it in what is sent later. The phone never changes a saved request.

## Decision

1. **A temporary id per new item.** Add it here makes a random UUID, `client_ref`, once per form. The new item is kept on the
   phone in the outbox as an entry of kind `item` for `POST /retail/products`, the body exactly as the form sends it online plus
   `client_ref`, with no `offline` block: an item has no day. The entry also keeps the item as the phone shows it
   (`newItem`): the temporary id, the name, the category, the unit and the prices, no code yet, no stock.
2. **It shows at once.** The lists the phone searches offline (the sale's copy of ADR-067 decision 2, Buy stock's saved list,
   the full screen picker of ADR-136) add every new item still on the phone, under its temporary id, in every branch. One the
   server took stays until a refresh brings the real item. The new item goes on the screen's line at once, so it is sold or
   bought before the phone is back online. A photo is not kept on the phone; it is added on Items once the item is sent.
   When one had been chosen before the network dropped, Add it here says so under its button, in the words of Quick add (issue #1739).
3. **Made once.** `POST /retail/products` takes `client_ref`, takes a transaction advisory lock on it, and keeps one row in
   `retail_new_item_refs` (the temporary id and the item it became) in the transaction that makes the item. The same
   `client_ref` sent again (a lost answer, a reload, a second tab) answers 200 with the item already made and
   `Idempotent-Replayed: true`, and does nothing; a name or price that differs from the item made is audited (`retail.product.client_ref_replayed`) and the
   phone then shows the item as the server answered. A `client_ref` that is an item's own id is refused (422
   `client_ref_is_an_item`), and an id that is an item is never read as a temporary id, so no item's sales can be sent to
   another. The item is made with every rule of an online add: the category's next code,
   the name rule (a name already in the list is refused, and the person fixes it on the phone).
4. **Resolved by the server.** A sale or a delivery kept offline names the new item by its temporary id, unchanged on the phone.
   `POST /retail/sales` and `POST /retail/purchases` replace each line's temporary id by the item it became before anything
   else, so the Idempotency-Key, the client sale id fingerprint, the stock, the journal and the audit are all of the real item,
   and a retry under the same key is the same request. A sale or a delivery, online or offline (review of #1056), that names
   an id that is neither an item nor a temporary id the server knows is refused with 422 `new_item_not_recorded` ("This uses an
   item added on the phone that is not recorded yet. Fix or send that item first, then send this again."); nothing is kept
   under the key, so the same request is taken once the item arrives. Temporary ids are rows of the business, under row-level
   security: another business's temporary id names nothing.
5. **Sent in order, never blocking.** The outbox still sends one item at a time, oldest first (ADR-067 decision 4). A sale or
   an entry whose request names the temporary id of a new item still on the phone and not yet sent waits for it, and says so:
   "Waits for the new item Test Soap to be sent first." It never holds up what does not use that item: the next sendable item
   goes. Once the new item is sent, what waited goes in its own place in the order. A form still waiting on a new item it sent
   online (ADR-067 decision 14) is still waited for.
6. **A refused new item is fixed on the phone.** Its refusal is shown in the server's words, as every refused entry is
   (#1041 pattern), with Fix, Send again and Discard. Fix opens the item's name and selling price in place, in the outbox, and
   sends it again under the same temporary id, so the sales and deliveries that use it go after it unchanged; what waited says
   "Waits for the new item Test Soap, which was not recorded. Fix that item first; this is sent after it." Discard asks first
   and says how many sales and entries use the item: the server refuses them too (decision 4), and their makers fix or discard
   them as any refused entry. Nothing is ever dated again by the phone.
7. **Only screens whose routes resolve it offer it** (review of #1056). Sell and Buy stock list a new item on the phone; every
   other item picker (Move stock, Count stock, orders, quotations, labels, purchasing) does not, until its route resolves a
   temporary id too. Online they list only a new item the server already has, and a sale or delivery saved online that still
   names one not sent yet is kept in the outbox and goes after it, so no form ever sends it first (a credit sale, which is never
   kept, waits with a plain line). A refusal reported for a sale of a new item (ADR-067 decision 8) is compared with the sale
   recorded under its client sale id after the same resolution, so it is closed by that sale.
8. **What cannot be done offline says so before the person starts.** A screen that does not keep its work on the phone says so
   before anything is typed, never after Save: Add it here on Count stock, Quick add and Items show a plain line with where an
   item can be added offline (Sell and Buy stock). The next slices of issue #1055 use decisions 1 to 7 for Quick add, Items,
   categories, beneficiaries, suppliers and customers in the shared add sheet, and then stock counts, price changes and
   advances; voids of old sales, approvals, user and role changes and closing a day stay online only and say so on the screen.
9. **An open form outlives the network (issue #1746).** On Sell the online and the offline search take each other's place, and Add it
   here stood inside each, so an open form went with everything typed when the network went or came back. It is now one form
   outside both. Online it is sent with its temporary id too, so a save that gets no answer keeps the item on the phone. The
   number held here is sent as a count at once, which needs the internet: offline it is not asked, and the form says so of a
   number already typed. A customer's name typed in one state goes on in the field of the other. On a phone, where the search
   covers the page, Add it here is offered in the search itself when nothing is found, and the words typed go into the form. With
   branch roles on, a form already drawn stays while the roles are read after the network came back; if they say the branch is a
   store, its words take the form's place, and the server refuses a sale there in any case.

## Consequences

**Better:**

- A shop with no data adds an item it has never stocked and sells or buys it at once, as on AppSheet; once online everything
  reaches the server once, the item first, each under its own key.
- The phone never changes a request it saved: keys and fingerprints keep their meaning, and a lost answer is safe.
- One table and one resolution step serve every later kind of record made offline (categories, parties): the next slices add
  kinds, not mechanisms.

**Worse:**

- A new item sold offline has no stock recorded until a delivery or a count: the sale is recorded with the short stock clash
  of ADR-067 decision 7, as any offline sale of an item the copy shows as out of stock.
- The name check of an online add (similar names) runs only on the server when the item is sent offline; a name already in the
  list is refused then and fixed on the phone, instead of warned about while typing.
- The phone shows the new item with "New item" in place of its code until the next refresh after it is sent.

**Watch for:**

- A phone that discards a refused new item leaves its sales to be refused too (decision 6): the outbox says how many before
  the discard; the support runbook says how to read `new_item_not_recorded`.
- `retail_new_item_refs` grows by one row per item added from a phone with offline support; it is append only and small.
- A later kind made offline must be resolved by every route that names it (decision 4), with its own test, or its entries are
  refused as `new_item_not_recorded`.

## Related ADRs

- ADR-067 (the outbox; decision 13 amended here), ADR-116 and ADR-136 (the lists kept on the phone), ADR-137 decision 8 and
  issue #1041 (a refusal on the entry, Fix, the chosen day kept), ADR-146 (a request that hangs reads as offline), ADR-150 (the
  installed app opens offline), ADR-081 (the category gives the code), ADR-044 (a name kept once per unit).
