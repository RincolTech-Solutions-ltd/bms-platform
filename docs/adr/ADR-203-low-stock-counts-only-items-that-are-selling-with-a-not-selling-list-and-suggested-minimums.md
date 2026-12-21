# ADR-203: Low stock counts only items that are selling, with a Not selling lately list and suggested minimums

## Status

Accepted (2026-12-19, issue #1289, FR-RET-139 to FR-RET-141). Amends ADR-077 (an item counts as low only where it has been
held) and ADR-165 (the business's own low stock level) by adding a selling condition to the low count; supersedes neither.
Builds on ADR-057 (the low stock minimum per item and branch). Migration V183, no new permission.

## Context

At a busy branch the My stock badge was always full. An import had given every item the same small minimum, and
most of those items had not sold for a month. Only a small share of the count really needed buying: items out of stock but
still selling, and items down to their last one or two and selling. A badge that is almost always full is a badge nobody
reads, and the Low stock list was a catalogue dump instead of a buying list.

The minimum alone cannot tell the two apart: an item that does not sell is "low" by any minimum above what is left. The
selling pace already exists (the Stock health page and the low stock push read the last 30 days of completed sales).

## Decision

1. **Low needs a recent sale.** An item counts as low at a branch only when it is at or below its level there (ADR-057,
   ADR-165) **and** a completed sale at that branch sold it within the selling window. A sale line that completed returns
   brought back in full is no sale; one partly returned still is (`LowStockRule.keptSql`, issue #1301), the same for the
   badge, the Not selling list and its "still sells at" shops. The rule lives in one place,
   `LowStockRule.sellingSql`, used by `atBranchSql` and `overBranchesSql`, so the My stock badge, Home, the dashboard with
   its shop lines, the daily brief's count, the stock summary and the Low filter of the stock lists agree. Out of stock is
   unchanged: an empty shelf is out whether it sells or not. The sale screen's "Only N left" and the low stock push are
   unchanged: the push fires only when stock leaves, which is usually a sale.
2. **The window is a setting.** `low_stock_selling_days` in the retail settings group, 0 to 365, 30 by default. 0 switches
   the selling rule off and every item at or below its level counts, as before.
3. **Not selling lately.** `GET /retail/stock/not-selling?branch_id=` lists every active item the branch has held that did not
   sell there in the window (30 days when the rule is off), added before the window began, with its stock and the last day it
   sold, the most stock first, at most 500 (`more` says when there are more). "Added before the window" compares the item's
   creation on the business's own calendar day. On My stock it is a list of its own under the stock list. Hide
   (`POST /retail/stock/not-selling/hide`, the new table `retail_stock_quiet_hides`) keeps an item off the list at that branch
   until it sells there again: a sale recorded after the hide and dated on or after the hide's business day. A backdated
   sale (an offline sale synced late, an edited sale) dated before the hide does not lift it (issue #1301). The one case
   the rule cannot tell apart: a sale dated the hide's own day, made on a till before the hide but synced after it, lifts
   the hide, since its line is recorded after the hide and its day is the hide's day; the item comes back on the list
   and can be hidden again (issue #1340). `?hidden=true` lists the hidden ones (Show hidden) and `POST .../unhide` puts
   one back. The list's last sale per item nets the branch's returns summed once per sale line and joined, not one
   returns lookup per sale line (issue #1340; plans in the pull request, bench query `k19-not-selling`).
   Retire switches the item off with the existing item update (`active` false, `retail.catalogue.manage`), which stops it at
   every shop, so it is offered only when the item sold at none of the other shops the person can see in the window; each row
   carries `sells_at`, those shops, and says "Still sells at ..." instead (review of #1300).
4. **Suggested minimums.** `GET /retail/stock/minimum-suggestions?branch_id=` offers each active item that sold at the
   branch in the window a minimum of about a week of those sales: units sold times 7 divided by the window's days, rounded up
   to a whole number, at least 1, the units sold net of the returns that stand. `POST /retail/stock/minimum-suggestions/accept`
   saves the accepted ones as the branch's own levels. The owner accepts all (after a confirm that says each becomes the shop's
   own level), one at a time, or edits one, which saves it as his own through the item's level route.
5. **The owner's own minimum is never replaced.** `retail_stock_minimums.set_by_owner` is true for a level a person typed
   (the item's page, Edit on a suggestion) and false for an accepted suggestion and for a level that came in any other way
   (an import, a data fix): the column's default is false and the item's page writes true itself. An item whose level that
   applies at the branch is the owner's (the branch's own, else the one for every branch; `SellingStockService.ownerSetSql`,
   the one predicate the suggestions and accept share) is not suggested, and accept skips it under the rows' lock, so a level
   saved meanwhile is kept. V183 backfills a row as the owner's only where a person is known to have set it: `updated_by`
   holds a user, or the audit log holds `retail.stock_minimum.changed` for that item and branch. Imported levels carry
   neither, so they get suggestions (review of #1300: the pilot's imported minimums have no user and no audit entry).
6. **Who may do what.** Both lists are read with `retail.stock.read` at the branch. Hide, unhide and accept need what setting the
   branch's own level needs: `retail.catalogue.manage` or `retail.stocktake.commit` at that branch.

## Consequences

**Better:** the badge counts the items that really need buying; the owner sees which stock is not moving and can hide or
retire it; an imported flat minimum is replaced by one that fits each item's pace in a tap, without touching a level he chose.

**Worse:** each low candidate asks one more indexed question (a sale line of the item since the window, by the V104 index);
a new item counts as low only once it sells, and appears as not selling only after a whole window.

**Watch for:** a shop that sells an item rarely but must never run out (a spare part) sees it drop off the badge after the
window; the owner can widen the window or switch the rule off. A suggested minimum follows the last window's pace, so a
seasonal item's suggestion moves with the season.
