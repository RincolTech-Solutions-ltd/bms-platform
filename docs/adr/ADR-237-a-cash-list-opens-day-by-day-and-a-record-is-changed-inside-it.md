# ADR-237: A cash list opens day by day, and a record is changed inside it

## Status: Accepted

Issue #1513, part of #1501, and part of what #1408 asked for. Takes ADR-228 to the cash lists and the supplier pages. Amends ADR-140,
ADR-155, ADR-168 and ADR-169 (which view a list opens on, and that Advances starts with its days) for Banking, Expenses, Shop savings, Cash
withdrawals and Advances. Their levels, rights and figures stand.
Amended by the 2026-12-27 amendment of ADR-228 (issue #1614): a person who saved their own order of levels opens on them, on every day.

## Context

The cash lists opened on a level of groups (year, month, day). Today's expenses were two to four taps away, and each record was a card with
its own Edit, Delete or Void button. Advances opened on every advance of the days, not on who owes. A supplier took 224px of a phone, and
what was owed to suppliers was a card for each with two buttons.

## Decision

1. **Banking, Expenses, Shop savings and Cash withdrawals open on what the days come to**, then the newest day as its records and a row for
   each earlier day. The days are the last 30 to start with, or the person's own last choice. These lists are not paged, so the page adds
   up the very rows it holds; nothing is summed from a part.
2. **Day by day stands first in Group by.** The levels, and a person's own order of them, are the other choices, remembered when chosen. A
   link to a level opens the levels. The Expenses report still opens on its levels: it is a report.
3. **A record is one row that opens in the page** (`?record=`): its amount, everything known about it, and what can be done with it as rows
   at its end (Edit, Delete, Void), which ask as they did. No list has a button on a row.
4. **Advances opens on who owes**, a row for each person, the largest first. The person opens with Call, Text and WhatsApp and their open
   advances, the oldest first. Still owing, All advances and Repayments are the other choices. Repay is the main button of an advance.
5. **Suppliers, and what is owed to them, are rows.** A supplier opens on what they are owed, with Pay in the bar, and Edit and Switch off at
   the end. A laptop keeps the table of what is late.

## Consequences

- What was spent, banked or saved in the days, and who owes, is in sight without a tap. Calling a person who owes takes two taps.
- Undoing a record is one tap more than from its card. It is done seldom, and a wrong tap on a list can no longer start it.
- An owner who works by year and month taps once, once.
- The phone number of a supplier is on their page, no longer on the list. The search still finds it.
- The rows of supplier payments and supplier invoices on a laptop, categories, units, price lists, customer groups, stock moves, staff and
  branches are not changed here.
