# ADR-177: The reorder brain reads the evening report's pace and makes draft orders per supplier

## Status

Accepted, 17 Dec 2026 (issue #1150).

## Context

Owners ask which items will run out before the next delivery, and want the supplier order ready to send on WhatsApp. The
evening report (issue #1144, ADR-170) already judges "about to run out" from the sales pace of the stock health query. The
issue asks for the same calculation, not a second one, with a light touch of seasonality, the supplier's lead time and a
quantity in whole cartons or rolls. The app kept no lead time.

## Decision

1. **One run-out calculation.** The public port `retail.reports.SalesPace` serves the stock health pace query and the days left
   rounding (`SalesPace.daysLeft`). The evening report's figures and the reorder brain both read it; `retail.purchasing` may
   now depend on `retail.reports` (no cycle: reports depends on no purchasing code).
2. **Seasonality light.** The units sold in the last 28 days and in the last 56 days are added, so the recent four weeks count
   twice and the four before once, over 84 days. No calendar model, no year over year.
3. **Lead time.** `retail_suppliers.lead_days` (V171, 0 to 90, null meaning never set, then 7). Set on its own small page,
   Delivery days (`/staff/retail/reorder/suppliers/$supplierId`, reached from the supplier's card on Running out), through
   `PUT /retail/reorder/suppliers/{id}`, audited as `retail.supplier.lead_days_set`. Saving makes no order. The page opens
   with the days read from the supplier itself (`GET /retail/reorder/suppliers/{id}`), not from the list, so a supplier with
   nothing running out still shows the days already set. Only a change is sent, so the days are cleared only when someone
   empties a box that held them; the same days again change nothing and write no audit row. Input that is not whole days
   from 0 to 90 shows a field error and is never sent, so it never clears the days by mistake.
4. **Which supplier.** The supplier an item was last bought from: the latest Buy stock not voided, posted goods received or
   purchase order not cancelled. An item never bought from a supplier is listed apart and cannot be ordered from the page.
   An item last bought from a supplier no longer in use stays under that supplier, marked not in use (`active` false), with
   no suggestion; Make draft orders leaves it out, and a build that names such a supplier is refused (422
   `supplier_inactive` on `lines`, naming the supplier).
5. **The rule.** An item is listed when what is left plus what is still to come on draft, sent and partly received orders lasts
   fewer days than lead days plus 7 (the week until the owner looks again). The suggestion covers lead days plus 14 days, less
   left and on order, rounded up to whole buying packs (the usual buy level of ADR-107, else the smallest pack for buying);
   at least one pack. Costs come from the item's cost now. An item out of stock (none or less left) with nothing on order that
   sold at the shop in the last year but not in the 56 days stays listed as out now with one pack suggested: it sold nothing
   because there was none to sell.
6. **A report, one action.** Running out is read only (owner rule: a report is a report, forms on their own page). Its one
   action, Make draft orders, calls `POST /retail/reorder/orders` (Idempotency-Key), which makes one draft purchase order per
   supplier and shop at the suggestions through the ordinary order path, all or none, expected after the supplier's lead days;
   at most 20 orders a tap (422 `too_many_orders`), and a supplier that is not the business's is refused (422
   `unknown_supplier` on `lines`). The page keeps one key until a newer list has loaded and hides the action once orders
   are made until then, so a second tap, or a retry after a lost answer, replays the first orders. A number is changed, or an item taken out, on the draft order before it is sent. It needs
   the purchasing capability and `retail.purchase.create`; sending keeps the approval rule of ADR-033.
7. **WhatsApp, approved orders only.** The order page's Share on WhatsApp shows only for a sent or partly received order and
   hands `GET /retail/purchase-orders/{id}/pdf` (the document renderer, template `purchase_order`, the shared render place of
   ADR-061) to the phone's share options. A PDF, not a picture. Any other status answers 409 `order_not_shareable`, so a draft
   that still waits for a second person's approval never reaches a supplier. A failed share says why under the button.
8. **Tenant guard.** Every statement of the reorder brain filters on `current_setting('app.tenant_id')` as well as running
   under row-level security (chapter 6, a second guard).

## Consequences

**Better:** the owner sees the items about to run out from the same pace query and rounding as on WhatsApp, and orders in
two taps; one key per list and drafts counted as on order mean a second tap does not order twice.

**Worse:** businesses without the purchasing capability do not get the page; the pace ignores items new in a shop (the
window is not shortened as stock health's slow movers do) and seasonal peaks a year apart; the days left use the blended
84 day pace, so they can differ from the evening report's own window for the same item; changing a number means opening
each draft.

**Watch for:** a business past 2,000 selling lines in 56 days, where the list says it may be short; suppliers left at the
7 day default; packs with odd sizes giving large rounding.
