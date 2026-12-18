# ADR-191: The data export says who did it, marks voids, explains stock, and carries cost only for those who may see it

## Status

Accepted (18 Dec 2026; issue #1246, slice 1 of story #1245, a follow-up of issue #334). Amends ADR-074 ("Download my data")
decisions 3 and 6: the sheets it lists and the columns the weekly copy leaves out. Migration `V178`, directly after `V177` (#1251);
renumbered at merge time if the order changes. Expand only: one new column with a constant default.

Decided and reversible: cost and profit in the weekly email are off by default and the Owner turns them on (decision 5). If
owners find the tick confusing, or ask for margins by email by default, the default can flip with one migration and no data
loss; if margins must never travel by email, the tick can be withdrawn and the column left unused.

## Context

A forensic audit of a real shop's workbook (18 December 2026, made with read-only queries; no client data is in the
repository) found the export complete and correct for what it shows: every sale, line, restock line and cash book row was
there, the totals agreed to the shilling and the stock balances equalled the sum of the stock movements. It also found:

- **Who did it was lost.** "Sold by" was empty on 98.7 percent of sales and "Recorded by" on 98.4 percent of cash book rows.
  Imported history points `created_by` or `recorded_by` at an account that is not a user of the business; the old system's
  user is kept in `retail_import_refs.source_user`, which the export never read.
- **A voided restock looked live.** The Restocks sheet never read `retail_purchase_voids`.
- **Midnight was printed as a time.** An imported cash book row carries only its day, stored at midnight; the export wrote
  "00:00" on every such row. A sale's time was when it was recorded, not when it was made (an offline sale).
- **Profit could not be worked out.** The cost of every sale line is stored, and none of it was exported.
- **Stock could not be explained.** Restocks minus sales was a small fraction of the stock balance; the rest came from
  opening balances, adjustments, own use, damage and transfers, none of which was exported.
- **Tables the app keeps were missing**: own use and damage, transfers, returns and credit notes, supplier bills, payments and
  credits, price lists, stocktakes, the staff, the reorder levels.

## Decision

1. **Who did it.** "Sold by" (Sales) and "Recorded by" (Restocks, the Cash book, Own use and damaged, Stock movements) are the
   user's name when the maker is a user of the business, else the import record's `source_user` for that record
   (`retail_import_refs` by target type and id; a record made from several rows takes the first name). Never a guess.
2. **Voids are visible.** Restocks gain Status (Active or Voided), Voided on and Void reason. Sales gain Voided on; Goods
   receipts, Returns, the supplier documents and Transfers carry their status, the date and the reason; the Cash book keeps
   Voided and gains the reason; Own use and damaged says Undone, with the day.
3. **No made-up time.** A moment is written in the business's time zone. An imported row (`historical`) whose moment is exactly
   midnight there has a blank time, because the source gave only a day. A sale's time is `occurred_at`, when it was made,
   else when it was recorded; the importer records an imported sale at the source's `sold_at` and every other imported row at
   the source's moment or the start of its day, never at the run. Two rows have no business moment and a blank time: an
   imported advance repayment, and an imported opening balance (`legacy_balance`), which the importer dates one second before
   the earliest history or at the run. Each Stock balances row reads its reorder level as one value (the branch's, else the
   every-branch one), so it is one row whatever `retail_stock_minimums` holds.
   A file reused under ADR-188 (nothing changed since it was asked for) is reused only when it was made with the same cost
   and profit columns a new request would carry; the join of a build in progress uses the same hash, scope included.
4. **Cost and profit for those who may see buying prices.** Sales gain Cost and Profit, Sale lines Unit cost, Line cost and
   Line profit, Stock balances Average cost and Value at cost (quantity times the branch's average cost, as the stock reports
   value it), and Stock movements, Own use and damaged, Transfers, Returns and Stocktakes their cost. A section names these
   columns (`DataExportSheets` `costs`) and its permission (`DataExportSection.costPermission`, `retail.profit.read` for
   retail); when a person asks for the workbook, the run records in its scope the modules whose permission they hold in every
   branch, as the app's own profit figures require, and the sheets drop the other sections' cost columns, header and cells,
   the same way they drop personal columns. A file made with costs is fetched only while its maker still holds the
   permission everywhere (`stillAllowed`). The buying price already shown on Products, Restocks and Goods receipts stays as
   it was: it is the price list of what the shop buys, not a margin.
5. **The weekly email carries cost and profit only when the Owner asks.** `data_export_settings.weekly_costs` (default false)
   is "Include cost and profit in the weekly copy"; `PUT /api/v1/data-export/settings` takes `weekly_costs` beside
   `weekly_email`, the Owner only, audited with before and after; the card returns it. The workbook's notes say whether cost
   and profit are in it.
6. **The stock can be explained.** A Stock movements sheet lists every movement (opening stock, imported opening balance,
   restock, sale, own use, damage, transfer out and in, return, adjustment, return to supplier) with its branch, item,
   quantity, unit cost, what it came from and that document's number, and who recorded it. For each branch and item the
   quantities add up to the Stock balances quantity.
7. **The tables the app keeps are exported**, each sheet present even when empty: Staff (core: name, roles, branches,
   Owner, status; never an email, phone or sign-in detail, in any copy), Returns, Supplier bills, Supplier payments,
   Supplier credits, Own use and damaged, Transfers, Stocktakes, Stock movements and Price lists; Stock balances gain the
   category and the reorder level that applies (the branch's own, else the one for every branch); the Cash book gains
   Category, Item, Party and Paid from in their own columns; Sales gain Buyer contact, a personal column left out of the
   weekly copy. Branches' "Opened on" is renamed "Added to BMS on": it is when the branch was set up in BMS.

## Consequences

**Better:** the owner can see who sold and who recorded every row, imported history included; a voided restock no longer
counts as stock bought; the time column is either real or blank; gross profit by day, branch, item or seller is a pivot of
Sale lines; the stock balance is the sum of the movements in the same file; the payables, returns, own use and transfers
the shop records are in its own copy. Cost stays with the people the app already shows it to, and off email unless the Owner
chooses.

**Worse:** the workbook is larger (the movements sheet roughly doubles the row count of a busy shop) and takes longer to make;
the run timeout of ADR-074 still bounds it. A person without `retail.profit.read` in every branch gets a copy without cost,
even when they hold it in one branch. The settings route takes a second, optional field, and the card's tick for it lands
with the card's own change (issue #1240); until then the Owner sets it through the route.

**Watch for:** an import whose rows carry no `source_user` still shows a blank "Sold by"; a movement kind or source type
added later shows as its code in plain words until it is named in `RetailDataExport.movement` or `source`; a business
whose stock balance does not equal the sum of its movements has a bug elsewhere, which the export now makes visible rather
than hides.
