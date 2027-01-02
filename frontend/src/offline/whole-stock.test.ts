import { describe, expect, it } from 'vitest';
import type { AllBranchesStock, StockRow } from '../api/retail';
import { saysMore, searchedStock, stockAsk, unfilteredKey, type StockAsk } from './stock-lists';
import { madeFrom, rowOf, wholeShop, withNewer } from './whole-stock';

// Issue #1391 (ADR-262): the rules by which every stock list is made from one. Every name and amount is made up.

const [A, B] = ['shop-a', 'shop-b'];
const whole = {
  branches: [{ id: A, code: 'A', name: 'Test Shop A' }, { id: B, code: 'B', name: 'Test Shop B' }], closed_branches: 0,
  items: [
    { product_id: 'p1', code: 'ONE', description: 'Blue sample', category_id: 'c1', category: 'First', sell_minor: 100, cost_minor: 60, total_qty: '5.000', negative: false, balances: [{ branch_id: A, qty: '2.000', negative: false }, { branch_id: B, qty: '3.000', negative: false }] },
    { product_id: 'p2', code: 'TWO', description: 'Green sample', category_id: 'c2', category: 'Second', sell_minor: 200, cost_minor: 90, total_qty: '3.000', negative: true, balances: [{ branch_id: A, qty: '4.000', negative: false }, { branch_id: B, qty: '-1.000', negative: true }] },
  ],
} as unknown as AllBranchesStock;
const ask = (over: Partial<StockAsk> = {}): StockAsk => ({ branchId: null, query: '', categoryId: '', negativeOnly: false, level: '', includeClosed: false, includeInactive: false, ...over });
const both = { module_capabilities: { retail: [] as string[] }, branches: [{ id: A }, { id: B }] } as never;
const made = (over: Partial<StockAsk>, me = both, before?: unknown) => madeFrom(whole, ask(over), me, before) as StockRow[];

describe('which list a key asks for', () => {
  it('reads the keys of the two stock pages, and leaves every other read alone', () => {
    expect(stockAsk(unfilteredKey(null))).toEqual(ask());
    expect(stockAsk(unfilteredKey(A))).toEqual(ask({ branchId: A }));
    for (const key of [['retail', 'stock', A, '', false], ['retail', 'stock', 'all-branches', 'item', 'p1'], ['retail', 'stock', 'summary', 'category', [], {}, {}], ['retail', 'sales', 1]]) expect(stockAsk(key)).toBeNull();
  });
  it('knows a searched list, grouped or not', () => {
    expect(searchedStock(['retail', 'stock', A, 'blue', '', false, '', false])).toBe(true);
    expect(searchedStock(['retail', 'stock', 'summary', 'category', [], { query: 'blue' }, {}])).toBe(true);
    expect(searchedStock(unfilteredKey(A))).toBe(false);
  });
});

describe('whose whole list', () => {
  const read = ['retail.stock.read'];
  it('is every shop, the one shop of a person who has one, and nothing for a person who may not read stock', () => {
    expect(wholeShop({ permissions: read, branches: [{ id: A }, { id: B }] } as never)).toBeNull();
    expect(wholeShop({ permissions: read, branches: [{ id: A }] } as never)).toBe(A);
    expect(wholeShop({ permissions: ['retail.sales.read'], branches: [{ id: A }] } as never)).toBeUndefined();
  });
});

describe('a list made from the whole one', () => {
  it('has a shop its own quantities, and the other shops under each item', () => {
    const rows = made({ branchId: B });
    expect(rows.map((r) => [r.code, r.qty, r.negative])).toEqual([['ONE', '3.000', false], ['TWO', '-1.000', true]]);
    expect(rows[0]!.shops?.map((s) => [s.branch_id, s.qty, s.here])).toEqual([[B, '3.000', true], [A, '2.000', false]]);
    expect(JSON.stringify(rows)).not.toContain('total_qty');
  });
  it('says nothing of other shops when the owner keeps their stock to themselves', () => {
    const rows = made({ branchId: B }, { module_capabilities: { retail: ['own_shop_stock_only'] }, branches: [{ id: B }, { id: A }] } as never);
    expect(rows.every((r) => r.shops === undefined)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(A);
  });
  it('carries no buying price that the whole list does not, and keeps the one the shop list had', () => {
    const noCost = { ...whole, items: whole.items.map(({ cost_minor: _c, ...r }) => r) } as AllBranchesStock;
    expect(JSON.stringify(madeFrom(noCost, ask({ branchId: A }), both))).not.toContain('cost_minor');
    const rows = madeFrom(noCost, ask({ branchId: A }), both, [{ product_id: 'p1', cost_minor: 55 }]) as StockRow[];
    expect(rows.map((r) => r.cost_minor)).toEqual([55, undefined]);
  });
  it('is narrowed by category, search and negative only', () => {
    expect(made({ branchId: A, categoryId: 'c2' }).map((r) => r.code)).toEqual(['TWO']);
    expect(made({ branchId: A, query: 'blue' }).map((r) => r.code)).toEqual(['ONE']);
    expect(made({ branchId: A, negativeOnly: true })).toEqual([]);
    expect(made({ branchId: B, negativeOnly: true }).map((r) => r.code)).toEqual(['TWO']);
    expect((madeFrom(whole, ask({ negativeOnly: true }), both) as AllBranchesStock).items.map((r) => r.code)).toEqual(['TWO']);
  });
  it('is not made for a shop the list does not speak of, for Low or Out, or for every shop from the list of one', () => {
    expect(made({ branchId: 'shop-c' })).toBeUndefined();
    expect(made({ branchId: A, level: 'low' })).toBeUndefined();
    expect(madeFrom(made({ branchId: A }), ask(), both)).toBeUndefined();
  });
});

describe('the newest figure', () => {
  const shop = (qty: string, over = {}) => [{ product_id: 'p1', code: 'ONE', sell_minor: 100, cost_minor: 70, qty, ...over }];
  it('of one shop goes into the whole list, with the total added up again and the average over all shops left as it is', () => {
    const next = withNewer(whole, A, shop('-7.000', { sell_minor: 120 })) as AllBranchesStock;
    expect(next.items[0]).toMatchObject({ total_qty: '-4.000', negative: true, sell_minor: 120, cost_minor: 60, balances: [{ branch_id: A, qty: '-7.000', negative: true }, { branch_id: B, qty: '3.000' }] });
    expect(next.items[1]).toBe(whole.items[1]);
    expect((rowOf(whole, 'p1') as { total_qty?: string }).total_qty).toBe('5.000');
  });
  it('that says the same changes nothing, nor does an item the list does not hold', () => {
    expect(withNewer(whole, A, shop('2'))).toBe(whole);
    expect(withNewer(whole, A, [{ product_id: 'p9', qty: '1.000' }])).toBe(whole);
  });
  it('keeps a shop list of its own only while it says more', () => {
    const at = ask({ branchId: A });
    expect(saysMore(at, shop('2.000'), whole, true)).toBe(false);
    expect(saysMore(at, shop('9.000'), whole, true)).toBe(true);
    expect(saysMore(at, shop('9.000'), whole, false)).toBe(false);
    expect(saysMore(ask({ branchId: A, includeInactive: true }), shop('2.000'), whole, false)).toBe(true);
    expect(saysMore(ask({ branchId: A, level: 'low' }), [], whole, false)).toBe(true);
    const noCost = { ...whole, items: whole.items.map(({ cost_minor: _c, ...r }) => r) } as AllBranchesStock;
    expect(saysMore(at, shop('2.000'), noCost, false)).toBe(true);
  });
});
