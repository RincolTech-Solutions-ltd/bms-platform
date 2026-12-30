# ADR-153: Records added offline, and Quick add, have temporary ids the server resolves

## Status

Decision 8 is carried further by ADR-154 (issue #1055, final slice): every online-only screen says so before the person starts,
and the stock count, Move stock and usage of a new item and a repayment of a kept advance are kept offline.

Decisions 1 and 2 are narrowed by issue #1584: a category, a unit or a supplier is added in the shared add sheet once the list has been
read on this phone (a list read as empty counts), so nobody adds one that is already there. Until then the picker says the list is
not loaded, and still offers the records added on this phone.

Accepted (issue #1055, last slice, the pilot shop's owner's report of 7 Dec 2026: "you cant add an item when you are offline ... same
should apply to sales, expense, purchases, savings and all entries"; the owner leaves AppSheet only once every entry works
offline). Carries out ADR-151 decision 8 for Quick add, Items and the shared add sheet; amends ADR-067 decision 13 and
NFR-OFF-04 again; builds on ADR-151 (a temporary id the server resolves), ADR-152 (the same outbox for payments and advances)
and the #1041 pattern of ADR-137 decision 8 (a refusal on the entry with Fix, the chosen day kept). Migration `V161`; no new
endpoint, no new permission.

## Context

After ADR-151 and ADR-152 a phone with no data could sell, buy, record the daily entries, take payments and advances, change a
price and add an item on Sell and Buy stock. It still could not:

- add an item on Items or Quick add (both said, before anything was typed, that they need the internet);
- add a category, a unit, a beneficiary or advance party, a supplier or a customer in the shared add sheet (issue #688). Buy
  stock hid its "+ Add a supplier" row offline, so a delivery from a supplier the shop had never used could not be recorded.

Those records are named later by other entries made on the same phone: an item in the new category, an expense paid to the new
beneficiary, a delivery from the new supplier, a sale to the new customer. ADR-151 weighed how such a parent is made offline
and chose a temporary id the server resolves; decision 8 planned the same for these kinds. Two shapes were weighed for keeping
the temporary ids on the server:

- **A `client_ref` column on each record's own table** (five columns and five unique indexes). Each module would resolve its
  own. Refused: five migrations' worth of changes to busy tables for one idea, and five places to keep the same rules (made
  once, the record wins over a temporary id that equals its id, another kind's id is refused).
- **One append-only table for every kind (chosen),** as `retail_new_item_refs` is for items, with the kind on each row, behind
  one interface in the catalogue module, which every retail module that names these records already depends on.

## Decision

1. **A temporary id per new record.** The shared add sheet on a screen whose routes resolve it makes a random UUID,
   `client_ref`, for each add, and sends it online too, so an add whose answer was lost and is sent again from the outbox makes
   the record once. Offline, or when the network drops with no answer, the record is kept in the outbox as an entry of kind
   `category`, `unit`, `party`, `supplier` or `customer` for its usual create route, the body exactly as sent online plus
   `client_ref`, with no `offline` block (a record has no day). The entry keeps the record as its picker shows it
   (`newRecord`: the temporary id and the name).
2. **It is chosen at once and listed.** The sheet answers the kept record and the picker chooses it. The pickers of the screens
   whose routes resolve it list every such record still on the phone (Category and Single unit on Sell and Buy stock's Add it
   here, Items and Quick add; Supplier on Buy stock; Beneficiary and party on Expenses and Advances; Customer on Sell offline,
   where a typed buyer is kept as a new customer by its own button). Online they list only one the server already has, and an
   entry saved online that names one not sent yet is kept on the phone and goes after it (ADR-151 decision 7).
3. **Made once.** `POST /retail/categories`, `/units`, `/cash-parties`, `/suppliers` and `/customers` take `client_ref`, lock it
   for the transaction, and keep one row in `retail_new_record_refs` (the temporary id, the kind, the record) in the transaction
   that makes the record. The same `client_ref` again answers 200 with the record already made and `Idempotent-Replayed: true`.
   A `client_ref` that is a record's own id, or another kind's temporary id, is refused (422 `client_ref_taken`). The record is
   made by every rule of an online add (a name already in the list is refused, and the person renames it on the phone).
   A customer is sent under one id however often its add is pressed (issue #1756): + Add a customer on Sell, orders and quotations,
   Add this customer on a credit sale, and the one Sell keeps offline. The phone keeps the id with the name and the phone number it was
   sent with, for each person and beside the forms, so it is the same after the sheet was closed, the sale was saved or cleared, or the
   app was opened again. It goes when its customer is chosen or the person says it is another one, and at a sign-out. A day after its
   last press it is not used any more, and the name and the number leave the phone at the next read, at the start of the app or within
   the hour while the app is open. Another name is another customer, and so is the same name once the first was chosen.
   The server's answer decides what happens then. 201, made now: the customer is chosen, no question. 200, the server had it already:
   the app asks "Use this customer" or "Add another customer" (under a new id), with or without phones, since the buyer may be another
   person of that name and a debt must not go to the wrong one. The one exception is the same person pressing again: the name and the
   phone stood untouched in the form since the press that made the id, nobody else was chosen, and the
   customer has the phone typed. Then the customer is chosen unasked.
   Any typing in them, Pick an existing customer, another customer chosen, the sheet closed, the sale sent or cleared, or the screen
   left ends that. So when another buyer comes in the open form, also one of the same name and also with the lines taken off by hand,
   the first one's customer is asked about and never chosen for them. What the app cannot see is a next buyer for whom nobody touches
   the name that stands there: the form still says the first one, and so does the sale.
   An answer chooses, or asks, only while the form is as it was at its press; otherwise the customer is only in the list, and the app
   says so, without a green check, unless that customer was chosen meanwhile. The server makes the second customer, since a customer may
   share a name. Offline nobody can be asked: the id is used again only for the same press, or for a name with the same phone; otherwise
   it is a new one. A phone typed on a credit sale is dropped once a name is typed in the offline field, which does not show it. A second customer is the smaller mistake.
4. **Resolved by the server, before anything else.** `POST /retail/products` resolves a temporary `category_id` and `unit_id`;
   `POST /retail/quick-add` the same; `POST /retail/expenses` a temporary `party_id`; `POST /retail/advances` a temporary
   `party_id` and `taken_by_party_id`; `POST /retail/purchases` a temporary `supplier_id`; `POST /retail/sales` a temporary
   `customer_id`. Each replaces the temporary id by the record it became before the Idempotency-Key, the checks and the audit,
   so a retry under the same key is the same request. An id that is neither a record nor a temporary id the server knows is
   left as sent and refused by the route's own check (no such supplier, party, category); nothing is kept under the key, so the
   same request is taken once the record arrives. Temporary ids are rows of the business under row-level security.
5. **Quick add is kept too.** Offline, Quick add is kept under its Idempotency-Key as an entry of kind `quick-add`, with the
   `offline` block of every entry of a day (review of #1058): `QuickAddRequest` takes it, outside what the key covers
   (`forKey`), and dates the opening stock the day the Quick add was made (`OfflineEntry.madeOn`), so the sales made after it
   that day never leave the item short. Its new item has a temporary id (`client_ref` of `QuickAddRequest`, the key's own
   value), resolved by sales and deliveries as an item of ADR-151 is, and shows at once in Sell's and Buy stock's lists.
   Packages, a photo and paying from the till (Quick add's purchase) are never kept: the form says so before anything is typed
   and at Add, plainly. Since issue #1740 (ADR-249) what the key became is kept for good, so the opening stock is added once
   however late the entry is sent again; a Quick add with packages or paying is only ever sent online, even when the network drops during the
   send; and the server refuses `paid_from` with an `offline` block (422 `offline_paid_from`), so no money leaves a till on a
   day the phone guessed. A photo chosen before the network dropped is said not to be kept.
6. **Items keeps a simple new item.** Offline, Add an item on Items keeps the item as Add it here does (ADR-151): kind `item`,
   `client_ref` made once per form, the name check left to the server. Sizes and colours and packages are not kept: said before
   anything is typed and at Save. A change of an item stays online, as before.
7. **Same rules as every entry.** One outbox, oldest first, a key per entry; an entry waiting for a new record says which one
   ("Waits for the new supplier Test Depot to be sent first.") and never holds up an entry that does not name it; a refused
   record shows the server's words with Fix (its name, put right in place in the outbox under the same temporary id), Send again
   and Discard (which says how many entries use it). Nothing is ever dated again by the phone.
8. **Online only, said before.** Voids, approvals, user and role changes and closing a day stay online and say so before the
   person starts; the add sheets of screens whose routes do not resolve a temporary id (purchase orders, orders, quotations,
   price lists, settings) send online only, as before.

## Consequences

**Better:**

- A shop with no data adds the supplier, the category, the beneficiary or the customer it needs where it needs it, and the
  delivery, the item, the expense or the sale that names it, exactly as on AppSheet; once online everything reaches the server
  once, the record first.
- One table and one interface serve every kind; a later kind adds a code and the routes that resolve it, not a mechanism.

**Worse:**

- A category added offline has no code start until it is sent, so a new item in it shows "made by the app once the new category
  is sent" in place of its code.
- A record's name check runs on the server when it is sent; a name already in the list is refused then and renamed on the phone.

**Watch for:**

- A new kind made offline must be resolved by every route that names it, with its own test, or its entries are refused by the
  route's own "no such" check.
- `retail_new_record_refs` grows by one row per record added from a phone with offline support; it is append only and small.

## Related ADRs

- ADR-151 (a new item's temporary id; decision 8 carried out here), ADR-152 (payments, price changes and advances offline),
  ADR-067 (the outbox; decision 13 amended), ADR-137 decision 8 and issue #1041 (a refusal on the entry, Fix, the chosen day
  kept), ADR-146 (a request that hangs reads as offline), ADR-150 (the installed app opens offline), ADR-147 (a switched-off
  party is offered back online), ADR-055 (the cash book is the till's).

Amended by ADR-243 (issue #1613): the kind `price_list`, for the first list Wholesale a phone shows and prices from before it is sent.
