# ADR-202: The data export shows shops as columns, opens with two summary sheets and has a period

## Status

Accepted (19 Dec 2026; issue #1272). Amends ADR-192 decision 3 (Restocks a row per branch of each line), ADR-074 (the
workbook always held every date) and ADR-188 (an up-to-date file is reused: now only for its own period). Builds on
ADR-191 (who sees cost and profit), ADR-194 and ADR-198 (what profit and stock value mean). No migration.

## Context

The pilot shop kept its books in a spreadsheet app that laid its shops side by side, one column per shop and a total. Our
workbook (ADR-192) put the shops one under another: good for a pivot, hard to read for a shop owner who wants to see "how
much of this item is in each shop". There was also no sheet that answered the two questions the owner opens the file for:
how is each item doing, and how is each shop doing. And every copy held the whole history, so a monthly look meant a large
file and a filter on every sheet.

## Decision

1. **Shops as columns, for everyone.** This is the one layout, not a choice. A sheet that adds up or compares shops has one
   row per thing and, for each figure, a column per shop and a Total: Stock balances (a row per item), Restocks (a row per
   line), Own use and damaged, and Transfers ("Stock change" per shop: less where it left, more where it arrived).
   Headings name the figure, then the shop ("Quantity, Shop A"). Shops come in branch code order; a closed shop has a column
   only when it has a figure. A business with one shop gets one plain column. A row that a void or an undo cancelled
   (a voided restock, an undone usage report, a voided or cancelled transfer) stays, marked, with 0 in its shop and Total
   columns, so a sheet's Total adds up to Overview; Restocks and Own use and damaged say what it held in Quantity voided and
   Quantity undone. A restock voided after the copy's last day still counts in it, as decision 3 says.
2. **A record that happened in one shop keeps its Branch column**: sales, sale lines, payments, returns, the cash book,
   stock movements. Spreading one sale over a column per shop would leave all but one blank and break the pivots of ADR-192.
   Own use and damaged keeps Branch as well as the shop columns.
3. **Overview**, right after Read me: a row per item, also one never stocked or sold, with product code, category, product,
   unit, buying price and selling price, then the blocks In stock today, Sold, Bought, Used or damaged, Sales, Cost of goods,
   Gross profit, Used or damaged at cost and Profit after damage, each with the shops and a Total. It counts as Item by shop
   does (ADR-197 decision 2), so the two agree for the same days: quantities are in the item's own unit; Bought is the
   `purchase` stock movements of the period, restocks and goods receipts alike, less those a void dated by the period's last
   day reversed; Used or damaged leaves out a report that was undone, whenever the undo; Profit after damage is gross profit
   less what was used or damaged at cost (ADR-194). Restocks and Goods receipts show the quantity in the same unit, with
   the packs, the pack and its price beside it for a line entered in packs. Unlike Item by shop, which shows Bought and Used
   or damaged quantities only to holders of `retail.profit.read`, Overview shows them to everyone who may download the
   data: restocks and damage reports are already on their own sheets of the same file for that person, so hiding the
   quantities here would hide nothing. Their money (at cost) stays gated by decision 6. Overview has a row per product; Item
   by shop puts the sizes of an item with sizes on one row, so for such an item Overview's rows add up to Item by shop's.
   A shop is open as Item by shop has it: active, keeping goods and not closed. Any other branch (closed, or an office that
   keeps no goods) is treated as closed: blank cells, and a column only when it has a figure. Such a branch with nothing
   ever recorded at it (no stock on hand or kept for orders, movement, sale, transfer or cash book entry) is left out
   altogether, so one shop and an office is one shop: plain columns, no Total (issues #1299 and #1340). Transfers are read
   as of the copy's last day like restocks, by the business days of their stock movements: one voided, cancelled or
   received after it counts as it then stood, and a voided or cancelled one's "Voided on" is the business day of the
   void's or the cancel's movements, not the stamp of when it was keyed in (issue #1340).
4. **Shops at a glance**, next: a row per shop and one for All shops: stock today at cost and at selling price, sales, cost
   of goods, gross profit, own use and damage, bad debts, expenses, net profit, savings set aside, banked, and cash in hand
   at the end of the period.
5. **The figures are the reports' own.** Sales, cost and gross profit are the sale lines net of returns that the profit
   reports read; net profit is gross profit less own use and damage, bad debts and expenses (ADR-194); stock values are
   Business Evaluation's (ADR-198); cash in hand is the cash summary's closing, read through the port
   `retail.reports.CashOnHand`, which the cash book implements. A test compares the sheets with those reports.
6. **Cost and profit stay gated** (ADR-191): without `retail.profit.read` in every branch the buying price, cost, gross and
   net profit, own use at cost and stock at cost are left out, and so are savings and cash in hand (ADR-022 decision 13).
7. **A period.** `POST /data-export/runs?period=` takes `this_month` (the default), `last_month`, `this_year` or `all_time`;
   any other word is 422 `unknown_period`. The dated sheets and the period figures hold the rows dated in it, in the
   business's time zone. The largest sheets (sales, sale lines, stock movements, the cash book) are cut in their query, so
   a short period reads only its own rows; the cash book's running balance is still worked out over every day before the
   cut (issue #1299). **Stock sheets and lists always show today** (products, customers, members, loans, what is owed,
   price lists). Read me and the notes say the period and its dates. The code is kept in the run's `params`.
8. **Reuse is per period.** The last file answers a new request only when it is of the same period (and ADR-188 and ADR-191
   hold). The card offers the last file as up to date only for the chosen period; for another one it can still be saved from
   its own line. A run from before this decision counts as all time, which is what it holds.
9. **The weekly copy is month to date, and leaves no day out.** It starts on the first of the month, or on the first of
   last month while the Monday of the week before fell in it: the copy before was made in that week, from its Monday on,
   so a copy that started on the 1st would leave out the days from it to its month's end. Made on time, on Monday, that is
   every copy of a month's first 7 days, which then also holds all of last month. The copy a business takes when it
   closes (ADR-090) is all time.

## Consequences

- The owner reads the file the way the old one read, and the first two sheets answer most questions with no pivot.
- The workbook is smaller by default. Someone who wants everything must choose All time, and a script that called the route
  with no parameter now gets this month.
- Stock movements add up to the stock balance only in an all time copy, because a shorter one starts in the middle. The Cash
  book's running balance is right in every copy: it counts the entries before the period too.
- Early in a month the weekly copy is long: one sent in the first week holds last month as well, so the last days of
  every month reach the owner. Its Read me says so.
- Overview counts restocks by the day of their stock movement and Item by shop's void rule, so an imported restock line
  that names no shop (no movement) is in Restocks' Total but not in Overview's Bought.
- Many shops make wide sheets: seven blocks of N + 1 columns on Overview. Excel allows 16,384 columns, so width is a matter
  of reading, not of failing.

## Alternatives considered

- **A switch between the two layouts.** Rejected: two layouts to explain, test and keep in step, for a file people open now
  and then.
- **A worksheet of formulas.** Rejected: the writer streams values, and formulas would break as soon as a sheet is sorted.
- **From and to dates.** Left for later: four words cover what was asked, with nothing to get wrong on a phone.
