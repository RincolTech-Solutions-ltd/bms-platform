# ADR-192: The data export is one table per sheet, in plain words, ready for pivots

## Status

Accepted (18 Dec 2026; issue #1247, slice 2 of story #1245, a follow-up of issue #334). Amends ADR-074 decision 4 (large
histories split by year) and builds on ADR-191 (slice 1) and ADR-038 decision 6 (the streaming workbook writer). No
migration.

## Context

The forensic audit of a real shop's "Download my data" workbook (18 December 2026) found it correct but hard to analyse.
Sales and Sale lines were cut into one sheet per year at 10,000 rows, while Restocks and the Cash book were not, so a pivot
over two years needed sheets stacked by hand. Restocks packed several branches into one cell ("Branch A (8), Branch B
(12)", hundreds of different values), so nothing could be filtered or summed by branch. The Cash book had no direction:
expenses, banking, savings and advances were all positive numbers in one column, so its total meant nothing. Codes were
shown as stored (`completed`, `cash`, `inactive`). Time was text. No sheet had a filter. Several columns were empty on
every row for that shop. There was no guide to the sheets, and Sale lines lacked the seller, payment and category, so every
analysis by person or category needed a lookup.

## Decision

1. **One sheet per table.** `bms.data-export.split-rows` defaults to 1,000,000, so the run's row cap
   (`bms.reports.xlsx-row-cap`) is the only limit. A table longer than that still gets a sheet per year, as ADR-074 said.
2. **Year and Month columns.** A dated table gets Year and Month (numbers) right after its first date column, from each
   row's date. This is done by the core's sheets, so every vertical gets it. A table with no date column is left as it is.
3. **Restocks, a row per branch.** Each restock line gives one row per branch it went to, with that branch's quantity
   (in the unit bought) and its share of the line's amount. The share is the line total split by quantity, in whole
   shillings, with the remainder on the first branch, so a line's rows add up to its total. The branches still come from
   the purchase movements read by their purchase, so the index is used.
4. **Cash book direction.** The Cash book gets In or out, Signed amount (plus for In, minus for Out) and Running balance.
   In is cash that came into the branch's drawer: a withdrawal from the bank, or an advance repaid. Out is cash that left
   it: savings, banking, an expense, or an advance. The running balance adds the signed amounts of the branch's rows that
   are not voided, in date order. Sales are not in this sheet, so the balance is the movement of these entries, not the
   cash at hand; Read me says so. Category and Item have their own columns (ADR-191).
5. **Plain words.** Payment methods, statuses and kinds are written as the app says them: Completed, Voided, Cash,
   Mobile money, On credit, Open or Closed for a branch, Yes or No for flags. A code the export does not know yet is
   written with its underscores as spaces and a capital first letter.
6. **Real numbers, dates and times.** Money stays a number in whole currency units and dates stay real dates. A new
   column kind `TIME` (`ReportOutput.Kind`) is written as a real Excel time (the fraction of a day, format `hh:mm`), as
   `HH:mm` in CSV, JSON and PDF.
7. **Filters and frozen headings.** Every table sheet of every workbook the writer makes gets a filter over its heading
   and rows (`autoFilter`, with the hidden `_xlnm._FilterDatabase` name a spreadsheet writes itself), never over a total
   row. The frozen heading and column widths stay as they were.
8. **Columns empty for the business are left out.** `ReportOutput.compactTable` drops, when a table ends with rows, every
   column empty on every row. The spool file is rewritten line by line, so memory does not grow. A section opts in with
   `DataExportSection.dropEmptyColumns()`. The retail sheets and the core's Branches and Staff do; lending does not yet.
   An empty sheet keeps all its headings, so it still says what it would hold.
9. **A Read me sheet first.** The first table, right after Parameters, is Read me. It explains how the file is laid out,
   the times, and why a sheet or column may be empty. It then has one line for each sheet: what it holds, in plain words,
   and the columns that link it to others. Sections supply their lines through `DataExportSection.readMe()`.
10. **Sale lines pivot without lookups.** Each line carries the sale's time, branch, payment and seller, the item's
    category, and the reason a price was changed.

## Consequences

**Better:** a pivot over the whole history works on one sheet; restocks can be filtered and summed by branch; the cash book
total means something; the owner reads words, not codes; times sort and sum as times; every sheet opens with filters; a
new reader starts from Read me.

**Worse:** a busy shop's Sales sheet can now be long (up to the row cap) where it used to be cut at 10,000 rows. Excel
holds about a million rows; Google Sheets limits cells per file, so a very large business may still need the Excel file.
A column now comes and goes with the data, so a formula an owner built on column letters can move between copies; Read me
says so, and headings stay the same. The filter is added to every report's workbook, not only to this one.

**Watch for:** lending's sheets keep empty columns until its section opts in, and its tests are checked first. The
Parameters sheet is still the first tab, because the writer puts it there for every report; Read me is the second. Totals
and a summary sheet (audit item 24), a date range or a choice of sheets (#334), and a CSV zip are still to come.
