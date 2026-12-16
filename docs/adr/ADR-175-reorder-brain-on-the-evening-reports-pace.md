# ADR-175: The reorder brain reads the evening report's pace and makes draft orders per supplier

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
3. **Lead time.** `retail_suppliers.lead_days` (V171, 0 to 90, null meaning never set, then 7). Set on the Running out page
   (`PUT /retail/reorder/suppliers/{id}`), audited as `retail.supplier.lead_days_set`.
4. **Which supplier.** The supplier an item was last bought from: the latest Buy stock not voided, posted goods received or
   purchase order not cancelled. An item never bought from a supplier is listed apart and cannot be ordered from the page.
5. **The rule.** An item is listed when what is left plus what is still to come on draft, sent and partly received orders lasts
   fewer days than lead days plus 7 (the week until the owner looks again). The suggestion covers lead days plus 14 days, less
   left and on order, rounded up to whole buying packs (the usual buy level of ADR-107, else the smallest pack for buying);
   at least one pack. Costs come from the item's cost now.
6. **One tap.** `POST /retail/reorder/orders` (Idempotency-Key) makes one draft purchase order per supplier and shop through
   the ordinary order path, all or none, expected after the supplier's lead days. It needs the purchasing capability and
   `retail.purchase.create`; sending keeps the approval rule of ADR-033.
7. **WhatsApp.** The order page's Share on WhatsApp hands `GET /retail/purchase-orders/{id}/pdf` (the document renderer,
   template `purchase_order`, the shared render place of ADR-061) to the phone's share options. A PDF, not a picture.

## Consequences

**Better:** the owner sees the same "about to run out" as on WhatsApp, and orders in two taps; drafts count as on order, so a
second tap does not order twice.

**Worse:** businesses without the purchasing capability do not get the page; the pace ignores items new in a shop (the
window is not shortened as stock health's slow movers do) and seasonal peaks a year apart.

**Watch for:** a business past 2,000 selling lines in 56 days, where the list says it may be short; suppliers left at the
7 day default; packs with odd sizes giving large rounding.
