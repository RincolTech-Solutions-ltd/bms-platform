# ADR-181: A new shop's first item and first sale without a detour: General by default, the location question after the sale

## Status

Accepted, 17 Dec 2026 (issue #1153, slice 2; dev lead's standing rule of 17 Dec 2026). Amends ADR-174 decision 3 (the Category
on Quick add) and ADR-122 decision 7 (when the phone asks about location) for Sell. Follows ADR-180 ("nothing optional before
the first sale"). FR-RET-127. No migration, no API change, no new permission.

## Context

A real new trial owner (a spare-parts shop, on her phone, 17 Dec 2026) got stuck twice after slice 1 (ADR-180):

1. **Quick add's Category was needed, and a new shop has none.** The field said "No categories yet." and the only way on was
   "+ Add a category" inside the picker: name a category, read about item code starts, tap Add category, then back to the form.
   That is a detour before her first item, and a decision (how to group her stock) she did not need to take yet.
2. **Sell opened with the location question** ("The owner asks the app to note where each sale is made... Allow / No thanks")
   above the item search, as ADR-122 decision 7 put it "before the first sale". On day one it was the first thing she saw on
   Sell, and it reads as something she must answer before she can sell.

How others treat an item with no category, checked on 17 Dec 2026:

- **Square:** the category is optional on an item; a sale of an item with no category is reported as "Uncategorized" in the
  category sales report.
- **Zoho Inventory:** the category is an optional field of an item.
- **Loyverse:** the category is optional on an item (the item form starts with no category); we did not confirm from its help
  pages how its category report names such items.

All three let the first item be saved without choosing a category. Our own server already did the same for Quick add since
issue #632: a request without `category_id` files the item under **General**, made when missing (`CatalogueService.createItem`,
covered by `RetailQuickAddIT`), and refuses with `inactive_category` only when the owner switched General off. Only the form
insisted. Every item in this app has a real category: its item code comes from the category's code start (ADR-081 as amended),
and the category reports and drill-downs group by category id. An item with no category at all would need a "no category"
bucket in every report, the code rule and the importer; a default named category needs none of that.

## Decision

1. **Quick add's Category is optional and starts on General (amends ADR-174 decision 3).** The field is no longer marked needed.
   It shows, in this order: the category last chosen by this person at this shop (issue #688), else the shop's own active
   General, else "General" as the empty choice, which sends no `category_id`, so the server makes General with the item as it
   has since #632. A hint under the field says "Leave it on General if you are not sure. You can change it later." "+ Add a
   category" stays in the list for whoever wants another. The empty choice is offered only while the shop has no category
   called General, so General is never listed twice.
2. **A General switched off by the owner is respected.** Then the field is needed again and Add says "The General category is
   switched off. Choose a category.", the server's own words, before anything is sent; the server never switches General back
   on. This is the only case where the field is needed.
3. **Reports and drill-downs stay as they are.** The item is under a real category, General, with its own code start, so the
   category reports, the category drill-downs, the item codes and the import keep working with no "no category" case and no
   server change. The backend path is the existing tenant-bound one (`CatalogueService.createItem`, RLS and the bound tenant);
   nothing new reads or writes across businesses.
4. **Sell never asks about location above the search (amends ADR-122 decision 7 for Sell).** The sale form has nothing above
   the item search. The same one-time question, with the same reason ("The owner asks the app to note where each sale is made,
   so a sale can be checked later. Only the owner and the business administrators see it.") and "Saying no never stops a
   sale.", is a small line under a sale just saved (the receipt, and the receipt of a sale kept on the phone), below New sale,
   with two plain buttons, Allow and No thanks. It shows after every saved sale until this phone has answered, so in practice
   after the phone's first sale. Allow keeps the answer and asks the browser at once inside the tap; the next sale's form takes
   the position as before. No thanks, or a refusal in the browser, is kept and never asked again.
5. **ADR-122's privacy rules are unchanged.** Who reads a location (`retail.entry_location.read`), what is kept, that nothing is
   logged, audited or fingerprinted, and that an entry is never refused without one, all stand. The Usage and damage form keeps
   the question above it as before; once a phone has answered on either screen, neither asks again.

## Consequences

Better: a brand-new owner saves her first item by typing a name and prices, and opens Sell on the item search, with no question
to answer first. No server change, no migration, no new report case.

Worse: items added in a hurry pile up under General; the owner can move them later on Items. The first sale on each phone is
recorded without a location, since the app has not asked yet (ADR-122 decision 2 already allows any sale without one); the
owner's check of where sales are made starts with the second sale on each phone.

Watch: a shop that renames General keeps its items there, and the next Quick add, finding no General, offers "General" again and
the server makes a new one. "Not in the list? Add it here" on Sell and Add an item on Items still ask for a category; if a new
owner gets stuck there, the same rule applies.
