# ADR-243: Wholesale prices are set where stock comes in, and the list Wholesale is there by default

## Status: Accepted

Issue #1613. Amends ADR-033 (price lists, issues #195 and #1345), ADR-067 (selling with no network, decision 2 on price lists) and
ADR-153 (temporary ids). Builds on ADR-101 (Quick add), ADR-151 (an item added offline) and ADR-240 (a save is noticed in one place).
Migration V199. One new route, no new permission.

## Context

A shop that sells the same item by the metre and by the roll, retail and wholesale, typed an item twice: the item, its stock and its
selling prices on Quick add or Buy stock, then its wholesale prices on Price lists, one price at a time. A business had to make its first
list before it could price anything, and with no internet a sale could not use a list at all. Three rules of the price lists stood in the
way of doing it in one place: a price that started today could not be changed today, an ended price stayed in force until midnight, and the
phone kept no list.

## Decision

1. **The two saves that bring stock in take the prices.** `POST /retail/quick-add` and each line of `POST /retail/purchases` (and its
   `/replace`) take optional `wholesale_prices` (a unit and a price, or `clear`), with `wholesale_list_id` or `wholesale_list_ref`. The item,
   its stock and its prices are one transaction under one key: all or nothing, and never twice. The fields are left out of the key's hash
   when they are absent, so an old app and a save kept by one work as before. The checks are those of the price list routes: the feature on,
   `retail.pricelist.manage`, a unit the item is sold in, one price per unit. A price at or below cost is saved and marked, and the mark goes
   only to someone who may see profit. Only a price the person changed is sent.
2. **Wholesale is there by default, made on first use.** Nothing is written for a business by a migration or at sign-up. Price lists shows a
   business with no list the card Wholesale, and the list is made by the first thing that needs it: opening the card
   (`PUT /retail/price-lists/wholesale`) or the first wholesale price. The three make it in one place, on the unique name, so two phones at once
   end with one list. *A row written for every business was the other way:* it would have touched every tenant, also those that never sell
   wholesale, and a new business would have needed a second path that does the same.
3. **A business that has a list, on or off, gets nothing new.** The prices go in the list named; else in Wholesale when it is on; else in the only
   list that is on; else the save is refused in plain words and the person chooses. A list is never switched on, renamed or passed over quietly.
   When a phone showed Wholesale as a list still to be made (`wholesale_list_ref`), no list of another name takes the prices.
4. **What is typed keeps its list.** The form remembers which list a price was typed for. While that list is not read, is off, or another one
   stands in its place, Save waits and the row says why, with two ways out: put the prices in the list shown, or take them off.
5. **A price counts at once, and a wrong one is put right the same day,** on Buy stock and on Price lists alike. An item of a list is still
   never edited. One replaced or ended on its first day is closed on the day before it began, so it covers no day, and every read for a day
   passes over it unchanged. Its row stays in the history as "Changed by its first day", since it may have been charged that morning. A
   price whose last day is today gives way to a new one. The guard trigger allows both and no more: a price that ran is never made to say that
   it did not, and a last day only moves forward to now, never back. Two people who change one price at the same time no longer get a refusal:
   the last one stands and both are in the history. A price with days still to come is left to Price lists.
6. **An old entry never puts a price back.** `decided_at` keeps when a price was set or taken off, by the phone's own time for a save kept with no
   network. A delivery that arrives later than a newer decision is saved with its stock, that price is left as it is, the answer marks it
   (`newer_kept`) and the person is told what stays.
7. **The phone keeps the lists** of whoever holds `retail.pricelist.manage`, with the items copy and never with a cost. Sell then offers the
   choice with no internet and shows what it will charge. The items never wait for the lists: they are read after the items are in use, and a
   read that fails, also at a cold start, leaves the lists of before. A change made on Quick add, Buy stock or Price lists is put in the copy
   from the server's answer; one still on the phone is read from the entry that holds it. A list just switched on is read first and then offered.
8. **A sale taken offline at a list is recorded as charged.** The server prices it from the list; a price that list had since the phone last
   read it is no typed price, and says `price_changed` when it differs from today's. A list that is off, or not this seller's, still tells
   which prices it had. Any other figure is `price_typed`, and so is every figure of a list nobody knows, with words that say why. The sale waits
   on the phone for the entry that makes its list.
9. **Sell offers the choice only when a list that is on has a price that counts today** (`prices_today`), so a shop that sells only at retail
   sees no change.

## Consequences

**Better:** one form for an item with all its prices; nobody makes a first list by hand; the wholesale price of today is the one charged a
moment later, online or not.

**Worse:** the check on `retail_price_list_items` is one day wider and a list can hold rows that never counted, which reads by range must pass
over (`valid_to >= valid_from`). Prices of a person's lists take more room on the phone.

**Watch for:** voiding a delivery does not put a wholesale price back, as the price is the list's own. The several items sheet has no wholesale
column: it is sent as an import file with one price per item and no packages. The page of an item changes its selling price by its own
route with its own offline entry, so wholesale prices there are a piece of work of their own. A customer's own list is not applied offline: the
phone does not know it, so that sale takes the normal prices, as before. Download my data lists a price changed by its first day with a last day
before its first.
