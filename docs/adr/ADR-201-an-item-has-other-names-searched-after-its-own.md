# ADR-201: An item has other names, searched after its own

## Status

Accepted (2026-12-18, issue #1286, FR-RET-134). Builds on ADR-039 (search on every screen, the kernel `Search` and its rank)
and ADR-070 (barcodes, the shape this table copies); it supersedes neither. Migration V182, no new permission.
Amended 2026-12-26 (issue #1548): the ranks of decision 3 are those of ADR-039 decision 10; another name still comes last (4).

## Context

A spares shop names its parts the way the supplier's list does ("Brake shoe"), while the sellers and the buyers ask for them
by a local name ("mpapula"). A list handed over by a shop may carry such a name in brackets after a part, but brackets there
more often hold the make, the side or the size that tells two parts apart. Today the only place for them is the item's name, which makes the name long, puts the local
word into receipts and reports, and still finds an item by only one of its names. Sellers then search, find nothing and sell
under the wrong item or add a duplicate.

## Decision

1. **Other names are their own rows.** `retail_product_names` holds up to five other names per item (`name` of 1 to 120
   characters, stored in the item's own style, and the generated folded `name_key`, unique per item), tenant scoped with
   forced RLS, insert and delete only: a change replaces the item's set in one transaction and is audited with the item
   (`also_called` in the item's audit data).
2. **The API carries them on the item.** `also_called` is on every item read (left out when there are none), on create and
   on update (left out keeps the names, an empty list removes them). Blanks, repeats in any case or accent and the item's own
   name are dropped quietly; more than five, or one over 120 characters, is 422 `also_called`.
3. **Search finds them, after the item's own name.** The kernel `Search.Fields` gains `secondary(...)`: columns that match
   like the others but never raise the rank. The item search ranks an own-name or code match 0 to 3 as before and an item
   found only through an other name 4, so a local name never pushes down an item really called that. The stock lists use the
   same fields. The phone's own filter (the whole list in memory, and the offline copy) ranks them the same way and shows
   "Also called ..." under an item found only by one.
4. **The import takes them only from their own column.** An `also_called` column (or `other_names`, `local_name`) fills them,
   split at `/`, `,` or `;`, and the report says "Also called ..." on the row. Text in brackets is never taken out of a name:
   cutting a make off would give two items one name, so one would be skipped as a repeat and lost, and an item already held
   under its full name would no longer match when its file is imported again (review of #1288).

## Consequences

**Better:** a seller finds a part by the name the buyer used; the item's name, receipts and reports stay clean; an import
fills the other names of a whole list at once.

**Worse:** every item read carries one more small query (batched per page, as the barcodes and packs are); the item search
joins one more table through `EXISTS`.

**Watch for:** a list with local names in brackets needs them moved to the column before the import. An import skips an item
already held, so its other names are added on the item page, not by importing the list again. Feature search and receipts do not use other names.
