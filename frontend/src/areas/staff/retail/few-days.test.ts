import { describe, expect, it } from 'vitest';
import { ALL_KEY } from './drill-path';
import { fitPath, levelsFor, pathInOrder, spanOf, withinAMonth } from './few-days';
import { CASH_ORDER, EXPENSE_ORDER, PURCHASE_ORDER, REPAYMENT_ORDER, STOCK_ORDER, USAGE_ORDER } from './list-chain-state';
import { DEFAULT_CHAIN, type ChainLevel } from './sales-chain-state';

// Issue #1837: few days are the days themselves, with no year and month steps over them.

const open = (...steps: [string, string][]) => {
  const path = new Map<string, string>();
  let parent = '';
  for (const [step, label] of steps) path.set((parent = `${parent}/${step}`), label);
  return path;
};
const week = { from: '2026-12-26', to: '2027-01-01' };
const wide = { from: '2026-11-01', to: '2027-01-01' };
const newYear = { from: '2027-01-01', to: '2027-01-01' };

describe('how long the chosen days are', () => {
  it.each([
    ['2027-01-01', '2027-01-01', 'one'],
    ['2026-12-31', '2027-01-01', 'few'],
    ['2026-12-26', '2027-01-01', 'few'],
    ['2026-12-01', '2026-12-31', 'few'],
    ['2026-12-02', '2027-01-01', 'few'],
    ['2026-12-01', '2027-01-01', 'long'],
    ['2028-02-01', '2028-03-02', 'few'],
    ['2028-02-01', '2028-03-03', 'long'],
    ['', '2027-01-01', 'long'],
    ['2027-01-01', '', 'long'],
    ['2027-01-02', '2027-01-01', 'long'],
  ])('%s to %s is %s', (from, to, span) => {
    expect(spanOf({ from, to })).toBe(span);
    expect(withinAMonth(from, to)).toBe(span !== 'long');
  });
});

describe('the levels drawn', () => {
  it.each<[string, readonly string[], string[]]>([
    ['the cash lists', CASH_ORDER, ['branch', 'day']],
    ['expenses', EXPENSE_ORDER, ['branch', 'day', 'category']],
    ['repayments', REPAYMENT_ORDER, ['person', 'day']],
    ['past purchases', PURCHASE_ORDER, ['branch', 'day', 'supplier', 'category', 'item']],
    ['past usage', USAGE_ORDER, ['branch', 'day', 'category', 'item']],
    ['all sales', DEFAULT_CHAIN, ['branch', 'day', 'seller', 'category', 'item']],
    ['by salesperson', ['seller', 'branch', 'year', 'month', 'day', 'item'], ['seller', 'branch', 'day', 'item']],
    ['by item', ['item', 'year', 'month', 'day'], ['item', 'day']],
    ['an order with no day', ['year', 'seller'], ['day', 'seller']],
    ['an order with no time', STOCK_ORDER, [...STOCK_ORDER]],
  ])('%s: the days where the year stood', (_, chain, few) => {
    expect(levelsFor(chain, 'few')).toEqual(few);
    expect(levelsFor(chain, 'long')).toEqual(chain);
    expect(levelsFor(chain, 'one')).toEqual(few.filter((l) => l !== 'day'));
  });
});

describe('a place written for other days', () => {
  const chain = DEFAULT_CHAIN as readonly ChainLevel[];
  const shop: [string, string] = ['branch:b1', 'Test Branch'];
  const year: [string, string] = ['year:2026', '2026'];
  const month: [string, string] = ['month:2026-12', 'December 2026'];
  const seller: [string, string] = ['seller:u1', 'Test Seller'];
  const day: [string, string] = ['day:2026-12-30', 'Wed 30 Dec 2026'];

  it('an opened year and month are the list of the days', () => {
    expect(fitPath(open(shop, year), chain, week)).toEqual(open(shop));
    expect(fitPath(open(shop, year, month), chain, week)).toEqual(open(shop));
    expect(fitPath(open(shop, [`year:${ALL_KEY}`, 'All years'], [`month:${ALL_KEY}`, 'All months']), chain, week)).toEqual(open(shop));
  });

  it('an opened day is that day, with what was chosen with it', () => {
    expect(fitPath(open(shop, year, month, seller, day), chain, week)).toEqual(open(shop, day, seller));
  });

  it('a person opened with no day is that person over all the days', () => {
    expect(fitPath(open(shop, year, month, seller), chain, week)).toEqual(open(shop, [`day:${ALL_KEY}`, 'All days'], seller));
  });

  it('a period with none of the days is closed, with everything in it', () => {
    expect(fitPath(open(shop, year, ['month:2026-09', 'September 2026'], seller), chain, week)).toEqual(open(shop));
    expect(fitPath(open(shop, ['day:2026-12-02', 'Wed 2 Dec 2026'], seller), chain, week)).toEqual(open(shop));
  });

  it('longer days again: the year and the month come back from the day', () => {
    expect(fitPath(open(shop, day, seller), chain, wide)).toEqual(open(shop, year, month, seller, day));
    expect(fitPath(open(shop, day), chain, wide)).toEqual(open(shop, year, month, [`seller:${ALL_KEY}`, 'All salespeople'], day));
    expect(fitPath(open(['day:2026-12-30', 'x'], shop), ['year', 'month', 'branch'], wide)).toEqual(open(year, month, shop));
  });

  it('one day has no step for it, and gives one back', () => {
    expect(fitPath(open(shop, ['day:2027-01-01', 'Friday 1 Jan'], seller), chain, newYear)).toEqual(open(shop, seller));
    expect(fitPath(open(shop, seller), chain, week)).toEqual(open(shop, [`day:${ALL_KEY}`, 'All days'], seller));
  });

  it('leaves a place that fits, and one of another order, as they are', () => {
    const fits = open(shop, day);
    expect(fitPath(fits, chain, week)).toBe(fits);
    const other = open(['category:c1', 'Test Category']);
    expect(fitPath(other, chain, week)).toBe(other);
    expect(pathInOrder(other, chain)).toBe(false);
    expect(pathInOrder(fits, chain)).toBe(true);
    expect(pathInOrder(open(shop, year), chain)).toBe(true);
  });
});
