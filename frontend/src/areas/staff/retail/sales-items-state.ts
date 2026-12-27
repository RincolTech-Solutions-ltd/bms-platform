import type { SalesSummaryGroup } from '../../../api/retail';
import { showQty } from './maths';
import { money } from './ui';

// All sales, All items (issue #1616): every item sold in the days chosen as one row, its quantity, amount and profit summed by the
// server over every sale (GET /retail/sales/summary, group_by=item). Nothing here adds up rows: the big amount is the server's
// total of the same filters, the one the day by day view shows.

/** "12 sold", "3.5 sold": base units, as the server counts them. */
export const soldWords = (g: SalesSummaryGroup): string => `${showQty(g.quantity ?? '0')} sold`;

/**
 * The one muted line of an item's row: the quantity, then the figure the amount on the right is not. With Sales on the right
 * that is the profit, if the server sent it; with Profit on the right, the money taken.
 */
export function itemMeta(g: SalesSummaryGroup, profitView: boolean): string {
  if (profitView) return `${soldWords(g)} for ${money(g.total_minor ?? 0)}`;
  return g.profit_minor === undefined ? soldWords(g) : `${soldWords(g)}, profit ${money(g.profit_minor)}`;
}

/** The amount on the right of an item's row; a profit the server did not send is not shown, never the sales in its place. */
export const itemAmount = (g: SalesSummaryGroup, profitView: boolean): number | undefined => (profitView ? g.profit_minor : (g.total_minor ?? 0));
