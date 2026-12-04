# ADR-137: Expenses and savings may be dated to a recent day by anyone who records them

## Status

Proposed (issue #1007, HATS owner request of 4 Dec 2026); it becomes Accepted on merge of the pull request that carries it, and
the owner of the business is asked to confirm it, because it relaxes a rule the owner asked for in ADR-120. Amends ADR-120
decision 2 and decision 5 for expenses and savings only, ADR-130 decision 3 (the form's day) and ADR-115 decision 8 (sales staff
open days of this month). No migration, no new endpoint, no new permission.

## Context

Shops close late, and some expenses come in very late or early the next morning. ADR-120 (issue #811) made the server date every
entry today and left an earlier day to the holder of `retail.entry.backdate` (the owner), with a typed reason, so nobody could change a
day whose cash was already counted and banked. The HATS owner now asks that staff can record the previous day (or any recent
day) the next morning, for savings and expenses, and see which day the entry is for. Before this change the only way was to ask
the owner, who then typed a reason for each entry.

The rules that already guard a past day are these: one active savings record per shop per day (FR-RET-18, 409 `savings_exists`);
a day whose cash was banked is closed (an active banking record on that day, `CashbookSupport.closed`, ADR-130 decision 3), and an
entry kept offline that lands on it needs the owner; the first live day of a shop (`CashbookRepository.firstLiveDay`: the day
after the imported opening entry, else the earliest live cash book record or cash sale), before which the cash book has no
opening and no running total (ADR-022 decision 12); a closed accounting period is the ledger's `period_closed`; entries kept offline
older than 7 days need the owner (ADR-067 decision 13); a future day is 422 `future_date`.

## Decision

1. **A recent day is anyone's, for an expense and for savings.** On `POST /retail/expenses`, `POST /retail/expenses/{id}/replace`,
   `POST /retail/savings` and `POST /retail/savings/sales-staff`, a caller who may record the entry may send a `business_date` of
   today or any of the last 7 days (the same 7 days as an entry kept offline), with no `retail.entry.backdate`. No reason is
   asked; one may be sent (at most 300 characters, else 422 on `date_reason`).
2. **What is refused, with nothing written.** A day older than 7 days is 403 `date_not_today`, "You can enter the last 7 days. An
   older day is the owner's to enter."; a day before the shop's first live day is 422 `before_first_live_day`; a day whose cash was
   banked is 422 `day_closed`, "That day's till is closed. Ask the owner to enter it."; a future day is 422 `future_date`; a second
   savings record for a shop and day is 409 `savings_exists`; a closed accounting period stays `period_closed`; for sales staff the
   savings day also stays within this month (422 `outside_this_month`). The expense approval of
   ADR-091 keeps the date it was asked for.
3. **The owner is unchanged, and still asked a reason for a recent day.** A holder of `retail.entry.backdate` keeps ADR-120 for every earlier day: any day, a reason of 3 to
   300 characters asked, audited, and a closed day is theirs. The other forms (banking, withdrawals, advances, repayments, Buy stock,
   Move stock) are unchanged: today, or the owner's earlier day.
4. **Audited without a reason.** Every earlier day writes the audit row `retail.entry.backdated` (the entry, the date, the day it
   was entered, the reason); a recent day entered without a reason carries "Recent day, no reason asked", so an owner reading the log
   sees who entered which day, and when.
5. **The screen says which day.** The date box (the shared `DateField`, 48px, ADR-134) shows for everyone on the two forms, limited to
   the last 7 days for anyone but the owner, with the line "Entry for 3 Dec 2026 (yesterday)" under it and the plain rule: "You can
   enter today or any of the last 7 days. A day whose cash was banked, or a day before this shop's first day in the app, is
   refused." The savings suggestion, the day's sold total, profit and expenses are read for the chosen day (the suggestion read
   already took a date), choosing another day clears the typed amount, and a link "Cash summary for 3 Dec 2026" opens the Cash
   summary on that one day (`/staff/retail/cash-summary?day=`). A draft kept from a day older than 7 days is today again.
6. **No change to the suggestion rule or to past books.** The savings suggestion (D16: the rate times profit less expenses,
   ADR-080) is not touched. A day's books change only by an explicit entry, which a banked day refuses, and an expense entered for a
   past day lowers that day's available savings exactly as one entered that day (the savings screen says "Saved UGX X; profit less
   expenses is now UGX Y" for a day saved before it).
   The first live day is null for a shop with no live record yet, and then any of the last 7 days is accepted and the earliest
   entry becomes the first live day; once the shop has a live record or cash sale, an earlier day is refused. A banking takes the
   per-branch, per-day lock that expenses and savings take, and the closed day check runs under it, so a banking and an entry for the
   same day cannot both pass. A date typed older than 7 days is shown a note and the entry is for today.
7. **Typed pickers.** The category and the item of an expense and the reason of a savings change are picked by typing the first
   letters and tapping a matching name, through the one `ItemCombobox` (ADR-135, ADR-136) given a list held on the screen
   (`ChoicePicker`): every name A to Z (capitals and accents ignored) when opened, the full screen on a phone with the whole list
   filtered as the person types, the box with the whole list under it on a wider screen.

The beneficiary picker of the expense form stays a plain list: the issue names the category and the item.

## Consequences

- A day counts as banked only when a banking record is dated that day. A banking made this morning is dated today (ADR-120), so a seller who banks yesterday's cash this morning can still add an expense or savings for yesterday. The owner is asked to confirm this when confirming the ADR.
- A form kept open across midnight keeps the day it was opened for, and the line "Entry for ... (yesterday)" says so.

- A shop can enter yesterday's expenses and savings the next morning without the owner, and the owner can read who did in the audit log.
- A person with the till can still add a day the owner did not want entered: the guard is the banked day (close the day by banking
  it) and the first live day, not a permission. An owner who wants the old rule back can ask for a tenant setting; none is built here.
- ADR-130's grace after midnight stays for an undated save; an explicit recent day replaces it for the person who chooses a day.
- `RetailEntryDatesIT` and `RetailSalesStaffSavingsIT` hold the rule; `entry-date.dom.test.tsx`, `ChoicePicker.dom.test.tsx` and the
  layout checks `expense-item` and `savings-date` hold the screens.
