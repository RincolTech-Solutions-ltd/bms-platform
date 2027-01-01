# ADR-196: Export what is on screen as Excel or PDF through the report runs

## Status

Accepted (issue #1243, 18 Dec 2026). Builds on ADR-038 (the report runs) and ADR-074 (Download my data). No migration.

## Context

The full backup belongs under data settings (Download my data, ADR-074, made findable in #1240). The everyday need is
different: the owner, used to AppSheet, wants to take the list or report in front of them into a sheet from where they
are, as Shopify, Square, Zoho and Loyverse put Export on each list. The owner's last comment on #1243 widened the ask:
every report at every drill level, Excel and PDF from one small button, friendly dated file names, shops as columns, and
the evening WhatsApp report exportable on demand. The rules of the first ask stay: the tenant and the person's
permissions decide what is in the file (no cost or profit for someone who may not see it), numbers as numbers and dates as
dates, and a large file made in the background.

The report-run engine of ADR-038 already does the hard parts: a prepare in the request that freezes the caller's scope, one
read-only snapshot per run into a spool on disk, the Excel writer with real numbers and dates, the PDF under the
business's letterhead with its logo, row and size caps, the 30 day expiry and the check at download.

## Decision

1. **A screen's Export is a report run.** A vertical declares a `ScreenExport` bean (a `ReportDefinition`) for each screen,
   and the screen asks for it through one endpoint family, `POST /api/v1/exports` and `GET /api/v1/exports/{run_id}`.
   The request is checked as a run is (permission, format, parameters, then the export's own prepare, which freezes the
   branches and the cost and profit access), queued as the caller's run, and the runner is woken once the request commits,
   so a small export is ready while the screen waits. The controller wakes it after the service's transaction has returned,
   and the tick runs on the runner's own thread: no after-commit hook, which the import's side-effect guard (V143) forbids,
   and no tenant bound twice, since a tick binds each tenant itself. An export is not in the report centre's catalogue and
   `/report-runs` refuses it. It needs no reports switch (`reports_enabled`), when asked, when run and when fetched: the
   person can already read these figures on the screen. Its module must be on and its permission held, and at download
   `stillAllowed` refuses a file made for more shops, or with profit, than the person may now see.
2. **Two formats from one small button.** `xlsx` and `pdf` only. The PWA's `ExportButton` is one 48 by 48 icon on the
   report's days line (rule 50) that opens a sheet with Excel and PDF, never two primary buttons. The PDF is the report
   template of ADR-038: business name and logo, the parameters box (shop, period, exported on), the total rows, and the
   made line.
3. **Friendly, dated file names.** `<Business> <Report> <Shop or All shops> <Period> (exported <d Mon yyyy>).<ext>`, for
   example `Mango Tree Shop Sales Shop A 2026 (exported 18 Dec 2026).xlsx`. The export's prepare puts `shop`, `period` and
   `exported_on` into the run's parameters (so the page prints them too); the period is a year, a month or a day when it
   is one, a year or month running to today included. Only letters and digits (accents dropped), spaces and
   `( ) & , . ' + - _` are kept, at most 150 characters before the extension. The documents module asks the owning
   module for the name (`DocumentAccess.downloadName`) and signs the download under it.
4. **Shops as columns.** Where an export covers more than one shop, a table has one column per shop and a Total column
   last (`ShopColumns`); a shop's figures are never put together in one cell.
5. **What is on screen.** The PWA sends the drill-down's current level (`level`, absent at the records at the end of the
   chain) and the selection opened above it (shop, days, category, item, salesperson, way of paying) with the list's
   own filters. The export writes the rows of that level, the same rows with the shops as columns, and the records
   under it, each through the queries the screen itself reads.
6. **A large export in the background.** Every export is a run; an export that is not ready after 20 seconds
   (`BMS_REPORTS_EXPORT_NOTIFY_AFTER`) or has 5,000 rows or more (`BMS_REPORTS_EXPORT_NOTIFY_ROWS`) also sends its
   requester a push notice, `core.export_ready`, naming the report only, which opens the screen with `?export=<id>`,
   where the sheet offers the file. The sheet waits 20 seconds, then says the file is on its way.
7. **Kept apart and bounded (review of #1280).** The report centre's own runs routes (`GET /report-runs`,
   `GET /report-runs/{id}` and cancel) neither list nor act on an export run; only `/exports` reads it, for its requester.
   An export counts towards the report runs' rate limit of 10 new runs a minute per person. A sales file of every seller's
   sales is refused at download once the person sees their own sales only (ADR-055). A level is written whole or the run
   ends `report_too_large`, never a short table with a short Total; a table of shops as columns holds at most
   `ShopColumns.HELD_ROWS` rows. The runner is woken only once the export's run is committed. The documents module makes a module's download name quote-safe itself.
8. **Slices.** This decision is built for All sales, the Cash summary, Expenses (and the Expenses report) and My stock
   (grouped). The other drill-down reports and main lists, the lending registers, and the evening WhatsApp report's signed
   owner-only link and its "excel" or "pdf" reply are the next slices of #1243 on the same component.

## Consequences

**Better:** one component and one endpoint family serve every screen; a screen adds Export with one bean and one prop.
The engine's caps, snapshot, expiry, audit and download checks apply to every export with no new table or migration.
The file is named so a person finds it again in Downloads.

**Worse:** a small export still waits for a runner place (one at a time per business, one or two across the platform);
the runner is woken at once, but a busy platform makes the screen wait longer, and the sheet then says the file is on
its way. A table with the shops as columns is held in memory until it is whole, bounded by the row cap. The PDF's
parameters box shows the raw parameters the export declares (level, from, to) as well as the shop and period words.

**Watch for:** the WhatsApp link must carry no figures and must expire and be the owner's only; it is not built here.

**Verified:** the backend compiles and the full CI suite runs on the PR: `ScreenExportsTest`, `ShopColumnsTest`,
`ExportWakeTest`, the limit tests of the sales and stock exports, `ExportsIT` and `ScreenExportsPrivacyIT` (requester-only
reads, profit and shops checked again at download, exports kept out of `/report-runs`), the OpenAPI snapshot and the
frontend's types and `export-button.dom.test.tsx` (including the `?export=<id>` link read once and then taken out of the
address).

## Addendum: slice 2 (issue #1243, 19 Dec 2026)

**Status:** Accepted. **Context:** the owner widened #1243 to every report, at every level, in both formats. Slice 1 built the
component; slice 2 puts it on the remaining reports. **Decision:**

1. **Same component, one bean per screen.** New exports, each a `ScreenExport`: `retail.export.banking`,
   `retail.export.savings`, `retail.export.withdrawals` and `retail.export.advances` (`retail.cashbook`, on the shared
   `CashRecordsExport`: levels shop, person, year, month and day, a person opened above as `person_id`, Advances' Still
   owing as `open_only`, whose run carries no days; the person level is who recorded the record, as the screens' Group by
   has it); `retail.export.profit` (the profit drill of Business evaluation), `retail.export.sales_analysis`,
   `retail.export.margins`, `retail.export.item_by_shop` and `retail.export.credit_control` (`retail.reports`). No new
   module dependency, no migration, no new permission.
2. **The job reads no principal.** Where a screen's service read the principal, its body moved into a principal-free
   method the screen's route still calls (`ProfitDrillService.drillOf`, `ItemByShopService.reportOf`,
   `CreditService.reportOf`); the sales analysis and margins exports read `SalesAnalysisRepository` and `MarginRepository`
   directly. `prepare` freezes the branch filter, the shops' names (`ReportShops`) and the flags that decide cost and profit
   (`profit`, `stock`, or the shops whose sensitive figures the caller may see, `sensitive_in`), and `stillAllowed` checks
   each again at download. Credit control reads what is owed as of the run's business day (`asOf`), not the clock.
3. **Every row, not the screen's top rows.** An export of a ranked report (sales analysis, margins, credit control) holds
   every row of the period up to 5,000 per table (`SalesTables.ROWS`, `CreditControlExport.ROWS`); Item by shop takes its own
   limit, 500 items, and says so when items were left out. The sales analysis leaves out its slow movers and items not sold, and Margins its
   price-change impact: those sections are not in the file in this slice; slice 3 adds them as sheets of their own.
4. **Shops as columns.** With more than one shop each export adds the rows of its level again with a column per shop and a
   Total last: the record lists' amounts, the drill's gross and net profit, the categories' and items' sales (sales analysis)
   or gross profit (margins), and what each buyer owes (credit control), each shop read on its own. Item by shop is already
   shops as columns, one sheet per figure (no Total with one shop). A closed shop in scope with figures keeps its column,
   so the shop columns add up to the file's own Total; one without figures has none (review of #1302).
5. **Sensitive figures.** The expected banking and a saved amount follow the screen (ADR-055, ADR-115): a column only when
   some shop's figure may be seen, blank in the other shops' rows. A saved amount is the amount itself: the level tables sum
   only the shops whose amounts may be seen, a group of hidden shops' records is blank (never 0), a hidden shop has no
   column, and with no amount to be seen the file has no Saved column at all.
   The sales analysis and item by shop keep their screens' rule: cost and profit only with `retail.profit.read` in every shop
   covered, stock only with `retail.stock.read` there. A file made with them is refused once they are taken away.
6. **One notice, one button.** A page with two exports (Business evaluation: the profit drill and Item by shop) opens the
   sheet from a ready notice only on the button whose key the notice's run carries.

**Consequences.** Better: every money report but those listed below exports what is on screen. Worse: shops as columns
reads each shop again, one query set per shop, so a business with many shops waits longer; the runner's caps still bound it.
Memory: each shop's rows are held until the table of shops as columns is written (the profit drill's periods, up to
`SalesTables.ROWS` categories or items, or `CreditControlExport.ROWS` buyers, per shop), on top of `ShopColumns.HELD_ROWS`;
for a business of a few shops that is a few thousand small rows, but a business of many shops and a long catalogue is the
case to watch on the runner's heap.
**Not built here (slice 3 of #1243):** stock health, daily profit, credit sales, purchases and goods received, the lending
reports (portfolio, performance, arrears, repayments), the main lists (items, customers who owe, supplier payables, the
loans register, members), the advances' repayments list, and the evening WhatsApp report's signed owner-only link and its
"excel"/"pdf" reply. **Verified:** `ScreenExportsSlice2IT` (permissions, filters, shops as columns, refusal at download for
each new export), `export-button.dom.test.tsx`, `cash-totals.dom.test.tsx`.

## Addendum: slice 3a (issue #1243, 20 Dec 2026)

**Status:** Accepted. **Context:** slice 2 left stock health, credit sales, purchases, the lending registers, the main lists
and the evening report's link. Slice 3a takes the retail lists the owner reads most and the two lending registers; the rest
is slice 3b, issue #1307. **Decision:**

1. **Same component, one bean per screen.** New exports: `retail.export.stock_health` and `retail.export.customer_ageing`
   (`retail.reports`), `retail.export.supplier_payables` (`retail.purchasing`), `lending.export.loans` (`lending.loans`) and
   `lending.export.members` (`lending.members`). No migration, no new permission.
2. **Three new module dependencies on `core.reporting`:** `retail.purchasing`, `lending.loans` and `lending.members` each
   register their screen's export, as `retail.sales`, `retail.stock` and `retail.cashbook` did in slice 1. The export lives
   beside the list's own repository, so the file pages through exactly the query the screen pages through (the same
   filters, search and order), never a copy of it. `core.reporting` still depends on no vertical (ADR-001).
3. **The job reads no principal.** `StockHealthService.reportOf` (with a `Sight`: the branches, the shops whose cost may be
   seen, cost everywhere, profit over the whole business, and every branch the caller may read stock in for "sells better
   at"), `CreditService.customerAgeingOf` and `PayablesService.reportOf` are the principal-free bodies the screens' routes
   now call. The loans and members exports call the lists' repositories with the branches frozen at the request; the loans
   export also freezes the branches where a search may match a member's phone or ID (ADR-039). Figures are as of the run's
   business day (`asOf`), not the clock.
4. **Every row, and a cut is said.** Stock health, customer ageing and (slice 2) credit control hold every row up to
   `bms.exports.list-rows` (5,000) per list, not the screen's top rows. A list cut there says so in the file ("the first N
   of M rows"), and its Total is the report's own total over every row, never the sum of the rows kept. Customer ageing
   runs its search (folded as the screen folds it) before the cut. The registers page through every row the list would
   load, `bms.exports.register-page` (500) at a time, so a "Load more" list exports whole. The members file has the phone
   and national ID masked as the list shows them; the full numbers stay in Download my data.
7. **A search is never stored in full.** The loans and members exports run the search once, at the request, under the
   caller's own access (on Loans a phone or ID matches only where the caller may read members, ADR-039), and freeze the
   ids it found, in order, in the run's scope (at most `bms.exports.search-matches`, 20,000 by default; a wider search is refused). The search text is stored
   masked (`Masking.search`: every word holding a digit keeps at most its last four characters, and one of four or fewer
   is starred whole, as amended in slice 3e), so the audit entry, the
   run's parameters, the Parameters sheet and the PDF heading never hold a phone number or national ID in full. The
   frozen ids are part of the dedupe hash, so two searches that mask alike are two files. Customer ageing is refused at
   download once customer accounts are switched off, as the screen is.
5. **Shops as columns.** With more than one shop: the stock of the items running low per shop (quantities), what each
   customer owes per shop, what each supplier is owed per shop, the loans' outstanding by status per shop, and the members
   by status per shop, each with a Total last; a closed shop keeps a column only with figures. A supplier invoice for goods
   of more than one shop counts in the payables table but in no shop's column (the screen's rule in a limited scope); the
   file says so when that happens.
6. **Sensitive figures.** Stock health shows cost, the value of stock and the money tied up only for the shops where the
   caller holds `retail.profit.read` (blank elsewhere, with a note), and the slow stock's total only for a caller who
   holds it over the whole business; each is checked again at download. Customer ageing says "over the limit" only in a
   file of every shop, as the screen. Customer ageing, payables and the registers carry no cost or profit.

**Consequences.** Better: the owner can take stock health, who owes, what we owe and the lending registers into Excel or a
printed page. Worse: three more modules depend on `core.reporting`; the per-shop tables read each shop again (one query set
per shop). The Stock health file leaves out the damage and use share section (profit read only, its own route); slice 3b
adds it. **Not built here (slice 3b, issue #1307):** daily profit and valuation, credit sales, purchases and goods received,
the lending performance and repayments lists, the advances' repayments, the other main lists, and the evening WhatsApp
report's signed owner-only link. **Verified:** `ScreenExportsSlice3IT` (permissions, filters, shops as columns, masking, cost
only where allowed and blank elsewhere, refusal at download, cut notes and totals, a search by phone or ID kept nowhere in
full, paging across pages), `KernelTest` (`Masking.search`), `application.dom.test.tsx` (the loans list's Export carries the status on screen).

## Addendum: slice 3c (issue #1311, 20 Dec 2026)

**Status:** Accepted. **Context:** after slices 3a and 3b, issue #1311 holds the rest of #1243: daily profit and the stock
valuation, credit sales, purchases and goods received, Stock health's damage share, the sales analysis and Margins
leftovers, the lending performance and repayments, the advances' repayments, the main lists and My stock's Not selling
lately. That is too much for one reviewable change, so slice 3c takes the three screens the owner reads for money and stock
every day: Daily profit, Stock value and Not selling lately. The rest is filed as slices 3d (#1316) and 3e (#1317). **Decision:**

1. **Three exports, no new module dependency.** `retail.export.daily_profit` and `retail.export.valuation`
   (`retail.reports`), `retail.export.not_selling` (`retail.stock`). Both modules already depend on `core.reporting`. No
   migration, no new permission, no new route.
2. **The job reads no principal.** `ReportsService.dailyProfitOf` (the branch filter, the days and the business day) and
   `ReportsService.valuationOf` (with a `ValuationSight`: the shops whose cost may be seen, the selling price, and profit
   read anywhere for the totals and the inventory account) are the principal-free bodies the routes now call.
   `SellingStockService.quietOf` takes the shop, the hidden switch, the first day of the window, a row limit and the other
   shops by name for Still sells at. Everything the caller could see is frozen at the request.
3. **The report's own totals.** The daily profit's Total is the report's total, the stock value's Totals are the
   valuation's (blank unless cost shows in every shop, as on screen), never a sum of the rows written. The stock value's
   items are cut at `bms.exports.list-rows` with the note "the first N of M rows"; Not selling lately stops one row past it
   and says there are more, as the screen's list does.
4. **Shops as columns.** With more than one shop: the daily profit by shop and each day's profit with a column per shop
   and a Total last; the stock value by shop and, only when cost shows in every shop of the file, each category's stock at
   selling price with a column per shop and a Total last. The stock value holds a closed shop only with `include_closed: yes`
   (ADR-041 amendment, issue #1582), and says which shops it covers. Not selling lately is one shop's list. A day is a real date
   with its weekday beside it; `ShopColumns` now writes the word Total in the first text column, so a date can lead a row.
5. **Checked again at download.** Daily profit: profit read over every shop of the file. Stock value: stock read over
   the shops, profit read in each shop whose cost the file shows, the selling price still seen, and profit read anywhere
   when the file has totals; the sight is part of the dedupe hash. Not selling lately: stock read at the shop and over
   every shop the caller could see when it was made, since Still sells at names them.

**Consequences.** Better: the owner can take the daily profit, the stock value and the quiet items into Excel or a page.
Worse: the stock value's item table can be long (a row per item and shop), so it is cut at the list limit with a note. **Not
built here (slices 3d, #1316, and 3e, #1317):** credit sales, purchases and goods received, Stock health's damage share, the sales
analysis's slow movers and items not sold, Margins' price-change impact, the lending performance and repayments lists, the
advances' repayments and the other main lists. **Verified:** `ScreenExportsSlice3cIT` (permissions, one shop, shops as
columns with the report's totals, a day as a date, cost blank per shop, refusal at download once profit read or the selling
price is taken or the shops narrowed, the item cut and its total, hidden items, Still sells at), `not-selling.dom.test.tsx`.

## Addendum: slice 3d (issue #1316, 20 Dec 2026)

**Status:** Accepted. **Context:** issue #1316 holds credit sales, purchases and goods received, Stock health's damage and
use share, the sales analysis's slow movers and items not sold, Margins' price-change impact, and four carry-overs from the
review of slice 3c (#1318). Credit sales needs its buyer search masked and frozen at the request, and purchases covers three
lists, so both move to slice 3f (#1319) to keep this change reviewable. **Decision:**

1. **One new export, two screens complete.** `retail.export.damage_share` (`retail.reports`, Stock health's section, for
   `retail.profit.read` as on screen). The sales analysis's file adds its slow movers (the screen's `slow_days`, 7 to 180,
   counted back from the export's business day) and items not sold, and Margins' file adds the price changes in the period
   with the sales and margin before and from the last change. No migration, no new permission, no new route.
2. **The job reads no principal.** `StockHealthService.damageShareOf` takes the branch filter frozen at the request and the
   window from `damageWindow` (this month by default, as on screen); a shop outside the caller's profit read is not found
   (404), as on the route. The stocked lists use the shops where the caller reads both the sales and the stock, frozen in
   the scope; without stock read anywhere they are left out, and their value at selling price shows only with profit.
3. **Cut lists say so.** The damage items, the two stocked lists and the price changes stop at `bms.exports.list-rows`
   with the note "the first N of M rows", M being the query's own count. With more than one shop, the damage file adds
   what was damaged of each item with a column per shop and a Total last.
4. **Checked again at download.** Damage share: profit read over its shops. Sales analysis: stock read over the stocked
   lists' shops when the file has them, and that scope is part of the dedupe hash. Margins: as before.
5. **Review carry-overs from #1318.** Stock value freezes the shops whose cost may be seen from every shop the caller may
   see profit in (or "every shop" for an all-shops grant), so an unseen branch with stock cannot blank the totals, and that
   set is checked at download and part of the dedupe hash. Not selling lately puts the caller's shops in its reuse key.
   `ShopColumns` refuses a lead with no text column. The mixed-cost test also checks the blank shop's item and category rows.

**Consequences.** Better: Stock health and the sales analysis and Margins files now carry everything on their screens.
Worse: a business with many items and shops gets long damage and stocked lists, cut at the list limit with a note. **Not built
here (slices 3e, #1317, and 3f, #1319):** credit sales, purchases and goods received, the lending performance and repayments
lists, the advances' repayments and the other main lists. **Verified:** `ScreenExportsSlice3dIT` (permissions, one shop,
shops as columns, a shop outside profit read not found, the cut notes, stocked lists only with stock read and their value only
with profit, `slow_days` refused outside 7 to 180, the price change's sales before and from it, refusal at download once profit
or stock read is taken or the shops narrowed), `ScreenExportsSlice3cIT` (the blank shop's item and category rows),
`ShopColumnsTest`, `damage-share.dom.test.tsx`.

## Addendum: slice 3f (issue #1319, 20 Dec 2026)

**Status:** Accepted. **Context:** issue #1319 holds Credit sales, purchases and goods received, and five carry-overs from
the review of slice 3d (#1320). The buyer search of Credit sales can be a phone number, and All sales' file kept its search
text as typed. Purchases covers three lists (restocks, goods received, purchase orders), so it moves to slice 3g (#1321) to
keep this change reviewable. **Decision:**

1. **Credit sales is All sales' file for credit sales.** `retail.export.credit_sales` (`retail.sales`, `CreditSalesExport`,
   a subclass of `SalesExport`): payment by credit only, the screen's Show filter (`owing`: still owing, overdue or paid,
   overdue counted against the business day frozen at the request), each sale's due date, the level on screen and the shops
   as columns. A list of debts still owing or overdue is every seller's of the shop to collect (ADR-055), so it is not cut
   to the caller's own sales, at the request or at download. No migration, no new permission, no new route.
2. **A buyer search is run once, at the request, and kept masked.** For All sales and Credit sales alike, the search runs
   over the list's filters under the caller's own access, the sales it finds are frozen in the scope (at most 20,000, else
   422 `search_too_wide`), and only `Masking.search` of the text is kept in the parameters. The job reads the frozen sales
   (`SalesRepository.appendFilters` and `SalesSummaryRepository.Spec` take a list of sale ids) and never the text. The
   found sales, the shops, the profit sight and the seller are part of the dedupe hash.
3. **Review carry-overs from #1320.** Stock value freezes cost only for the shops the file covers that the caller may read
   profit in ("every shop" only for a file of every shop), so narrowing profit read elsewhere no longer refuses it. The
   stocked lists' value at selling price is blank when too large for an amount, with a note, as Stock value does.
   `ShopColumns.writeWithoutTotalRow` writes rows of different items without a Total row, and the damage file uses it with
   a note. Tests: the sales analysis's stocked lists refused once stock read is narrowed from two shops to one, and a shop
   the caller cannot see does not blank Stock value's totals.

**Consequences.** Better: the owner can take the customers who owe into Excel or a page, and no export keeps a phone number
typed in a search. Worse: a very wide search is refused rather than exported; the message asks to narrow it. **Not built
here (slices 3e, #1317, and 3g, #1321):** purchases, goods received and purchase orders, the lending performance and
repayments lists, the advances' repayments and the other main lists. **Verified:** `ScreenExportsSlice3fIT` (credit only,
the Show filter, the due date and the report's own total owed, shops as columns, 403 and 422, a phone search masked in the
run and the file and its level grouped over the sales found, All sales' search masked, debts every seller's to collect, a
file of every seller's refused to a seller, refusal once the shops are narrowed), `ScreenExportsSlice3cIT` (an unseen shop,
profit narrowed outside the file), `ScreenExportsSlice3dIT` (no Total row, stock read narrowed), `ShopColumnsTest`,
`SalesAnalysisExportValueTest`, `sales-wiring.dom.test.tsx`.

## Addendum: slice 3g (issue #1321, 20 Dec 2026)

**Status:** Accepted. **Context:** issue #1321 holds the three purchasing lists (Restocks, Goods received, Purchase orders)
and three carry-overs from the review of slice 3f (#1322): the search limit was a constant no test could reach, the test of a
shop missing from Stock value's frozen list passed before the fix, and the masking test read only the file. **Decision:**

1. **The three purchasing lists export what is on screen.** `retail.export.restocks` (titled Past purchases, the screen's
   glossary word; days, shop and status on screen; a
   sheet of restocks, a sheet of their lines with one row per shop, and the quantity bought by item with a column per shop and
   no Total row, since items are counted in different units), `retail.export.goods_received` and
   `retail.export.purchase_orders` (status and search on screen; each supplier's amount with a column per shop). All three are
   `retail.purchasing` ScreenExports under `retail.purchase.create`; goods received and orders need the purchasing
   capability. Voided restocks and deliveries and cancelled orders are listed and left out of every total. No migration, no
   new permission, no new route; `PurchasingRepository.supplierNames` reads the suppliers' names for the restocks.
2. **Own records only without profit read (ADR-055).** A caller without `retail.profit.read` gets only the records they
   made, as the screens show them; the user is frozen in the scope and the dedupe hash, and a file of everyone's records is
   refused at download (hidden, 404) to someone who no longer reads profit.
3. **A search is run once, at the request, and kept masked,** as slice 3f does for buyers: the receipts or orders found are
   frozen in the scope (at most `bms.exports.search-matches`, 20,000 by default, else 422 `search_too_wide`), and only
   `Masking.search` of the text is kept, so a delivery note number is stored with all but its last four characters hidden.
4. **Review carry-overs from #1322.** The search limit is the setting `bms.exports.search-matches`, read by All sales,
   Credit sales and the purchasing lists; tests set it to 2 and reach the 422. Stock value's test of a missing shop is a
   shop opened between the request and the run, holding stock, for a caller with stock read and profit in every shop: it
   fails without the fix. The masking test reads the stored run and the audit rows of the export directly, and a seller
   exporting paid credit sales gets only their own.

**Consequences.** Better: restocks, deliveries and orders go to Excel or a page with the shops as columns. Worse: a wide
purchasing search is refused rather than exported. The lending lists keep their own search limits for now. **Not built
here (slice 3e, #1317):** the lending performance and repayments lists, the advances' repayments and the other main lists.
**Verified:** `ScreenExportsSlice3gIT` (the days and status, voided and cancelled out of the totals, the restock lines per
shop, shops as columns, 403 and 422, own records only, a file of everyone's refused, a delivery note search masked in the run,
an order search frozen at the request, refusal once the shops are narrowed), `ScreenExportsSlice3fIT` (the 422 at the
setting, the run and audit rows masked, a seller's own paid sales), `ScreenExportsSlice3cIT` (a shop opened after the
request), `purchasing-export.dom.test.tsx`.

## Addendum: slice 3e-1 (issue #1317, 20 Dec 2026)

**Status:** Accepted. **Context:** issue #1317 holds the lending reports, the advances' repayments, the main lists and a
reply to the evening WhatsApp message, and five carry-overs from the review of slice 3g (#1323). That is too much for one
reviewable change, so slice 3e-1 takes the carry-overs, How my lending is doing and the advances' repayments; the main lists
and the WhatsApp reply follow in their own pull requests under #1317. Lending has no repayments list on screen (repayments
are recorded on a loan, not listed), so there is nothing of it to export. **Decision:**

1. **How my lending is doing.** `lending.export.performance` (`lending.insights`, `PerformanceExport`, under
   `lending.reports.portfolio`): the loan book today (a row per shop and the together card as its Total row, since a member
   with loans in two shops is one borrower), the money figures again with a column per shop and no Total row, then at the
   level on screen (year, month, week or day) each period's income with its total and, with more than one shop, the income
   shown on screen (net or gross) with a column per shop, and the statement of the days with the expenses by kind and the
   arrears today. A level by day or week needs its days, and more than 400 periods are refused at the request, as the
   screen's route refuses them. `PerformanceService.cardsOf`, `periodsOf` and `statementOf` read with the branches frozen
   at the request; the job has no caller.
2. **The advances' repayments.** `retail.export.repayments` (`retail.cashbook`, `RepaymentsExport`, a `CashRecordsExport`
   under the cash book and the till, ADR-055): every live repayment of the shop, days and person on screen, the person being
   who repaid, as the Repaid list groups them.
3. **Review carry-overs from #1323.** The loans and members exports read their search limit from
   `bms.exports.search-matches`. `Masking.search` keeps at most the last four characters of every word holding a digit and
   stars a word of four or fewer whole, so "LN12" is never stored as typed and decision 7's wording is true. Goods received
   and Purchase orders check the purchasing capability again at download. Tests: the 3g masking test reads the audit rows;
   a file is refused at download once `retail.purchase.create` is taken and once purchasing is turned off.

**Consequences.** Better: the lending owner can take the loan book and the income into Excel or a page. Worse: a search for
a short reference shows only stars in the file's Parameters sheet. **Not built here (slices 3e-2 and 3e-3, #1317):** the
main lists (items, customers, suppliers, supplier invoices and payments, savings accounts, investments) and the evening
message reply. **Verified:** `ScreenExportsSlice3eIT` (the book, the level and the statement against the screen's routes,
shops as columns, one shop, 422 and 403, refusal once narrowed, the repayments by person with a voided one left out, the
lending searches refused at the setting), `ScreenExportsSlice3gIT` (audit rows, the permission and the capability at
download), `KernelTest` (`Masking.search`), `performance.dom.test.tsx`.

## Addendum: slice 3e-2 (issue #1317, 21 Dec 2026)

**Status:** Accepted. **Context:** slice 3e-2 of #1317 holds the main lists and five carry-overs from the review of slice
3e-1 (#1326). Seven lists are one change too big to review well, so this slice takes the payables and people lists (Supplier
invoices, Supplier payments, Suppliers, the customers list) with the carry-overs; items, savings accounts and investments
follow in their own pull request under #1317, and the evening message reply after that. **Decision:**

1. **Supplier invoices and Supplier payments.** `retail.export.supplier_bills` (the Still owing switch and the search on
   screen; each invoice with what was paid, credited and is still owed) and `retail.export.supplier_payments` (status and
   search on screen) are `retail.purchasing` ScreenExports on one base, `PayableListExport`, under `retail.payable.manage`
   (ADR-084). They are the administrator's lists of every record of the shops, so there is no own-records rule;
   `PurchaseExports.freeze` gains an overload under a given permission without it. Voided invoices and reversed payments are
   listed and left out of every total; with more than one shop each supplier's amount has a column per shop. Supplier
   invoices need the purchasing capability at the request and again at download.
2. **Suppliers.** `retail.export.suppliers` (under `retail.purchase.create`, as the list): every supplier the search finds,
   by name, with the details the screen shows and the last delivery at the caller's shops (their own only without profit
   read, ADR-055). Suppliers are the business's, so there are no shop columns. The bank account is in the file only for
   someone who may edit suppliers (ADR-125); that is frozen as `with_bank` in the scope and the dedupe hash, and checked
   again at download.
3. **The customers list.** `retail.export.customers` (`retail.sales`, under `retail.sale.read`): every customer the search
   finds, by name, with what each owes on credit sales at the shops of the file and, while customer accounts are on (frozen
   at the request), the credit limit and the days to pay (issue #196). What a customer owes is one figure over the shops,
   as on screen, so there are no shop columns; Customer ageing has them.
4. **Searches as before.** Each search runs once at the request, the records found are frozen (at most
   `bms.exports.search-matches`, else 422 `search_too_wide`) and only `Masking.search` of the text is kept.
5. **Review carry-overs from #1326.** Customer ageing's search is run once at the request, frozen and kept masked, like the
   others; its test reads the stored run and the audit rows. How my lending is doing writes the one shop's name, not "All
   shops together", on a one-shop file, and leaves a closed shop out of the shop columns when it has no income. Tests cover
   the lending performance file for one shop in scope, and the repayments filtered by person and by days.

**Consequences.** Better: the payables and people lists go to Excel or a page, with the same search as the screen. Worse:
the customers file has no column per shop; the bank account column comes and goes with the caller's rights, so two files of
the same list may differ in shape. **Not built here (#1317):** items, savings accounts, investments and the evening message
reply. **Verified:** `ScreenExportsSlice3e2IT` (paid, owing and voided invoices, the switch, a search by invoice number
masked in the run and the audit rows, 422, 403, refusal once narrowed and once purchasing is off; payments by status, search
and one shop, refusal once the payables permission is taken; suppliers with and without the bank account, a phone search
masked; customers owed, terms only while accounts are on, a phone search masked), `ScreenExportsSlice3IT` (Customer
ageing's search), `ScreenExportsSlice3eIT` (one shop, a closed shop, repayments by person and days),
`lists-export.dom.test.tsx`.

## Addendum: slice 3e-3 (issue #1317, 21 Dec 2026)

**Status:** Accepted. **Context:** the last main lists of #1317 (Items, Savings accounts, Investments) and five carry-overs
from the review of slice 3e-2 (#1328). **Decision:**

1. **Items.** `retail.export.items` (`retail.catalogue`, under `retail.stock.read`, as the list): every item under the
   search, category, unit and in use switch on screen, by code, with its category and unit. Items are the business's, so
   there are no shop columns; My stock's Export has the stock by shop. The selling price is in the file only for someone who
   may see prices (ADR-055) and the buying price only with profit read; both are frozen at the request, in the dedupe hash,
   and checked again at download.
2. **Savings accounts and Investments.** `lending.export.savings` (`lending.savings.read`) and `lending.export.investments`
   (`lending.investments.read`) follow the Loans register's Export: every record under the shop, status and search on
   screen by account number, the shops and the member branches a search may match a phone or ID in frozen at the request
   (ADR-039) and checked at download, and with more than one shop the balance (or the principal held) by status with a
   column per shop, a closed shop only with figures. `retail.catalogue`, `lending.savings` and `lending.investments` now
   depend on `core.reporting`.
3. **Searches as before.** Run once at the request, the records found frozen (at most `bms.exports.search-matches`, else
   422 `search_too_wide`), only `Masking.search` of the text kept.
4. **Review carry-overs from #1328.** The Customers export refuses at download (hidden, 404) a file made with credit limits
   and terms once customer accounts are off, as Customer ageing refuses its files. Customer ageing's 422 for a wide search
   is tested. Supplier invoices' total row carries what is still owed, so the Still owing file totals what is owed. The
   payables lists list, total and spread over the shop columns only the records of the file's frozen shops, one check for
   all three. How my lending is doing names the together card for the one open shop when the others in scope are closed
   with no loans (never "Your shops"), and a closed shop keeps its column whenever its days hold any figure, not only when
   its net is not zero.

**Consequences.** Better: every main list of the screens now goes to Excel or a page. Worse: the items file has no stock;
two files of Items for people with different rights differ in shape. Runs queued before this deploy keep the behaviour they
were made with. **Not built here (#1317):** the reply "excel" or "pdf" to the evening WhatsApp message. **Verified:**
`ScreenExportsSlice3e3IT` (items with and without prices, refusal at download, a code search masked, 422, 403; savings and
investments totals, shop columns, status, one shop, a phone search masked, 422, 403, refusal once narrowed),
`ScreenExportsSlice3e2IT` (the owed total, Customer ageing's 422, the Customers refusal once accounts are off),
`ScreenExportsSlice3eIT` and `PerformanceExportTest` (the card's name, a closed shop's column), `lists-export.dom.test.tsx`,
`lending-lists-export.dom.test.tsx`.

## Addendum: review follow-ups of #1309 and #1322 (issue #1310, 21 Dec 2026)

**Status:** Accepted. **Context:** the Export button always sends an `Idempotency-Key`, and `idempotency_keys` kept the
plain SHA-256 of the method, path and body. A body can hold a search with a phone number or a national ID; even masked
to its last four characters, the rest could be found by trying every number against the stored hash. The same review
found that a frozen search of a lending register paged through the whole register to find the rows it froze, and that the
registers' Total said "1 members". **Decision:**

1. **The request hash is keyed, on every idempotent route.** `JdbcIdempotency` keeps HMAC-SHA-256 under a key derived
   from the data key for this purpose (`DataKeys.blindIndex`, purpose `idempotency-request.v1`), still 64 hex digits, so
   no migration is needed. Without the data key the hash says nothing. A retry matches a hash under the current data key
   or a retired one still configured. A row stored before this change keeps its plain SHA-256 until it expires (7 days)
   and still matches its retry, so a deploy turns no retry into `idempotency_key_reused`.
2. **A frozen search reads its rows by id.** Members, Loans, Savings accounts and Investments pass the frozen ids to the
   register's own page query (`id = ANY(:onlyIds)`), so the run reads only those rows, in pages, never the whole register.
3. **Counts are singular for one** (`ScreenExports.counted`): "1 member", "1 loan", "1 account", "1 investment".
4. **All sales export audit rows written before #1322 stay as they are.** They hold the search as typed, so a phone
   number may be in a few of them. The audit log is append-only by design (a trigger refuses any change), and it is read
   only by those with the audit permission in their own business. Masking them would need a one-off migration that
   rewrites audit history, which only the owner of the product can approve. Until then they stay, and every row written
   since #1322 (20 Dec 2026) holds the masked search only.

**Consequences.** Better: neither the idempotency store nor a backup of it can be turned back into a searched number, and
a large register is no longer read in full for a small search. Worse: the request hash now depends on the data key. A data
key rotated while a retry is pending matches only while the retired key is still configured (`BMS_DATA_KEY_PREVIOUS`).
**Verified:** `IdempotencyRequestHashTest` (the stored hash of a request with a phone number is not its plain SHA-256;
a pre-change row and a retired key still match), the Retail and Lending idempotency protocol ITs (replay and reuse under
the real data key), `ScreenExportsTest` (the singular), `ScreenExportsSlice3IT` (Credit control's cut Total is every buyer's,
not the rows kept) and the register search ITs.

## Addendum: the customers who owe, as the chip on screen shows them (issue #1509, 25 Dec 2026)

**Status:** Accepted. **Context:** Credit sales now opens on the customers who owe, with chips for All, Late, Due soon and Later
(ADR-228). `owing` knows only owing and overdue, sale by sale, so a file asked for with Due soon chosen held every sale owing.
**Decision:** `retail.export.credit_sales` takes `due` (`all`, `late`, `soon` or `later`). The file holds the sales owing of the customers
that chip shows: a customer stands in one part, by their oldest debt, as on the screen (`SalesRepository.appendFilters`, shared with
`GET /retail/sales/credit-buyers`). A search with `due` chooses the customers, and
the file holds all they owe (ADR-228); the sales it finds are frozen at the request as before. It has one more column, the delivery fee owed, because the amount on screen counts it. As on that
screen, a person who sees only their own sales gets only their own debts (ADR-055). `due` with `owing` or with a level is refused with 422.
No migration, no new permission, no new route. **Verified:** `ScreenExportsSlice3fIT` compares the file with the screen for each chip.

## Addendum: For staff, a file that holds no buying price or profit (issue #1881, 2 Jan 2027)

**Status:** Accepted. **Context:** An owner sends reports to the staff on WhatsApp. All sales has a Profit column for whoever may read
profit and Past purchases always has the buying price, so an owner could make no file that is safe to send. **Decision:** (1)
`retail.export.sales` and `retail.export.restocks` take `for_staff` (`true`). On, the file is made as for a person who may see no buying
price, cost or profit, whatever the person asking may see: `profit` is frozen false in the scope, and Past purchases writes none of its
own sheets (supplier, amount paid, buying price, totals). `for_staff` is in the parameters, the scope and the dedupe scope, so a file for
staff and the owner's file of the same days are two files. The file name says `<Report> for staff` (`ScreenExports.reportWords`), so the
owner does not mix the two files up; the page never says it, nor that anything was left out, because the owner sends it to the staff
(issue #1886: the title is `Sales`, `Past purchases`, or `Stock that came in` for one purchase). It adds no check at download: a file without profit is
refused to nobody it was not refused to before. The right to ask is the owner's file's: the salesperson level still needs profit read in
every shop shown, and is then made without the profit. Credit sales does not take it. (2) A sales file for staff is one table, **Items
sold**, whatever level is on screen: each item sold with its quantity in each shop (a column per shop and a Total quantity when there are
several) and the amount sold, the amounts added at the bottom (quantities are in each item's own unit, so only a row adds them). No list
of sales, no buyer, nothing paid or owed, no table by day or by price list; an item whose every sale in those days was voided is not in
it (issue #1886). (3) A purchases file for staff has each item that came in with its quantity in each shop, unit, selling
price and, where a purchase changed the selling price, the old and the new one, changed prices first; the Price change column only when
at least one price changed, and one short note (issue #1886). **The old price is read from
`retail_price_history`**, where the purchase writes it (`source = purchase`, its id, no reason; a void, a landed cost or a supplier credit
carries a reason): the purchase line keeps only the new price. An item the purchase left alone shows the last price set before the
purchase, or the price it was made with when it was made with the purchase. Nothing is guessed: no price in the history prints blank, and
the cell is left empty. (4) `purchase_id`, with `for_staff` only (422 otherwise), makes the file of one purchase the caller may open (404
otherwise), the shop on screen only when one is chosen: **Send to staff** on the opened purchase, and on the page after Buy stock is
saved (every shop of it), asks for it as a PDF and hands it to the phone's share options, else downloads it. (5) The page reads that PDF from the app's own address, `GET /exports/{run_id}/file`,
not from the signed storage address: the Content-Security-Policy lets the page read only its own host and the bucket has no CORS rule,
and neither is loosened. The route runs the documents module's own checks and audit entry of a signed address
(`Documents.serveReportFile`, the one reader of the bytes, no second storage client), and serves at most 10 MB; a larger file answers
413 and is still taken from the Export sheet. A share the phone refuses because the PDF took a few seconds (iPhone asks for a tap)
turns the button into **Share the PDF**, which shares the held file inside its own tap. **Better:** an owner can send the staff a report
without the margins, and the share options really open. **Worse:** the file passes through the app server once (a small file, at most
10 MB, held in memory for the answer). **Watch for:** a new cost or profit column in either file must stay behind `profit` and out of the
staff branch. No migration, no new permission; one new read route. **Verified:** `ScreenExportsForStaffIT`, `ExportFileIT`,
`ScreenExportsTest`, `SuspendedTenantInterceptorTest`, `for-staff.dom.test.tsx`.

## Addendum: the short head of a screen export (issue #1886, 2 Jan 2027)

**Status:** Accepted. **Context:** A file sent in a WhatsApp chat is read on a cheap phone. The box of parameters repeated itself (From,
To and Period; Shop, Scope and Branches), printed raw settings (Level, For staff, Data read, the time zone) and pushed the first table
down, so the PDF of a staff sales file had one row on its first page. **Decision:** every screen export (`def instanceof ScreenExport`,
`Presentation.Head`) prints under the business name and the title one line of its shops and days (`ScreenExport.headLine`:
`Head Office, 3 Dec 2026 to 1 Jan 2027`; one purchase: `Purchase RP00000041, 31 Dec 2026`, after its shop when one was chosen), one line
of the filters the person chose that the line does not say, an id in words (`Only: one salesperson`), a file for staff included, so
a part never passes for the whole, a small
`Made 1 Jan 2027, 23:19` with no time zone, and its notes; the shop is not repeated in the letterhead. Its workbook opens on its first
table, and a short **About this file** sheet (business, title, that line, the filters, Made, the notes) is the last. A PDF stays portrait
unless a table has more than seven columns. Registers, formal reports and packs keep their box and their Parameters sheet unchanged, and
what the owner's files hold is unchanged. The run's own record keeps every parameter, the scope and `for_staff` for the audit and the
dedupe: only the paper changes. **Better:** the reader sees at once which shop, which days and the items. **Worse:** the requester's
name, the business date and the time the data was read are no longer printed on a screen export (they stay in the run and its audit).
**Watch for:** a new screen export whose shop words are not its `describeScope` must override `headLine`. No migration, no new
permission, no API change. **Verified:** `XlsxWriterTest`, `StaffFilePdfTest` (writes `target/staff-file-samples/*.pdf`),
`ScreenExportsForStaffIT`, `ScreenExportsTest`.
