# ADR-259: The business chooses how its dated reports open

## Status

Accepted (issue #1861; amended 2027-01-01 by issue #1868, the cash lists, and issue #1870, the lines of a Cash book day; amended again
2027-01-01 by issue #1873, below: the business no longer chooses, each person taps). Amends ADR-228 and its amendment of 2026-12-27 (issue
#1614) and ADR-236 (the Cash book).

> **Amendment of issue #1873 (1 January 2027), in force over decisions 1 to 3 of the first part.** Decided with the owner and the pilot
> owner: the day view stays what every dated report opens on, exactly as it was, Sales or Profit included. One button with words leads
> to the steps: **By shop** (**By year** for a person who may see one shop), in the look of the old Group by button without its arrow.
> On the steps the same button says **By day** and brings the days back. On All sales it stands where "Day by day" and its list stood
> (beside the amount on a phone, beside the days on a laptop; on the steps where the icon stood); on the Cash book, which had no way to
> group, and the money lists' day view it stands with the report's tools beside the days. After the first review of #1880: every dated
> report has the same one button with words, in the same place, one tap each way. On the money lists' steps it says **By day** and the
> icon to change the grouping is not there (it stays on their day view); an address that already names another order still opens in it.
> Past purchases and Past usage gain the button beside the days (one more control there is accepted), and By shop and By day are no
> longer choices in their Show sheets; on their steps the Show icon stays, because which purchases, the item search and the flat list
> have no other place there. The words name the step the tap really opens on (the order in the address, else the usual one), never an
> order a phone saved earlier. The button's accessible name starts with its words and says what it does. The steps are the plain view
> for everyone, for good. Credit sales keeps Show. The Expenses report keeps its own levels and its Group by.
> What a person taps is kept for that report on that phone (`<report>.by`) until they tap the other, and the menu's link opens that view;
> everybody starts on the days. So `reports_open`, its card on Retail settings, `reports_by_levels` in `/me` and the wait for it before a
> report draws are gone; a value already stored is ignored, with no migration. The steps themselves (decisions 4 to 6) are unchanged. The
> other ways to group (the order of the steps, All items) are behind Filter on All sales and Credit sales, and behind Group by or Show and
> group on the other lists. The order of the steps is for the visit, so an order saved before no longer opens a report on its levels (the
> rule of issue #1614). The Expenses report opens on its own levels as before and has no button.

## Context

A pilot owner asked five times for every report to open the way their old app did: the shops, then the years, the months of the year
chosen, and so on down to the items, one step on each screen and nothing else on it. ADR-228 opened the dated reports day by day, and its
amendment opened them on the levels only for a person whose phone held an order of levels saved in Group by. That test failed the very
person it was made for: the order they want is the usual one, so nobody ever had to save it, and a new phone, another browser or cleared
storage holds nothing at all. What was left on a phone from one tap on Day by day also hid the levels for good.

How the reports of a business open is not a habit of one phone. It is how that business reads its books.

## Decision

1. **The choice belongs to the business and is kept on the server.** `reports_open` in the retail settings group: `days` (the default, as
   before) or `levels`. It is read and changed on `GET` and `PUT /retail/settings/capabilities` like the other retail settings, audited as
   `retail.capabilities.changed`, and it is a card on Retail settings, How reports open. No migration: the group is stored as it is.
2. **Every phone learns of it in `/me`**, as the name `reports_by_levels` among the retail capabilities. `/me` is what the app keeps for
   offline use, so the choice is there with no internet. It is no right: `accessOf` leaves it out, so switching it throws no saved copy away.
3. **With `levels`, these reports open at their first level, over every day, for everyone:** All sales, Credit sales, Past purchases,
   Past usage and damage, and the Cash book. The server adds up their steps, or one answer holds them all. The
   first level is the shops for whoever may see more than one, with the totals of all of them, also while one shop is chosen at the top; the
   picker at the top then says every shop, because that is what is counted. Only a person who can see one shop starts at the years. The
   choice at the top counts again on Day by day. The Cash book opens over the last 12 months, the most the server gives in one answer (366
   days). Its amount is the cash in the shop at the last day that has a closing, each shop's own added together, never a sum of days; where no
   day has one, as on days brought in from the old app, the row says Not counted. A person without profit rights is given no closings: each row
   is then the cash expected of its days added up, a daily amount and not a balance, and its heading says cash expected. A shop whose closings
   the person may not see says Not shown to you.
4. **The business's choice comes before anything kept on a phone.** A view, an order of levels, a choice of days and a remembered place
   stored before are neither read nor written. What a person changes (Day by day, another order, other days, the flat list) is for that visit: it is in
   the address (`by`, `show`, `order`, `days`, `as`), so Back and a reload find it, and opening the report again starts at the business's choice. An
   address that names no view means the levels, and the menu's link to the report already open starts it at its first level (`reportPage`).
5. **The page waits a moment for the choice, never for long.** Where the phone already knows of the levels the report opens at once. Otherwise,
   while the server's details are still on their way, it shows that it is loading for 1.5 seconds at most, so it is not drawn by the days first;
   then it opens as the phone last knew it, for a server that hangs must not hold a report. With no internet the kept choice counts at once.
6. **A link that names a day opens that day**, and a link to one customer or person opens them, as before.
7. **Only the level is on the screen.** A row is a name and one amount; the counts, what was voided and what came from the old app are in the
   records below. Over the rows stands the level's name. Shops and days are said there only when the person
   narrowed them, or when the figures are not everybody's (own sales, some of the shops); the path walked and the picker say the rest of what rule 54
   asks. The days button is left out while every day
   is shown, because the years and the months are that choice, and comes back with Day by day or with other days. Sales or Profit, the item
   search of Past usage and the buyer search of Credit sales are behind the page's small buttons on the title's row, where Day by day is too. The last level of All sales is one row for each sale: when,
   quantity and price, how it was paid and the amount. Tapping it opens the sale, where Return goods is for whoever may do it. A row whose amount the reader may not see keeps its count.
8. **A business that leaves it at `days` sees no change.** The amendment of issue #1614 goes on for it.

## Consequences

- An owner who asks for it gets it for every person and every phone at once, with nothing to do on any of them.
- A person in such a business who likes the days better taps Day by day at each visit. That is the price of one way for the whole business.
- The newest year, month and day stay first. The old app listed January first.
- The Cash book on the levels reads a year of days where it read one: one answer, for three shops about 870 kB, 85 kB zipped, 2 seconds on a 3G
  line and under one on a slow 4G line, before the server's own time. Older days are behind the days button.
- **The cash lists follow (issue #1868, amendment below):** Expenses, the Expenses report, Shop savings, Banking, Cash withdrawals, Advances and
  Repayments. Read record by record, four years of three shops were 19 to 75 requests, 11 to 43 seconds on a 3G line, so their steps are added
  up on the server.
- Daily profit opens as before. Its server answer is a row for each day and shop over at most 366 days, so years of it need the server to
  add up by shop, year and month, as All sales does. Until then All sales with Profit chosen gives the profit on each row of the same steps.
- The Banking report, Sales analysis, Margins, Credit control, the Orders report, Stock health and Controls have no levels of shop,
  year and month, so they open as before. Business evaluation already goes from the year down.
- To undo it for a business, choose Day by day on the same card.

## Amendment (2027-01-01, issue #1868): the cash lists open on the steps too

1. **The seven cash lists follow decision 3:** Expenses, the Expenses report, Shop savings, Banking, Cash withdrawals, Advances (All
   advances, where a business on the levels now starts; Who owes and Still owing are one tap away) and Repayments. Decisions 4 to 8 hold for
   them as written: the shops first, All first, one step a screen, a name and one amount a row, nothing kept on the phone, an address with no
   `by` means the steps, a link that names a day opens that day, and `reportPage` around each page.
2. **The server adds up each step:** `GET /retail/reports/cash/steps` with the list, the level and what was opened above, each row with its
   count, what was voided and what came from the old app apart, and its total. It reads what the list itself would show the person: their
   business, the shops where they may read the cash book, and the till (ADR-055). A voided record is in no total. A savings row has no total
   where the person may not see one of its amounts (ADR-115), rather than a part of it. The nil id is the key of records that name no person,
   category or item, and opens them. No migration: the lists' own tables and indexes serve it.
3. **The records are read only at the last step,** with the list's own route, narrowed by the shop, the days, the category and the item
   opened above (the person is narrowed on the phone, except for repayments). Nothing reads every record of a list any more on the steps.
4. **The orders:** Expenses shop, year, month, category, day (the item on offer in Group by); Repayments shop, year, month, person, day;
   the others shop, year, month, day, with the person for the owner's Banking, Withdrawals and Savings as before. Still owing keeps its own
   view, Largest first, as the records are few and all in hand.
5. **Back undoes one change at a time, on every report on the levels.** Day by day, another order, the flat list and other days are each a
   step of the history, so Back from any of them is the report as it stood before: the steps over every day, with no days button, after
   Day by day. A step whose address names no days has the days the report opened on, never the last ones taken in another step. Past usage
   and the Cash book keep the days taken in the address too (the Cash book in both kinds of business), so Back from a list opened from a day
   finds that day again. A record at the last step names its shop when the records there are of more than one.
6. **A line of a Cash book day opens its list on that day, in that shop (issue #1870),** in both kinds of business: `?day=` and `?branch=`,
   day by day, so the total there is the amount tapped. Banked opens the banking records (the Banking report says what is still to bank),
   or the Banking report for a person who may not record the banking, which reads that day and shop too until the person chooses days
   or a shop; Advances paid out opens every advance. Expenses and Advance
   repayments received count only the cash of the drawer, so their lists open with `?paid=cash`: the server's `cash_only` keeps the
   expenses paid from the drawer and the repayments in cash, in the records, on the steps and in the list's Export, and the list says so
   at the top with one tap to show every record. The Totals view of the Expenses report is not narrowed and says it counts every
   expense. Show on Advances forgets the line's day, shop and cash. Cash sales and payments opens All sales with Cash
   chosen: that is the cash sales of the day, without the payments on credit sales and the delivery fees the line also counts, for which All
   sales has no filter. The shop a link names stands until the person chooses another at the top.
