# ADR-190: Imported sellers show their source name in every report; margin shown with every profit

## Status

Accepted (18 Dec 2026; issue #1252, the owner's ask on the All sales report). FR-RET-132. No migration, no new route or
field. Builds on ADR-020 decision 9 (imported history is made by the import, and the source system's user is kept with the
source reference), ADR-055 (who sees every seller's sales) and ADR-140 (the All row of a level). Sits beside pending ADR-191 (PR #1250), which
gives the data export's Sold by the same fallback.

## Context

On the pilot shop's staging copy about 10,000 sales sit under the salesperson "Unknown" in All sales. They came from the shop's old AppSheet
through the import: every imported sale has `created_by` set to the import (`RetailHistory.IMPORT_ACTOR`), which is not a user
of the business, and the person who made the sale in the old app is kept only in `retail_import_refs.source_user`. The
salesperson level grouped by `created_by` and took the name from `users`, so all of the old sellers became one Unknown row, and
so did the sales analysis's By seller, the dashboard's top salesperson and the evening report's seller lines. A forensic audit
of the data export (finding 1) found the same gap there: 98.7% of Sold by cells were empty while the names were in the database.

The owner also reads the Profit view of All sales to see where the money is made, and a profit amount alone does not say whether a
shop, a month or a seller sells at a good margin.

## Decision

1. **One rule for the seller of a sale.** The seller is the user who made it when `created_by` is a user of the business; else,
   for an imported sale, the old system's user of its import record (`retail_import_refs.source_user` of target type
   `retail.sale`; a sale made from several source rows takes the first name in order, as the data export does); else
   `created_by`, which a report labels Unknown. Unknown is therefore only an imported sale with no source name (or a live sale
   whose user row is missing, as before).
2. **One SQL fragment, in the backend.** `retail.stock.ImportedSellers` (public in `retail.stock`, which both `retail.sales` and
   `retail.reports` already depend on) gives `join` (the user and the source name), `key`, `name` and `matches` (the filter).
   It is used by the salesperson level of the sales summary (All sales and Credit sales), by `seller_id` of the sales list and
   the summary (`SalesRepository.appendFilters`), and by the sales analysis's seller dimension, which feeds By seller, the
   dashboard's top salesperson, the AI brief's own-seller figures and the evening report's seller lines. Every client reads the
   same names. The data export (pending ADR-191, PR #1250) has its own `importedBy` fragment of the same rule; it can switch to this one
   once both are on `main`.
3. **An old seller's key is made from the name.** The group's `key` is `md5('import-seller:' || name)::uuid`, so the
   `seller_id` the client sends back to drill down stays a uuid, the API does not change, and the filter finds exactly the
   sales imported under that name. A user's id still finds only that user's sales, and the import's own id only the imported
   sales with no source name. The same name in two businesses has the same key; each business reads only its own import
   records (the joins match the sale's tenant, the filter's subqueries `app.tenant_id`, on top of row-level security).
4. **No user account is made for an old seller.** The names stay data of the import. A person who now has an account under the
   same name is a separate row from their old sales; merging them is not done here.
5. **Margin with every profit in All sales.** In the Profit view every row at every level keeps its profit as the amount and
   says, beside the sale count, its margin as profit divided by its own sales as a whole percent ("28% of sales"), from the
   `total_minor` and `profit_minor` the server already sends, through one client helper (`sales-margin-state.ts`). A thin
   neutral meter under the line is filled to it (no red or green, no edge stripe), with its own label ("Margin 28% of sales");
   the percent is real text. The best and the lowest margin among the rows are tagged in words, "best margin" and "lowest"
   (compared on the exact figure; no tag when fewer than two rows have a margin or all are equal; All is never tagged). A Sort
   control (profit, the default, or margin) orders the rows and is kept in the address (`sort`); under profit the periods
   (year, month, day: newest first, earlier pages after them) and Paid by (its fixed order) keep their own order, and only
   margin, asked for, reorders them (review of #1260). A row with no
   sales shows a hyphen and no meter, never a division by zero. The house rule of no long dashes (ui-rules 17) makes the hyphen
   the "no figure" mark, as the insights screens already use.

## Consequences

Better: the pilot shop's imported sales spread over their real sellers in every report, and a drill-down under an old seller lists
exactly their sales; the owner sees at a glance which shop, month or seller sells at the best and the worst margin, and can sort
by it.

Worse: the seller of a sale is no longer a plain column: the grouped queries join `users` and a derived table of the business's
import records, and the `seller_id` filter is a condition with two uncorrelated subqueries. `retail_import_refs` has no index on
its target, so the derived table is one scan of the business's import records per statement (about 30,000 rows for the pilot shop),
hash-joined; cheap next to the sales it groups, but measured only on a small local copy. An index `(tenant_id, target_id)` is the
follow-up (#1262), once #1250 (V178) has merged.

Watch for: `retail_import_refs` is being replaced by `import_refs` (V145, expand and contract), which has no `source_user`; the
contract step must carry the name across before it drops the table, or the names go back to Unknown (#1263). A business whose old
seller has the same name as a current user sees two rows for that person. The sort is applied to the rows on screen: on a level
with more pages ("Show more"), a row not loaded yet is not in the order until it is.
