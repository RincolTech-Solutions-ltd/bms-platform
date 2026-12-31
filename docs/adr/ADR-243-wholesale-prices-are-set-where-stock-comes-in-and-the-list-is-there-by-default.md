# ADR-243: Wholesale prices are set where stock comes in, and the list Wholesale is there by default

## Status: Accepted

Issue #1613. Amends ADR-033 (price lists, issues #195 and #1345), ADR-067 (selling with no network, decision 2 on price lists) and
ADR-153 (temporary ids). Builds on ADR-101 (Quick add), ADR-151 (an item added offline) and ADR-240 (a save is noticed in one place).
Amended by ADR-254 (issue #1808): Wholesale starts opened to everyone who sells, and a seller's phone keeps the open lists.
Migration V199. One new route, no new permission. Amended 28 Dec 2026 by issues #1628 and #1625 (decisions 10 to 12, migration V200, two more routes), and
by issue #1624 (decision 13, migration V201), and 31 Dec 2026 by issue #1787 (decision 14, migration V205). Since issue #1621 a package left empty follows the price of the single unit (ADR-246).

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
10. **The item's own page changes them too (issue #1628).** Its Change sheet has the same row, from the same code, behind the same permission,
   and the sheet's one Save sends it as a part of its own: `PUT /retail/products/{product_id}/wholesale-prices`, under a key, with the checks and
   the one place that saves a list price. It never reads or writes the item, so the selling price and its version stay as they are; and the
   price change of an item never touches a list. *One request for the item and its lists was the other way:* the sheet already saves its
   parts apart and says which were saved, and a wholesale price would then have waited on a version that has nothing to do with it. With
   no internet the sheet keeps a new selling price only, and says that the quantity, the name and wholesale prices need the internet.
11. **The several items sheet says where to set them, and has no column.** A row has six fields already, which on a phone are a card each, and
   the list is saved as an import file with one price per item. A seventh field could hold only the price of the single unit, and in which
   list would have to be asked once for all rows. One line says: "Save the list first, then set wholesale prices on each item's own page."
12. **A price too low is said while it is typed, by the server's own rule (issue #1625).** `POST /retail/wholesale-prices/check` judges the prices
   typed as they will be marked once saved: by the list's bands, else the category's, else the general ones, on the item's catalogue cost
   or the cost this save brings. An item that is still to be added has no row, only a category, so V200 adds `bms_retail_profit_floor_in(cost,
   category, list)` and the function that takes an item now asks it: one rule, read by the sale, the mark and the check. The lowest price goes
   only to someone who may see profit. From anyone else a request with a cost is answered with nothing: judged by the cost of before the words
   would be wrong for this delivery, and with a cost of one's own choosing the bands could be read off the answers. Only the figure is hidden,
   not the yes or no: as on Sell, someone who sets list prices and may not see costs could feel one out by asking many prices. The check
   therefore takes from the same budget as the one on Sell (`PriceFloorCheckLimiter`, 180 a minute for a person). It warns and never holds Save, as a price below cost can be saved.
   Each price has its own answer: one package too large for any price is too low, and the others keep their warning (issue #1636).
13. **A price stopped before it starts gives back the last day it caused (issue #1624).** A price from a later day gives the open one before it
   a last day. Stopping the later one left that day in place, and after it the item sold at its retail price without a word. The row did not
   say why the day was set. The audit entry of the later price does (`replaced_item_id`), but the audit is a record for people and no rule
   reads it, so V201 adds `ended_by_item_id`: the later price that set the last day, null when a person chose it. When a price that has not
   started is stopped, the price that names it is open again, in the same transaction and under the same lock on the list; nothing else moves.
   When a planned price is replaced on its own first day, the name passes to the one that took its place, for the replaced one never counts.
   A last day that is brought forward is a person's and loses the name. All rows of before read as chosen by the owner. With several planned
   prices in a row only the last has no last day, so only that one can be stopped: from the last to the first, each gives back its own. A
   price that started today has started, and gives nothing back. The guard trigger takes a last day off only when the price it names was
   stopped before it ran. **The owner is told before confirming:** End asks once, and says that the earlier price goes on, or from which day
   the item sells at its retail price, at the price for a smaller quantity, or not at all from a strict list. The phone's copy keeps the
   name (`ended_by`) and follows the same rule, tested by the same cases (`fixtures/retail/price-list-stops-1624.json`). *Giving the open
   end back whenever the days touch was the other way:* it needs no column, but it would undo a last day the owner chose the day before the
   next price, which is how a price with dates is planned.
   Issue #1646: when the name passes to another price, the earlier price's history has an entry of its own (`retail.price_list_item.ended_by_changed`,
   with the price it named before and the one it names now). When the price was ended or replaced by someone else meanwhile, the question says that
   it was changed already and offers no End; with no internet it says that ending a price needs the internet.
14. **A wholesale price is held to the buying price, and staff may not sell below it (issue #1787).** Decision 12 judged a typed price by the list's
   bands, else the category's, else the general ones. Now a list with no set of its own is judged by the cost alone, and one still to be made too.
   One line under the prices says "Staff cannot sell below these prices.", on Quick add, Buy stock and the item's page alike; it is left out for a
   list with a set of its own, where the set decides, and until that is known. It holds for a sale made without the list too; where the item's own selling
   price is lower, that one sells. There is nothing to switch. The rule is ADR-020 decision 5, the amendment of 31 Dec 2026.

## Consequences

**Better:** one form for an item with all its prices; nobody makes a first list by hand; the wholesale price of today is the one charged a
moment later, online or not.

**Worse:** the check on `retail_price_list_items` is one day wider and a list can hold rows that never counted, which reads by range must pass
over (`valid_to >= valid_from`). Prices of a person's lists take more room on the phone.

**Watch for:** prices planned before V201 keep their last day when the later one is stopped, and the question on End says so. Voiding a delivery does not put a wholesale price back, as the price is the list's own. The item's page does not keep
wholesale prices with no internet; Buy stock and Quick add do. The check while typing needs the internet: without it only whoever sees costs is told
of a price not above cost. It judges on the catalogue cost as the mark does, where a sale uses the shop's average cost (FR-RET-04). A customer's own list is not applied offline: the
phone does not know it, so that sale takes the normal prices, as before. Download my data lists a price changed by its first day with a last day
before its first.
