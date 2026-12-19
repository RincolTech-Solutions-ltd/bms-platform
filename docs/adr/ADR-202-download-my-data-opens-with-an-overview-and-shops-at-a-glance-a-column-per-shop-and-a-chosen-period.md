# ADR-202: Download my data opens with an Overview and Shops at a glance, has a column per shop, and holds a chosen period

## Status

Accepted (19 Dec 2026; issue #1272, the pilot owner's asks of 18 Dec 2026; the period choices approved on 19 Dec 2026). The
default layout of the workbook, not an option. Amends ADR-192 decision 3 (Restocks, a row per branch) and ADR-074 decision 4
(the copy holds the whole history: now only All time does). Builds on ADR-191 (who may see cost and profit) and ADR-194 (the
profit definitions). No migration.

## Context

The pilot owner kept his shops in an AppSheet app before BMS. Its "product descriptions" view gave him one row per item with a
block of figures for each shop: what is in stock, what sold, what came in, what was used or spoilt, the money and the profit.
After the readable workbook of ADR-192 he still had to build that view himself from a dozen sheets, and his screenshot of
Restocks showed several shops in one cell ("Shop A (8), Shop B (12)"), which can be neither filtered nor summed. He also
receives a workbook with every year of history when he wants this month.

## Decision

1. **Read me, then two combined sheets, then the detail sheets.** After Parameters and a short Read me, the first sheets are
   written by `DataExportSection.writeSummary`, before the core's Branches and Staff. For retail (`RetailDataOverview`):
   - **Overview**: one row per item: Product code, Category, Product, Unit, Unit cost (cost only) and Selling price; then a
     block per shop (head office first, then by code) of qty available, qty sold, qty purchased, qty used or spoilt, sales,
     cost of sales and profit; then the same block for all shops, named Total. Every column stays, even when empty, so each
     shop keeps its block (zeros, not blanks); numbers stay numbers; the heading is frozen and has a filter.
   - **Shops at a glance**: one row per shop and an All shops row: stock value at cost and at selling price (today), and for
     the period the sales, cost of sales, gross profit, net profit, expenses, savings, banked and the cash in hand at the end.
2. **The figures are the reports' own.** Sales and cost of sales are the completed sale lines net of returns
   (`SalesAnalysisRepository.NET_LINES`); gross profit is sales less cost of sales; net profit is gross profit less own use and
   damage at cost, bad debts and expenses, exactly as the profit drill (ADR-194). Qty purchased is what restocks and goods
   receipts that stand put into each shop, on the document's date; qty used or spoilt is the own use and damage reports not
   undone. Savings, banked and expenses are the cash book's rows that are not voided. Cash in hand is the ledger's till of the
   shop at the period's last day, the seeded account and every account cash was mapped to (ADR-105). Quantities are in each
   item's own unit.
3. **A column per shop and a Total, never shops in one cell.** Every detail sheet that spans shops has one column per shop and
   a Total column instead of a Branch column: Restocks (a row per line, the quantity each shop got, the amount of the line),
   Stock balances (a row per item; the reorder level shown is the one for every shop; the average cost is the value over the
   quantity), Own use and damaged (the quantity in its shop's column) and Transfers (what a shop sent as a minus and received as
   a plus; the Total is what has not arrived yet). A shop with nothing on a row has a zero. The sales summaries are Overview and
   Shops at a glance. Ledgers of single events (Sales, Sale lines, Stock movements, the Cash book) keep their Branch column.
4. **A period, chosen on the card.** The Download card offers This month (the default), Last month, This year and All time
   (`POST /data-export/runs?period=`, 422 `invalid_period` for anything else). The period is stored in the run's parameters and
   so in its dedupe key; the last file is handed back only for the same period. This month and This year run to the business's
   today, Last month to its last day, All time has no first day. The combined sheets and every dated sheet of a section that
   follows the period (`DataExportSection.followsPeriod`, retail) keep only the rows of the period; stock sheets always show
   today; lending keeps every row. Read me and the notes name the period in words. The weekly email copy holds this month to
   date. The copy made when the Owner closes the business (ADR-090) is All time. A run made before this change has no period
   and held All time.
5. **Permissions as ADR-191.** Unit cost, cost of sales and profit (Overview), and stock value at cost, cost of sales, gross and
   net profit (Shops at a glance) are cost columns: kept only in a copy made for someone who holds `retail.profit.read` in
   every branch, and in the weekly copy only when the Owner ticked `weekly_costs`. Savings and cash in hand follow the same rule,
   since the cash book shows savings and figures that embed them only to that permission (ADR-022 decision 13).

## Consequences

**Better:** the owner opens the file on one sheet that reads like his old app, sees every shop side by side, can sum and filter
by shop on every sheet, and gets the month he asked for in a small file.

**Worse:** a copy is no longer the whole history unless All time is chosen, so the weekly email is month to date; Overview reads
every product and holds one row per item in memory while it is built (thousands of items, a few shops: small); a business with
many shops gets wide sheets; the per-shop reorder levels are no longer on Stock balances (they are on the stock pages); with a
period, Stock movements no longer add up to Stock balances (with All time they still do).

**Watch for:** a renamed shop is a renamed column, so a pivot built on an older file needs its column picked again; two shops
with the same name have two columns with the same heading.
