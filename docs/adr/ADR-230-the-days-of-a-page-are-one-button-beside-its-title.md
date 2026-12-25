# ADR-230: The days of a page are one button beside its title

## Status: Accepted

Issue #1507, part of #1501. Amends ADR-134 decision 1, ADR-168 decision 3, ADR-169 decision 6 and ADR-198 decision 1.

## Context

Since issue #1410 the reports asked for their days with one button on a phone, and with the older bar of Today, Week, Month and Custom on a
laptop. Since issue #1509 the sales and the purchases had the button on both. The money lists and seven more pages still had the bar, and a
supplier's statement and Insights had boxes for two dates. A page that opened on the last 30 days showed Custom marked, though nobody had
chosen anything. A person had to learn four ways to ask one question.

## Decision

1. **One button.** The days of a list or a report are the days button (`PeriodButton`, `app/ui/ReportHead.tsx`), on a phone and on a laptop:
   it says the days in words (Last 30 days, This month, 2 to 5 Dec), a tap opens the choices, and More choices has the two dates. The bar
   (`PeriodPicker`) is deleted with its styles, and the design guard refuses it.
2. **Beside the title.** The button stands at the end of the title's row, with the small icon buttons (Totals, Export, Group by) after it.
   A list that keeps its own days further down the page puts its button there with `PageDays`; the page (`Gate`, `PlacedTitle`) holds the place.
3. **Beside its part, when the days are only for one part**: the payments of Credit control, the goods used and damaged of Stock health,
   the movements of an item, the statement of a customer. While such a report is loading or could not be read, its button stands at the top
   of the results, so other days can always be chosen.
   The button moves when the report arrives, but its sheets are drawn once by the page (`usePeriodButton`), so a sheet a person has open
   stays open with the days typed.
4. **Nothing a page counts has changed.** Each page opens on the days it opened on, a choice kept by its name still follows today, and an
   address with days in it still opens on them.
   Limits are as they were: 366 days where the server has that limit, and no last day on a supplier statement (`openEnd`), since a bill can
   carry a later date.
5. **Days written into the address while the sheet is open** go into the page's own history step (`useAddress().go` through `writeParams`),
   never only into the sheet's, so a reload shows the days chosen. Only the step the person is on takes them: a level opened before the days
   were chosen leaves an earlier step under it, and on Past usage opened from a link, Back to that step still finds the old days in its
   address. A change owed to a step whose sheet a view
   replaced is kept until the history lands on that step again (`app/back.tsx`).
6. **Choices of one page** (Last 90 days and Last 12 months on Insights) are more rows in the same list (`extra`).

Home and a seller's own figures keep their row of ranges (`RangePicker`): the server adds up those ranges by their names, All among them, and
the Home page is being drawn again in issue #1511.

## Consequences

- One thing to learn, and a page is one or two rows shorter: its figures start where the bar stood.
- Today, This week and This month are two taps where they were one on the bar. The page remembers the choice where it did before.
- Custom is not a word in the app any more: days picked by hand are said as the days they are.
- A new list or report uses `PeriodButton` in its head or `PageDays` in its list. Two of them beside one title would be two answers to one question.
