import { describe, expect, it } from 'vitest';
import type { Sale } from '../../../api/retail';
import { AMOUNTS_OPEN_UP_TO, NO_FIGURE, amountGroups, amountMeta, amountOf, amountTitle, amountsStartOpen } from './sales-amount-groups';

// Group by amount on All sales (issue #983): the loaded sales grouped by the value of their sale amount (cash view) or their profit
// (profit view), smallest first, each group with its count and total from the figures each sale already carries. Fabricated amounts.

const sale = (id: string, total: number | undefined, profit?: number, over: Partial<Sale> = {}): Sale => ({ id, total_minor: total, profit_minor: profit, status: 'completed', ...over });

describe('amountGroups', () => {
  const sales = [sale('a', 50_000, 10_000), sale('b', 10_000, 2_000), sale('c', 50_000, 2_000), sale('d', 125_000), sale('e', 10_000, 10_000)];

  it('groups by the sale amount in the cash view, smallest first, with count and total', () => {
    const groups = amountGroups(sales, 'cash');
    expect(groups.map((g) => [g.key, g.count, g.totalMinor, g.sales.map((s) => s.id)])).toEqual([
      ['10000', 2, 20_000, ['b', 'e']],
      ['50000', 2, 100_000, ['a', 'c']],
      ['125000', 1, 125_000, ['d']],
    ]);
  });

  it('groups by the profit in the profit view, the sales with no profit figure last', () => {
    const groups = amountGroups(sales, 'profit');
    expect(groups.map((g) => [g.key, g.minor, g.count, g.totalMinor, g.sales.map((s) => s.id)])).toEqual([
      ['2000', 2_000, 2, 4_000, ['b', 'c']],
      ['10000', 10_000, 2, 20_000, ['a', 'e']],
      [NO_FIGURE, undefined, 1, 0, ['d']],
    ]);
  });

  it('orders by value, not by the words: a loss first, then 9,000 before 10,000', () => {
    const groups = amountGroups([sale('x', 10_000, 10_000), sale('y', 9_000, 9_000), sale('z', 1_000, -500)], 'profit');
    expect(groups.map((g) => g.minor)).toEqual([-500, 9_000, 10_000]);
  });

  it('lists a deleted sale in its group without counting it', () => {
    const [g] = amountGroups([sale('a', 20_000), sale('b', 20_000, undefined, { status: 'voided' })], 'cash');
    expect(g).toMatchObject({ count: 1, totalMinor: 20_000, deleted: 1 });
    expect(g?.sales).toHaveLength(2);
    expect(amountMeta(g ?? { count: 0, deleted: 0 })).toBe('1 sale, 1 deleted, not counted');
  });

  it('reads a sale with no total as UGX 0 in the cash view, as the list card does', () => {
    expect(amountOf(sale('a', undefined), 'cash')).toBe(0);
    expect(amountOf(sale('a', 5_000), 'profit')).toBeUndefined();
  });

  it('holds thousands of sales and distinct amounts in one pass', () => {
    const many = Array.from({ length: 5_000 }, (_, i) => sale(String(i), (i % 2_000) * 1_000));
    const started = performance.now();
    const groups = amountGroups(many, 'cash');
    // A loose bound against a slow runner (review of #985): it catches a pass gone quadratic, not a busy machine.
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(groups).toHaveLength(2_000);
    expect(groups[0]?.minor).toBe(0);
    expect(groups.at(-1)?.minor).toBe(1_999_000);
  });
});

describe('the words and the default', () => {
  it('titles a group as money in the UGX 125,000 style, with no dash for no figure', () => {
    expect(amountTitle({ minor: 125_000 })).toBe('UGX 125,000');
    expect(amountTitle({ minor: undefined })).toBe('No profit figure');
    expect(amountTitle({ minor: -500 }), 'a loss in words, never a minus sign').toBe('Loss UGX 500');
    expect(amountMeta({ count: 3, deleted: 0 })).toBe('3 sales');
  });

  it('starts open up to the limit of distinct amounts and closed past it', () => {
    expect(amountsStartOpen(AMOUNTS_OPEN_UP_TO)).toBe(true);
    expect(amountsStartOpen(AMOUNTS_OPEN_UP_TO + 1)).toBe(false);
  });
});
