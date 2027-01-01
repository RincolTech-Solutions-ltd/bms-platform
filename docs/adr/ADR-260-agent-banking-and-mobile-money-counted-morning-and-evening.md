# ADR-260: Agent banking and mobile money, counted every morning and evening

## Status

Accepted (issue #1878, option 1 chosen by the pilot lender on 1 January 2027). The same pages serve the mobile money line of issue #987.

## Context

A small lender's counter also serves customers as a bank agent: deposits and withdrawals for several banks, one or two people on cheap
phones, the owner looking from far away in the evening. A mobile money agent (issue #987) works the same way with networks instead of
banks. A deposit raises the cash and lowers a float by the same amount, a withdrawal the other way, so cash plus all floats changes only by
money put in or taken out. Anything else is short or over. **Decided by the pilot:** a count every morning and evening over recording every
transaction (option 2 of the issue, not built), and the banks, which the pilot named and the owner types in as lines. **Decided by us, to be
confirmed in use:** one shared cash box for all the lines rather than one per line.

## Decision

1. **One module in the core, `core.agency`**, so a business with only lending, only retail, or both uses the same pages. It depends on the
   kernel, tenancy, audit and operations only. Routes at `/api/v1/agency` (chapter 7 section 7.11.29), tables `agency_*` (migration V210).
2. **A line is a bank or a mobile money network**, a name only, one list for the business. It is added, renamed, stopped and started again in
   one place. A line stopped with money on it is still counted the same evening where the morning counted it, and left out from the next
   morning; the answer to the stop says what it held at its last count, and the next morning's form says the stopped line's float is no
   longer counted, so the lower start does not read as money lost. Agent banking is off until the first line is added: there is no setting.
3. **How a day adds up**, for one branch's counter and one business day: start is the morning's cash plus every float; expected is start plus
   money put in less money taken out; counted is the evening's cash plus every float; counted less expected is short (below zero) or over. A
   float topped up from the counter's own cash only moves money inside the counter and is not entered. Whole amounts in the business's
   currency. **Short or over is by day and by who closed it, not per bank:** the cash box is shared, and a deposit or a withdrawal moves the
   same amount between the cash and one float, so a difference can only be found in the total of cash and floats. Which line it came from
   cannot be worked out without recording every transaction, which the pilot did not choose.
4. **One day per branch and business day**, made by the morning count or the first money put in or taken out. The day row is locked for every
   write, so two people counting at once make one count and the other is told (409 `already_counted`). A first count is for today, or for
   yesterday's evening while that day is open (a day across midnight is closed on the day it started). An older day that was never closed stays
   Not closed.
5. **Counts are append only.** A count put right is a new revision sent with the current one; what it said before is kept and shown. The one who
   counted may put it right on the day they made it, the date of the count in the business's time zone (yesterday's evening counted at 00:30 may be
   put right until the next midnight); after that only a holder of `core.agency.read_all` at the branch. The server says on each day whether
   the person may put each count right, and the pages follow it: Today offers Put the morning count right while the day is open and Put the
   count right after the evening, and the Day page offers either count, the form filled with what was counted. The morning form starts
   from the branch's last evening count, which is saved only when the person confirms it, and a start that differs from it is said.
6. **The counter's money does not touch the books.** No journal, no cash book entry, no savings or loan money in this step; the page says so in
   one quiet line. Joining it to the ledger is a later decision.
7. **Two permissions.** `core.agency.count` counts at a branch and sees one's own days; `core.agency.read_all` widens every route to every
   person's days and is the permission of setting up the lines. Every route asks `core.agency.count`; the second gives nothing alone. Owner and
   administrators hold both in every business from the migration (role rows are global); Cashier and Till and banking hold the first.
8. **The history** lists the days of a month with short or over and who closed, and the month's short, over and commission (money put in
   marked commission). It reads the counts of that month only. A day opens by line with every movement, who and when.
9. **Online only.** The entries carry an `Idempotency-Key` (`Idempotency.once`) so a press sent again is one entry, but they do not wait on the
   phone as sales do: keeping them offline would need the outbox, its replay rules and `onceForGood`, which is more than this step. The page
   says it needs the internet, as other pages do.

## Consequences

**Better:** a lender or a shop that is also a bank or mobile money agent knows every evening whether the counter is right, by day and by
who closed it, without a spreadsheet; the owner sees every day from far away.

**Worse:** nothing is kept on the phone without a network; the count is not in the books, so the owner's figures of the business leave the
agent money out until a later step joins them.

**Watch for:** two counters at one branch share one day; if a pilot needs one cash box per person, the day gains a person. A line stopped and
started again keeps its history. Issue #987's split between the owner's money and the shop's money on one line is not built here.
