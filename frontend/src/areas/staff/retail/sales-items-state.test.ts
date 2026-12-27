import { describe, expect, it } from 'vitest';
import type { SalesSummaryGroup } from '../../../api/retail';
import { itemAmount, itemMeta, soldWords } from './sales-items-state';

// The words of an item's row in All items (issue #1616). Fabricated amounts.

const item = (over: Partial<SalesSummaryGroup> = {}): SalesSummaryGroup => ({ key: 'p1', label: 'Test Item One', sales_count: 3, quantity: '12.000', total_minor: 30_000, profit_minor: 3_000, ...over });

describe('an item row of All items (issue #1616)', () => {
  it('says the quantity without trailing zeros', () => {
    expect(soldWords(item())).toBe('12 sold');
    expect(soldWords(item({ quantity: '3.500' }))).toBe('3.5 sold');
    expect(soldWords(item({ quantity: undefined }))).toBe('0 sold');
  });

  it('shows the amount sold on the right and the profit beside the quantity', () => {
    expect(itemAmount(item(), false)).toBe(30_000);
    expect(itemMeta(item(), false)).toBe('12 sold, profit UGX 3,000');
  });

  it('shows the profit on the right in the Profit view and the amount sold beside the quantity', () => {
    expect(itemAmount(item(), true)).toBe(3_000);
    expect(itemMeta(item(), true)).toBe('12 sold for UGX 30,000');
  });

  it('never puts the sales in the place of a profit the server did not send', () => {
    const noProfit = item({ profit_minor: undefined });
    expect(itemAmount(noProfit, true)).toBeUndefined();
    expect(itemMeta(noProfit, false)).toBe('12 sold');
  });
});
