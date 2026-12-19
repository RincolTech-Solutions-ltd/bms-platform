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
