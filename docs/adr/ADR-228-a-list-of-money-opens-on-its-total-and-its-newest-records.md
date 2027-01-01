# ADR-228: A list of money opens on its total and its newest records

## Status: Accepted

Issue #1509, part of #1501, and part of what #1403 asked for. Amends ADR-140, ADR-155 and ADR-168 (which view a list opens on) for All
sales, Credit sales and Past purchases. Their levels, and every rule about them, stand.
Amended by ADR-232 (issue #1510): Record payment is on the customer opened in Credit sales too, so taking money is not a tap more.
Amended 2026-12-27 (issue #1614): a person who saved their own order of levels opens on them, on every day; see the amendment at the end.

## Context

All sales opened on its groups: the shop, then the year, then the month. A person who wanted today's sales tapped through four levels.
Credit sales opened the same way, so nobody saw what customers owe or who is late without working it out. Past purchases opened on 60 days
in one bar and a long card for each purchase.

## Decision

1. **All sales opens day by day, on this week.** One big amount from the server, the number of sales and the days, one chip for each way of
   paying with its count, the newest day as its sales, and a row for each earlier day. A person's own last choice of days, by its name, is
   remembered on the phone, as in the other reports.
2. **The levels are one choice of the same button.** Day by day stands first in Group by; shop, year, month, salesperson, day, way of
   paying, category and item follow, with the full order behind More choices. The levels work as they did, start on every day as they did,
   and are remembered if they were the last choice. A link that names a level opens the levels.
3. **Credit sales opens on who owes, customer by customer**, late first. It reads a new route, `GET /retail/sales/credit-buyers`, because a
   list of sales is paged and its rows must not be added up in the browser. A search chooses the customers, never their sales: whoever has
   one open sale it finds is shown with everything they owe, on the page, in the opened customer and in the export. The one late amount on
   the page is the money past its date; When it is due splits the money by the due date of each debt. The sales one by one, the paid ones and the levels are behind
   one button.
4. **A sale is one row that opens the sale.** The buttons that stood under each card (Record payment, Return goods) are on the sale itself:
   Record payment first under what is still owed, the others one tap away.
5. **Past purchases opens on the purchases of the last 30 days**, one row each, with what they come to. Who chose Grouped keeps it, and so
   does who set their own order of levels. Days picked by hand and Voided are in the address, so Back from a purchase finds them.

## Consequences

- Today's sales, what is owed and who is late are in sight without a tap.
- The total, the counts and the chips come from the summary by way of paying: four groups at most, so never cut into pages. Opening All
  sales asks for three or four small summaries and one day of sales in place of one summary.
- Taking a payment from a list of buyers is one tap more than from the old cards. Still owing, sale by sale, keeps the cards and their
  buttons.
- An owner who works by year and month taps once, once; the choice is kept after that. This holds on All sales also for a person who had
  set their own order of levels: the order is kept, one tap away in Group by.

## Amendment (2026-12-27, issue #1614): a person's own order of levels is what their reports open on

### Context

The pilot shop owner set his own order of levels (shop, year, month, salesperson, day, category, item) after #1019, #1060 and #1139, and
asked that every report opens in that flow. After decision 1, All sales opened him on the day view of this week, the newest day's sales
listed, and the cash lists of ADR-237 on the last 30 days, day by day. He read it as a report that "is just showing for yesterday". His
standing order is that his reports open in his order.

### Decision

1. **A saved order of levels counts as choosing the levels.** Whoever saved an order in Group by (on Past purchases, an order of their own,
   as before) and never chose the view opens All sales, Banking, Expenses, the Expenses report, Shop savings, Cash withdrawals, Advances,
   Repayments and Past purchases on the levels, in that order, with All first on every level. Never on the day view.
   Each list reads its own saved order (`bms.listChain.<list>.<user>`; All sales `bms.salesChain.all.<user>`): the Expenses report, which
   always opens on its levels (issue #1139), reads `expensesReport`, not the Expenses list's order. Still owing on Advances keeps its own
   rule (Largest first unless the levels were chosen, ADR-237).
2. **On every day.** Those levels open on every day up to today (`from` empty), not on this week or the last 30 days. The days button
   says Every day and offers it again (the cash lists and the Expenses report now offer Every day too). Days chosen afterwards hold for
   the visit, in the address. Past usage and damage is left as it is: it already opens on its levels (issue #1139) and has no order a
   person can save.
3. **Day by day is a choice that is kept.** Choosing Day by day stores it (`<list>.by` = `days`, where it used to forget the choice), so a
   person who chose it keeps it, whatever order of levels they saved. Choosing the levels is kept as before, with its days. On a cash
   list, Day by day from that every-day start goes back to the last 30 days, since a cash list is not paged and would sum all of history.
   A link that names one day (`?day=`, Savings to that day's expenses) opens the cash list on that day, day by day, whatever order or view
   was saved, as a link that names a drill-down place opens the levels.
4. **Nobody else changes.** A person with no saved order and no choice opens as decisions 1 and 5 and ADR-237 say. The usual order of All
   sales stays the #1060 chain: shop, year, month, salesperson, day, category, item.
5. The figures, the server's sums, the saved copy for offline (ADR-116) and the boot path are as they were.

### Consequences

- The owner opens his reports where he left them: his order, every day, All first.
- A person who chose Day by day before this change was stored as no choice; if they had saved an order, they now open on the levels once
  and choose Day by day again, which is then kept.
- Reversible: delete `opensWide` and `opensOnLevels` (`remembered.ts`), `hasOwnChain` (`sales-chain-state.ts`), `hasOwnOrder` and
  `opensOnOwnOrder` (`list-chain-state.ts`), the `wide` argument of `useReportDays` and `useAddressReportDays`, and the `openStart` added to
  the cash lists' and the Expenses report's days button; what was stored keeps working (`days` is read as no choice by older code).
- The last consequence of decision 5 above ("This holds on All sales also for a person who had set their own order of levels") no longer
  holds.

## Amendment (2027-01-01, issue #1861): the business's own choice comes first

Where the business chose to open its reports by the levels (ADR-259), decisions 1, 3 and 5 above and the amendment of issue #1614 do not apply to All
sales, Credit sales, Past purchases and Past usage: each opens at its first level, over every day, whatever a person or a phone kept, and Day by day holds for the visit only. The
amendment of issue #1614 tested for an order saved on the phone; the usual order is never saved, so it missed whoever wants just that.
