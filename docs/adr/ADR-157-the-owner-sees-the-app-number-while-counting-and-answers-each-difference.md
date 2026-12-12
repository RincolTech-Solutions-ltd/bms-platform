# ADR-157: The owner sees the app's number while counting and answers each difference on its line

## Status

Accepted (issue #1069, the owner's request of 12 Dec 2026). Adds the permission `retail.stocktake.see_expected` (migration
`V164`) and one read route, `GET /retail/stocktakes/expected`. The count, the review, the commit and their trail (FR-RET-08,
ADR-154) are unchanged.

## Context

On Count stock every item showed only a Counted box and a 0 button. The owner had to go back to My stock to see what the app
holds, then come back and type. The 0 button was read by some as the stock itself. A blind count (the expected number hidden
until the review) is the right practice when staff count: they cannot copy the number. The owner counting their own shop wants
the opposite, the number beside the box and the difference at once, and a way to keep the app's number for a line whose count
they doubt, without starting again.

## Decision

1. **A permission says who sees the number while counting.** `retail.stocktake.see_expected`, not money moving, held by the
   tenant administrator (the owner) by default and scoped by branch like every retail permission. A business gives it to a
   manager's role on purpose. Everyone else counts blind, as before, and meets the app's number on Review the difference.
2. **The number comes from its own route, refused to everyone else.** `GET /retail/stocktakes/expected?branch_id=` returns
   `[{product_id, expected_qty}]`, every balance at the branch (an item not listed holds 0), only to a holder at that
   branch: 403 without the permission, 404 for a branch outside the holder's scope. The count sheet asks for it only when the
   person holds the permission there, so a blind count never receives it. Offline the sheet shows it only if it was read
   while online; otherwise the line is counted blind.
3. **The line answers a difference at once.** A holder's line says "In the app: N pieces". A typed count that matches says
   "Matches the app"; one that differs says "2 fewer than the app" (or "more") with two choices, a segmented control: **Use
   my count** (chosen by default: the stock is corrected to the count when it is saved) or **Keep the app number** (the line
   is left out of what is sent, so the count does not touch it). The choice belongs to that count: changing the count asks
   again with Use my count chosen. After the count is saved, a line kept at the app's number leaves the page too.
4. **The 0 button says Finished (0)** for everyone, so it is never read as the stock.
5. **The trail stays the existing one.** A line taken from the count is recorded as before: the count's maker
   (`created_by`), the line's `expected_qty`, `counted_qty` and `committed_variance_qty`, the adjustment movement on the
   item's movements and the audit entry `retail.stocktake.committed`. A line kept at the app's number writes nothing.

## Consequences

**Better:** the owner counts and corrects in one pass; staff counts stay blind; the 0 button reads as what it means; no new
table, and the trail the owner asks staff to account for is the one the review and the item's movements already show.

**Worse:** a person who holds `retail.stock.read` can still open My stock and read the quantity, so a blind count is a
practice the screen supports, not a secret the server keeps from every staff member. The keep or take choice lives on the
screen only: it is not kept on the phone with the counts (issue #681), so a reload brings the count back with Use my count
chosen, and the review still shows each line before anything is saved. Roles are not yet editable by a business, so today
only the owner holds the permission.

**Watch for:** an owner who wants staff to see the number while counting asks for a role that carries the permission; the
help article and the page tour name both choices and the Finished (0) button.
