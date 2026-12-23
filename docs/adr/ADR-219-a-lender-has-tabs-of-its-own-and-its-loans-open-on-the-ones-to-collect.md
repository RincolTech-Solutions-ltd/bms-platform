# ADR-219: A lender has tabs of its own, and its loans open on the ones to collect

## Status

Accepted (issue #1404, 23 Dec 2026). Amends ADR-159 (what the bottom tabs are) for a business that only lends; builds on ADR-216
(the list header of a phone) and ADR-196 (exports).

## Context

A lending business had two tabs on a phone, Money and More; Loans and Members, opened many times a day, were rows inside More.
Loans opened with one loan on the screen, in the order the loans were made, so closed, rejected and written off loans came before
live ones and none of the first 25 was a loan to collect. Members did not say what a person owes.

## Decision

1. **Tabs.** A business with lending and no shop has Home, Loans, Members, Savings and More, each only for a person who may open
   it. Where the person has no savings to open, the next lending list they may open takes the place: Investments, then Collateral.
   Five fit at 360px with 48px targets. A business with both a shop and lending keeps the shop's tabs, for every person in it:
   which daily jobs matter there is not known yet. `lender.ts` is the one list, which the bar draws and the tours name.
2. **The order is the server's.** `GET /lending/loans` takes `order=collect`: running loans first, the most days late first, then
   the earliest day due; applications next and ended loans last, the newest first. The cursor carries the last row's whole place
   (group, days, day, moment, id), so a page starts right after that place and a loan added since changes nothing. A loan can move
   while someone is paging: a payment changes its days late at once. One that moved down past the place comes again on a later
   page, and the screen keeps the newer row alone. One that moved up above the place is not on the pages still to come: it shows
   when the list is read again (Refresh, or coming back to it). The old order stays the default, and a cursor of one order is
   refused by the other. `late=true` keeps the running loans that are late.
3. **What the list opens on.** The loans that are not finished, those brought in from a register and waiting for approval among the
   applications. Late, Applications and Ended are chips, one status is in the
   Filter sheet, and a search looks through every loan, so an old one is found by name, until a filter is chosen for it. The Export takes the same groups (`show`).
4. **The total.** The first page of `order=collect` without a search carries `totals`: the running loans of the branches listed,
   one line per currency, the sum of the rows' own amounts, under the rows' permission. The same answer says which branches it covers and
   its day (`covers`, `as_of`), and the screen prints that beside the total and works out neither (ui-rules rule 54). It counts
   fees and penalties, so it is said as "still to pay" and never "Still to collect", which How my lending is doing uses for the
   principal and interest alone.
5. **What a member owes** comes from the loans side, `GET /lending/loans/positions`, behind `lending.loans.read` in the loan's
   branch. The members module still knows nothing of loans. For a member of a branch whose loans the person may not read the row
   says nothing, never that they owe nothing.
6. **The five lists** (Loans, Members, Savings, Investments, Collateral) are drawn by `lender-list.tsx` over `ListHeader`: the name
   first, then figures in columns, the number small. Their related screens stand under the list on a phone. Another branch never
   shows the last one's rows or total under its name, also with no connection. A list that is not one of the person's tabs has the
   back arrow in its bar.

## Consequences

**Better:** the loan to call about first is the first row; Loans and Members are one tap from any lending screen; every list shows
at least 7 rows on the first screen.

**Worse:** the collector's order sorts the branch's loans on each page, with no index for it: fine for the thousands of loans a
lender has, to be measured before tens of thousands. A lender's Money page has no tab; what it listed is in Savings and in More.

**Watch for:** days late are the nightly run's, so a payment taken today changes the amount at once and the place in the list with
the loan's own figures. A business that gains a shop goes back to the shop's tabs.
