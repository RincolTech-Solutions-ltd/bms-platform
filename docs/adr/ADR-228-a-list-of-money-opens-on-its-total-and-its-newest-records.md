# ADR-228: A list of money opens on its total and its newest records

## Status: Accepted

Issue #1509, part of #1501, and part of what #1403 asked for. Amends ADR-140, ADR-155 and ADR-168 (which view a list opens on) for All
sales, Credit sales and Past purchases. Their levels, and every rule about them, stand.
Amended by ADR-232 (issue #1510): Record payment is on the customer opened in Credit sales too, so taking money is not a tap more.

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
