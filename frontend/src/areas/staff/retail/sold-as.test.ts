import { describe, expect, it } from 'vitest';
import type { Sale } from '../../../api/retail';
import { soldAsWord } from './sale-row';
import { soldAsRows } from './sold-as';

// Issue #1817: the small word on a sale, and when the page is split at all. Fabricated names.

const line = (list?: string) => ({ product_id: 'p1', qty: '1', ...(list ? { price: { source: 'list', price_list_id: `id-${list}`, price_list: list } } : { price: { source: 'retail' } }) });
const sale = (...lines: ReturnType<typeof line>[]) => ({ id: 's1', lines }) as Sale;

describe('soldAsWord', () => {
  it('names the price list, says part where the rest went at retail, and nothing for a retail sale', () => {
    expect(soldAsWord(sale(line('Wholesale'), line('Wholesale')))).toBe('Wholesale');
    expect(soldAsWord(sale(line('Wholesale'), line()))).toBe('part Wholesale');
    expect(soldAsWord(sale(line('Wholesale'), line('Test List')))).toBe('Wholesale and Test List');
    expect(soldAsWord(sale(line()))).toBe('');
    expect(soldAsWord({ id: 's2' } as Sale)).toBe('');
  });
});

describe('soldAsRows', () => {
  it('splits only where a completed sale used a price list, and leaves out a row with only deleted sales', () => {
    const retail = { key: 'retail', label: 'Retail', sales_count: 2, total_minor: 100 };
    const list = { key: 'l1', label: 'Wholesale', sales_count: 1, total_minor: 50 };
    expect(soldAsRows([retail, list])).toEqual([retail, list]);
    expect(soldAsRows([retail, { ...list, sales_count: 0 }])).toEqual([]);
    expect(soldAsRows([{ ...retail, sales_count: 0 }, list])).toEqual([list]);
    expect(soldAsRows([retail])).toEqual([]);
  });
});
