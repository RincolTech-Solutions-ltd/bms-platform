# ADR-236: The app opens on today, and one page closes the day

## Status

Accepted (issue #1511, part of #1501, with the cash book pages of #1406). Amends ADR-132 decisions 2, 3 and 5 (which page the main
address opens), ADR-076 (where Home's shop figures stand), and ADR-168 as amended by issue #1164 (the days the Cash book opens on).
Frontend only: no migration, no API change, no permission added, and no figure is worked out in a new way.

## Context

The check of all pages on 25 Dec 2026 found three things about the shop's day.

- On a phone the app opened on Retail, a long list of links, with today's figures far below. Home, which had them on top, was the first
  page on a laptop only.
- The Cash book opened on the newest day with records. Early in the morning that is yesterday, under no word that says so. A day had
  about twenty figures of one size, most of them zero.
- Closing the day took three pages, Cash book, Savings and Banking, and nothing said which was still to do.

## Decision

1. **The main address opens Home for everyone.** Home starts with one figure, what was sold today (a seller's own sales for a seller who
   sees only those), then four buttons for the jobs done all day, Sell, Buy stock, Expense and Count, then **Needs your attention**. A
   row stands there only when there is something to do: late customers, items low on stock, open orders, approvals. Each opens the page
   where it is done. Whoever has any shop right has this part, storekeepers, purchasing staff and till staff too, each with their own
   buttons and Open the shop as the last row. The cards of ADR-076 follow, beside it on a laptop. A person sees only what their role allows, as before.
2. **The choice on the device still wins.** The switch in the menu's foot is now named by what it does, **Start on Retail** or **Start on
   Home**. A person who chose the phone view before keeps Retail as their first page. The rules by screen width and by role are gone.
3. **The Cash book opens on today and stays on today** when the day changes, until the person takes other days. One day of one shop is
   one answer first, the cash that should be in the shop, then the money in and the money out with the lines that moved. The lines with
   nothing, and the figures of the banking and the profit, are folded, one tap away. A day with nothing yet says what the last day left.
   One day of several shops has a row for each shop and, for all of them together, in, out, other changes, expected and the cash.
   Several days are the rows of ADR-168, at most three figures each. A day below zero says in words that something was entered wrongly
   and leads to the likely causes (ADR-172).
4. **One page closes the day**, `/staff/retail/close-day`. It counts what is left to do today in one shop: entries not sent yet, savings
   to set aside, cash to bank, cash of earlier days that is not all banked, a day that looks wrong. An earlier day is named, since after
   midnight the page is about the new day, and opens the banking form, which starts from that
   cash as the cash book has it now, or from no amount while a banking of the shop waits on the phone (issue #1575, ADR-152 decision 7); for a person who may not add a banking it opens that day in the
   Cash book. Yesterday is always one tap away. Each is one tap from the form that does it, the next one is the button at the bottom, and Done on the form comes back. It saves nothing itself and keeps no state: a step is done when the server says so, read with
   the same requests the forms use. It is open to whoever may open the Cash book, and shows only the steps that person records.
5. **It says that the day is done only when it knows.** Every read must have been answered by the server a moment ago: over a copy kept
   on the phone, or while a read is on its way, it says Checking; offline or when a read failed it says Not sure and that there may be
   more. What the person may not see (the savings, the banking, the cash left from earlier days) is named as not checked. A
   shop that set no savings aside in the last week is offered the savings under If you want, and is not told they are left to do.

6. **A running total is said for the time it stands at.** The Banking report says Still to bank only of a shop's last day, when the days
   run up to today; an earlier day says what was unbanked by then. Over several shops a shop that banked too much counts as nothing, so
   it never hides the cash that waits in another. The shops counted are named, and so are those with no record in the days, but never an
   office or a store that does not sell.

## Consequences

**Better:** the first screen says how today goes and what to do; the evening has one page that says what is left; the usual cash
question is answered without choosing days.

**Worse:** a person who used the Retail page as their first page on a phone has one tap more, or switches once. A shop that never banks all its cash sees the rest
as left to do every evening. Close the day has no
record of who closed a day: it is a list of what is left, not a lock on the books. A shop that starts to save again after a week without
savings sees them under If you want for the first day.

**Watch for:** a new thing to do every evening is one more step in `closeSteps`, with its test. A locked day with a name and a time would
need the server and its own decision.
