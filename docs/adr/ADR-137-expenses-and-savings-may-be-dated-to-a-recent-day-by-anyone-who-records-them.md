# ADR-137: Expenses and savings may be dated to a recent day by anyone who records them

## Status

Proposed (issue #1007, pilot shop owner request of 4 Dec 2026); it becomes Accepted on merge of the pull request that carries it, and
the owner of the business is asked to confirm it, because it relaxes a rule the owner asked for in ADR-120. Amends ADR-120
decision 2 and decision 5 for expenses and savings only, ADR-130 decision 3 (the form's day) and ADR-115 decision 8 (sales staff
open days of this month). No migration, no new endpoint, no new permission. Decision 8 (issue #1041) amends ADR-067
decision 13 for expenses and savings kept on the phone: an earlier day chosen in the form travels with the entry.

## Context

Shops close late, and some expenses come in very late or early the next morning. ADR-120 (issue #811) made the server date every
entry today and left an earlier day to the holder of `retail.entry.backdate` (the owner), with a typed reason, so nobody could change a
day whose cash was already counted and banked. The pilot shop's owner now asks that staff can record the previous day (or any recent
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
8. **A chosen day travels with an entry kept on the phone (issue #1041, amended 7 Dec 2026).** An expense saved from the
   offline copy kept the phone's day, not the day its maker chose: ADR-067 decision 13 dated every entry kept offline by when
   it was made and did not use a date sent with it, and the forms hid the Date box offline and left `business_date` out of
   the body kept on the phone, so a manager who chose 30 Nov on 6 Dec had the expense saved on 6 Dec. Now, on Expenses and
   Savings only: (a) the Date box shows offline too, with the same limits and line, the phone's day being today (since issue #1842 the server's day where it is known, ADR-257); (b) the body
   kept on the phone keeps `business_date` (sent only for a day before today, as online) and `date_reason` when one was
   typed, beside its `offline` block; (c) the server, given an `offline` block and a `business_date` earlier than the business
   day the entry was made (`occurred_at`, judged first for a phone clock behind and for an age over 7 days, as ADR-067
   decision 13 says), dates the entry that day and judges it by decisions 1 to 3 above, the 7 days counted back from the day
   the entry was made (the form's today when it was saved, so a day the form offered is not refused only because the network
   was down), the first live day and a banked day read when it is sent; (d) a refusal is answered like any other and the
   outbox shows it on the entry ("Not recorded:" and the server's words, with Fix opening the form on that day), so nothing is
   re-dated to the phone's day or dropped in silence; (e) the entry is audited both as a recent day
   (`retail.entry.backdated`, "Recent day, no reason asked" or the reason typed) and as kept offline
   (`retail.entry.recorded_offline`), and its `Idempotency-Key` still covers the request without the `offline` block; (f) a
   `business_date` on or after the day made, or none, is no earlier day: the phone's day dates the entry, exactly as before.
   An owner's earlier day with a reason keeps the rule of ADR-067 decision 13(c): it is judged as sent online. A seller's
   savings through the sales staff route keep the month rule of decision 2 (422 `outside_this_month`), judged against the
   month of the day they were made, the month the form offered (review of #1043): 28 Nov chosen on 30 Nov and sent on 1 Dec
   is kept on 28 Nov. A form kept open offline across midnight keeps the day it was opened for, as online (the consequence
   below), so a draft of yesterday is sent as a chosen yesterday and said so on the form. An expense dated so
   that waits for an administrator (ADR-091) carries the chosen day and the recent-day reason in its approval, as one sent
   online does, and is audited on approval as a recent day only. Banking, withdrawals, Buy stock, Move stock and usage are unchanged: no Date box offline, and any date sent
   with an entry kept offline is not used. *Since #1864 (ADR-260 decision 6):* Banking, withdrawals, advances, repayments, Buy stock and Move stock
   show the owner's Date box offline too, and a day chosen with its reason is used.

The beneficiary picker of the expense form stays a plain list: the issue names the category and the item.

## Consequences

- A day counts as banked only when a banking record is dated that day. A banking made this morning is dated today (ADR-120), so a seller who banks yesterday's cash this morning can still add an expense or savings for yesterday. The owner is asked to confirm this when confirming the ADR.
- A form kept open across midnight keeps the day it was opened for, and the line "Entry for ... (yesterday)" says so.

- A shop can enter yesterday's expenses and savings the next morning without the owner, and the owner can read who did in the audit log.
- A person with the till can still add a day the owner did not want entered: the guard is the banked day (close the day by banking
  it) and the first live day, not a permission. An owner who wants the old rule back can ask for a tenant setting; none is built here.
- ADR-130's grace after midnight stays for an undated save; an explicit recent day replaces it for the person who chooses a day.
- Decision 8 lets a chosen day sit up to 14 days before the day an entry kept offline is sent (7 days back from a day made
  up to 7 days earlier); past that the entry itself is too old (`offline_entry_too_old`) for anyone but the owner.
  `occurred_at` is the phone's word, trusted as ADR-067 decision 13 trusts it for every entry kept offline, so a crafted
  request (no form needed) by someone who records expenses or savings can reach those 14 days, where before it could reach
  7. It stays bounded by the first live day and a banked day, and is audited twice (`retail.entry.backdated` and
  `retail.entry.recorded_offline`, with `occurred_at` and the day entered), so the owner can see it. The owner is asked to
  confirm this with the ADR (review of #1043); the cap that closes it is that a chosen day older than 7 days before the day
  it is sent needs the owner, which would refuse a day chosen offline and sent late.
- `RetailOfflineEntriesClockIT` holds decision 8 (issue #1041 reproduced on its clock, the refusals with their status, field
  and no audit row, the owner's earlier day with and without its reason, a seller's chosen day of last month sent on the
  first, and an entry with no day chosen still dated by the phone); `offline-forms.dom.test.tsx`, `entries.test.ts` and `outbox.test.ts` hold its screens and
  outbox.
- `RetailEntryDatesIT` and `RetailSalesStaffSavingsIT` hold the rule; `entry-date.dom.test.tsx`, `ChoicePicker.dom.test.tsx` and the
  layout checks `expense-item` and `savings-date` hold the screens.
