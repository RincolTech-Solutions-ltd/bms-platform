# ADR-165: The business sets its own low stock level

## Status

Accepted (issue #1125, owner ask; the issue's decisions are the owner's and are not re-decided here). Amends ADR-029 (the fixed
level of 10, from issue #830, becomes the default of a business setting, as ADR-029 planned) and ADR-077 (the shared low stock
SQL binds the setting). Builds on ADR-033 (the retail settings group) and ADR-057 (an item's own level). Requirement FR-RET-120.
No migration. Amended 2027-01-02 by issue #1866, below.

> **Amendment of issue #1866 (2 January 2027).** The number is changed where it is seen: My stock's Low stock says "Low at 10 or
> fewer" with Change, then the number and Done, for whoever may change the settings; on Retail settings each of the card's numbers
> is saved when it is changed, with no Save button. An item with its own level keeps it (decision 1 stands). Only when some items
> have one, a catalogue manager of every branch is offered "Also for the N items with their own level": in the same change it takes
> every item's own level off (typed or an accepted suggestion, for every branch and for a branch), so the business's number counts
> for all of them. It is never ticked by itself. What was taken off is kept in one audit row, `retail.stock_minimum.cleared`, each
> item and branch with its number, so it can be put back by hand; there is no undo button. Decision 6 is unchanged: nothing sets a
> level on items that have none.

## Context

An item with no level of its own counts as low at 10 or fewer pieces (ADR-029 as amended by issue #830). A hardware business whose
items are slow movers, kept in ones and twos, saw almost every item counted as low on My stock and Home. Setting a level on every
item fixes the old items but not the new ones, which still start at 10. ADR-029 said the number would become a tenant setting
once the retail settings group existed; the group has existed since ADR-033.

The number was written three times: `StockService.LOW_STOCK_MILLI` for the stock lists and the stock summary,
`DashboardService.LOW_STOCK` for Home, the dashboard and the daily brief, and `CatalogueRepository.LOW_STOCK_DEFAULT` for the
level the item search sends the sale screen, because the catalogue may not read the stock module.

## Decision

1. **One setting.** `low_stock_level` in the retail settings group (`retail.capabilities`, stored in `tenant_settings` under the
   settings version and audited as `retail.capabilities.changed`), read and changed through `GET` and `PUT
   /retail/settings/capabilities` under `If-Match`. A whole number from 0 to 100,000, 10 when never set, so nothing changes for
   a business that never sets it. A profile never changes it.
2. **At 0 an item with no level of its own is low only when it is out.** The shared SQL of `LowStockRule.levelSql` binds the
   setting as a numeric parameter, 0 at 0 and never null (review of #1128): a balance at zero or below is at or below 0, so an
   out of stock item stays in Low, on Home, the tab badge, the dashboard and the brief, as low has always included out; any
   balance above 0 is never low unless the item has its own level.
3. **One reader.** `RetailCatalogue.lowStockLevel` and `lowStockThreshold` (the catalogue's public API, which stock, reports and
   the catalogue itself may all read) parse the group; `RetailCapabilities.lowStockLevel` and `lowStockThreshold` hand it to the
   stock lists, the stock summary and the dashboard repository (Home, the dashboard, the daily brief). The three constants are
   gone. `low_stock_threshold` of the stock lists and the dashboard reports the setting; the item search's `low_stock_level` is
   absent for an item with no level while the setting is 0, so the sale screen says only Out of stock, at zero or below,
   which is where the stock lists count such an item low.
7. **A whole number in the request.** `PUT` reads `low_stock_level` only as a JSON whole number (`CapabilitiesController`
   `WholeNumber`): 2.5 or "4" is not coerced but refused with the same 422 `validation_failed` on `low_stock_level` as a number
   out of range.
4. **Where it does not apply.** The low stock push and the Stock health reorder list judge by an item's own level and by its pace
   (ADR-057), never by a fixed number, and stay as they are.
5. **On Retail settings.** A Low stock card, "Count an item as low at", with the words "Count an item as low when this many or
   fewer are left. An item's own level comes first." The help tip of an item's level says an empty level uses this number.
6. **No bulk action** to set a level on every item that has none: not in this change.

## Consequences

**Better:**
- A business of slow movers sets 2 once, and new items follow it.
- The stock lists, Home, the dashboard and the sale screen read one setting, and `RetailSaleStockWarningIT` proves they agree.

**Worse:**
- Every read of a low stock figure now also reads the settings group, the one settings row of the business.

**Watch for:**
- An owner who sets 0 and then wonders why Low stock holds only items with their own level and those out of stock: that is the
  rule, and the dashboard tile says so ("at their minimum, or out of stock without one").
- A phone's offline copy of the products keeps the level it last read: after the owner changes the setting, the sale screen of
  a phone that is offline says Only N left by the old level until it next reads the products online.
- A request for a different number per shop or per category: that is an item level or a new decision, not a second setting.
