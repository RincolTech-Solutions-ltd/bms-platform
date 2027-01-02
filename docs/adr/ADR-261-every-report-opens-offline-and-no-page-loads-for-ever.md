# ADR-261: Every report opens offline, and no page loads for ever

## Status

Accepted (issue #1864, asked by a pilot shop many times since November 2026). Amends ADR-116 (decisions 1 and 4), ADR-133 (decisions 1, 3 and 6),
ADR-067 (decision 13) and ADR-137 (decision 8). Amended by ADR-262 (issue #1391: the stock list has a space of its own). No migration, no endpoint,
no permission.

## Context

ADR-116 and ADR-133 keep the figures last seen on the phone for reading with no internet, but only for the reads on a list. Savings, Expenses,
What my stock is worth and about thirty other reports and lists were never put on it. With no internet they said "Loading" and never stopped, also
when they were opened with internet a minute before. Nothing in the code made a new page choose, so each new report repeated the fault.

Banking, Withdrawals, Advances, Buy stock and Move stock are saved on the phone with no internet, but hid their date box, so an owner who had to
enter yesterday's slip had to wait for the internet. The server already judges a day that comes with a reason as one chosen online (ADR-067
decision 13), so only the phone stood in the way.

## Decision

1. **Kept.** Every money and stock report and list that a shop reads is kept as last seen, for the same period and shop: the cash book (expenses,
   savings, banking, withdrawals, advances and repayments, their lists and their reports, Why does cash differ, Evening report), What my stock is
   worth, Stock value, Margins, Stock by location, Stock health, stock on the way and moved, Running out, Credit control, returns, Controls, the
   fees and cancelled orders of Orders report, and what suppliers are owed with their invoices, payments, credit notes, deliveries and statement.
   An evening report opened from its link is not kept: it is not the person's own read.
2. **The same rules.** Who may read them, a change of rights, of person or of shop, signing out and the 30 days are those of ADR-116. Nothing is
   added for these reads.
3. **A space of their own.** They may take 1,000,000 characters, beside the 2,000,000 of the daily reads. So a long report pushes out an older
   report and never the stock, the sales or the lists the forms need, and the other way round. One space for all would have made the stock list of a
   large shop disappear after a morning of reading reports. Several years of a cash list are 4,000 to 15,000 records, so the phone keeps the steps of
   these lists (the totals of a year, a month, a day: `['retail', 'cash-<list>', 'summary', ...]`) for any period, and their records only for a period
   that starts in the last 92 days, whole or not at all (ADR-133 decision 2). An older period says that it is not kept on the phone.
4. **From when they are.** Each of these pages says under its title "Saved at 28 Nov 2026 14:05, you are offline. These are the figures this phone
   saw last." The page frame (`Gate`) draws the line, so a new report has it by itself. The reports of ADR-133 keep their own words.
5. **Never Loading for ever.** With no internet every loading state says so in its place. `Loading` and `SkeletonList` ask one context that the staff
   area sets, so a page cannot forget it. A page the phone keeps says "There is no internet, and this is not saved on this phone yet. Open it once
   with internet and it is here next time."; any other "There is no internet, and this is not kept on this phone. It opens when you are back
   online."; the other parts of the same page "Not on this phone yet." While the phone's own copy is still being read it says Loading.
   `no-endless-loading.dom.test.tsx` opens every retail and agent banking route of the app's own route table with nothing kept, for an owner
   and a seller. Agent banking stays online only and keeps nothing on the phone (ADR-260 decision 9): its pages say that it needs the internet, or
   the second sentence above, never a blank page.
6. **The date box stays.** Banking, Withdrawals, Advances, Repayments, Buy stock and Move stock show offline the date box they show online, to the
   same people (`retail.entry.backdate`). An earlier day asks for its reason before it is saved, and goes with it in the outbox; the server judges it
   as chosen online (`OfflineEntry.unlessChosen`, then the one check of ADR-120, `EntryDates.check`): who may backdate, the reason kept and audited,
   the future and a closed month refused, and the entry, its journal and what reads its day booked on that day (ADR-067 decision 13, proven per form
   by `RetailOfflineChosenDayIT`). A day with no reason is not used, also from an older phone, and the entry is of the day it was made, as before.
   A refusal stays in the queue of entries in plain words and nothing is lost. The queue, the form's note and the server always name the same day:
   the phone says an entry's day by the rule it sends it by (`carriesDay` and `bookedDay` in `offline/entries.ts`; review of PR 1885). Who may not
   choose sees no box.
7. **An older period, said as such.** A copy is of its own days, and a choice such as "This month" ends today, so the copy made yesterday is of other
   days. With no internet, when the days of a named choice are not kept but older days of the same report and shop are, the page moves to the
   newest of those: the days button says them ("1 to 30 Nov", or "Last month"), and the line at the top says "Saved at 30 Nov 2026 18:05, you are
   offline. This shows 1 Nov to 30 Nov 2026 as it was then, not this month, which is not on this phone." Periods are never mixed: older days are
   taken only when every read of the page that carries the chosen days has a copy of the same older days; a read not yet switched on (Explain this
   before its tap) does not count. Days picked by hand are a choice of those exact days and never move. Only the choice the page opened with moves:
   a choice the person taps while offline is their own, and its page says that it needs the internet, never the days seen before (issue #1749,
   `sales-chain.dom.test.tsx`). A phone that says it has no internet moves at once; one that says it has, but gets no answer, only after two
   seconds, so a request cut off as the app loads again for a new version never leaves older days in the address. Back online, the choice comes back and is
   read again. The days button (`usePeriodButton`) does it, so every dated report has it by itself (`offline/older-period.ts`). Nothing new is kept:
   the copy is the person's own, under ADR-116.
8. **One note about the internet on a page.** A page can hold several notes that each open by saying the phone is offline: a form's own note, the
   Saved at line, a part not on the phone, a list field. Only the first says it; the later ones leave out those opening words and keep the rest of
   their sentence ("A reversal is kept on this phone ..."). The Saved at line at the top of a report is always the first. Every such note goes through
   `Reach` or the opening words of a form's note (`useCutOffWords`), which ask `offline/one-notice.ts`, set around the page under the banner; the
   banner under the bar is the app's own notice and is not counted. Both tests that open every report offline count the notes.

## Consequences

**Better:** the owner reads every report with no internet after seeing it once, also "This month" the next morning, with the days it is of, and a
page with nothing says what to do, once. A new page cannot load for
ever without a test failing.

**Worse:** the copy on a phone may be half as large again (about 3 million characters, some megabytes at the most).

**Watch for:** older days are shown only as themselves (decision 7), so ADR-133 decision 1 stands: figures of other days never pass for the days
chosen. A report whose reads keep older days for one part and not another says that it is not saved, rather than mix them. A card inside a report
that the server names by the day it was made ("Today" on What my stock is worth) is of the day the copy was saved; the line above says when that was.
Stripping the opening words of a later note (decision 8) works on the words as written: a new note that opens in other words about the internet is
counted by the two tests, which then fail.
