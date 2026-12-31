# ADR-254: The owner opens a price list to everyone who sells, with a switch on the list

## Status

Accepted (issue #1808, FR-RET-155). Amends ADR-033 (price lists: who reads one and who sells from one) and ADR-243 (the list Wholesale,
and the lists on the phone). ADR-020 decision 5 as amended (the least staff may sell at) stands as it is.

## Context

Selling at Wholesale and reading a price list need `retail.pricelist.use` and `retail.pricelist.manage`, and only an administrator holds
them. A list was thought of as what one customer was promised. A shop that has one Wholesale list for whoever buys in bulk is another case:
the person at the counter must quote the wholesale price and sell at it, and had to ask the owner for it each time.

Granting the sales role the permissions is not the answer. `role_permissions` is one table for every business on the platform, so the grant
would open every list of every business, each customer's own prices included, and nobody could take it back for one shop.

## Decision

1. **The switch is on the list.** `retail_price_lists.staff_may_use` (migration `V208`), "Everyone who sells can use these prices". The owner
   turns it, with `retail.pricelist.manage`, on the list's card in Price lists and nowhere else. It counts at once and is
   audited like any change of a list. No permission or role changes. Quick add and Change only say how the list stands, with a link to Price lists
   that asks before it drops what was typed: a switch for the whole list, saved at once, has no place in the form of one item.
2. **Off unless the owner says so, on for Wholesale.** Every list that is there stays closed. A list that is made with no word about it is opened
   when it is named Wholesale, which includes the one the app makes, and closed under any other name. Renaming a list changes nothing.
3. **One rule.** `RetailPricing.PriceListRef.openTo(caller, branch)`: the list is in use, the switch is on, and the caller holds
   `retail.sale.create` (at the shop, where there is one). `SalesPricing` asks it for every sale that names a list: Sell, the prices of a sale, the live
   price check, an offline sale, an edit, a quotation. `PriceListService` asks it for every read. **A new reader of a list's prices asks it too.**
4. **A list that is not open is not there.** `GET /retail/price-lists` leaves it out for a seller, its items are 404, and a sale that names it is
   403, as before. A seller gets the prices of today and those that start on a later day, with that day: the phone keeps them so that they start on
   time with no network, and no page shows one before it starts. A seller never gets a price that has ended, who set a list for whom, or a mark about the cost. The two reads are authenticated
   routes that check in the service, since the answer depends on the list and not on one permission.
5. **The customer's own list is as it was.** It applies to that customer's sale whoever sells, and opens to nobody.
6. **On the phone.** A seller's copy keeps the lists opened to staff, so Sell takes them with no network. A closed list leaves the copy when it is
   next read (at a start, every 15 minutes, when an item is looked for on a copy older than two minutes, or when My stock or Prices and stock opens, which reads the
   lists alone, not the items and customers, and not twice in two minutes), and a person who loses the right to
   manage lists loses the closed ones at once, as buying prices leave (ADR-247).
7. **A sale made offline before that is recorded as it was charged**, and marked `price_changed` for the owner to look at, by the rule of a list
   that was switched off (ADR-243). The goods are gone, so it is never refused.
8. **My stock and Prices and stock show the open lists** beside the selling price, for the single unit and each package, by the rule of the sale
   (`resolvedHere`). There is nothing to change there. The owner sees there what the staff see.

## Consequences

- An owner opens or closes a list in one tap, for the whole business. A list cannot be opened at one shop and not at another, or to one person;
  that would be a table of its own, and nobody has asked for it.
- A phone that is offline when a list is closed goes on selling at it until it is online again. The mark on those sales is how the owner sees it.
- An app from before this release never asks for the lists as a seller, so it goes on as it was. This app with the server from before gets 403 and
  shows no choice. The release before leaves the column alone when it writes a list.
- A list with a minimum profit of its own goes by that minimum and not by its prices (FR-RET-153). Opened to staff, whoever of them may change a price can
  go below the price in it, down to that minimum. The rule is as it was; Price lists says it under the switch of such a list.
- Whoever may sell can read every price of an open list, one planned for a later day included. An owner who opens a customer's own list shows that customer's prices to the staff; the words
  under the switch say so.
