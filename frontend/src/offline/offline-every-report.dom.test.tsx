// @vitest-environment jsdom
import { QueryClient, onlineManager } from '@tanstack/react-query';
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accessOf, forgetInMemory, keepReads, keptForReading, restore } from './read-cache';
import { memoryStore, scopeOf } from './store';
import { testOffline } from './test-kit';

// Issue #1864: every money and stock report that a shop uses opens with no internet on the figures last seen on the phone, and says from when they are. Each is
// opened online, kept as the app keeps it, and opened again as after a start of the app with no network. Every name and figure is of the made-up retail mock.

vi.setConfig({ testTimeout: 30_000 });
vi.hoisted(() => vi.stubEnv('VITE_RETAIL_MOCK', '1'));
const { meWithEverything, openRoute, settle } = await import('../test-utils/retail-route');
const { retailAnalytics } = await import('../api/retail-analytics');

const SUPPLIER = '00000000-0000-4000-8000-00000000c001';
/** The pages, each with a record of the mock where its address has one. */
const PAGES: { path: string; record?: string }[] = [
  '/staff/retail/savings', '/staff/retail/expenses', '/staff/retail/expenses-report', '/staff/retail/banking', '/staff/retail/banking-report', '/staff/retail/withdrawals',
  '/staff/retail/advances', '/staff/retail/cash-summary', '/staff/retail/close-day', '/staff/retail/evaluation', '/staff/retail/evaluation/items',
  '/staff/retail/profit', '/staff/retail/sales', '/staff/retail/credit-sales', 
  '/staff/retail/accounts', 
  '/staff/retail/stock', '/staff/retail/prices-and-stock', '/staff/retail/stock-by-location', '/staff/retail/in-transit', '/staff/retail/transfers',
  '/staff/retail/usage-history', '/staff/retail/restocks', '/staff/retail/supplier-payables', '/staff/retail/supplier-payments',
  
].map((path) => ({ path }) as { path: string; record?: string }).concat([{ path: '/staff/retail/suppliers/$supplierId/statement', record: SUPPLIER }]);

/** The reports that the mock has no figures for: each read they ask for is one that the phone keeps. */
const ASKS = [
  '/staff/retail/cash-summary/why',
  '/staff/retail/evening-report',
  '/staff/retail/margins',
  '/staff/retail/sales-analysis',
  '/staff/retail/credit-sales/late',
  '/staff/retail/customer-ageing',
  '/staff/retail/returns',
  '/staff/retail/orders-report',
  '/staff/retail/controls',
  '/staff/retail/stock-health',
  '/staff/retail/reorder',
  '/staff/retail/supplier-bills',
  '/staff/retail/supplier-credits',
  '/staff/retail/landed-costs',
  '/staff/retail/goods-received',
];

/** The mock has no stock value of the shops, so this is the server's answer; the figures are made up. */
const figures = {
  period: { sales_minor: 900_000, profit_minor: 200_000 },
  today: { sales_minor: 30_000, profit_minor: 10_000 },
  stock: { at_cost_minor: 2_000_000, at_price_minor: 3_300_000, expected_profit_minor: 1_300_000, over_cost_bp: 6_500 },
  run_rate: { sales_minor: 0, profit_minor: 0, avg_daily_sales_minor: 30_000, avg_daily_profit_minor: 10_000, days_of_stock_capped: false },
};
const evaluation = { from: '2026-12-01', to: '2026-12-16', currency: 'UGX', top: 1, run_rate_days: 30, note: 'An estimate.', total: figures, branches: [{ branch_id: 'shop-a', ...figures }] };
vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(evaluation as never);
// Its other parts, empty answers of the server's shape: the mock has none, so they would never be seen online.
vi.spyOn(retailAnalytics, 'profitDrill').mockResolvedValue({ currency: 'UGX', group: 'year', periods: [] } as never);
vi.spyOn(retailAnalytics, 'itemByShop').mockResolvedValue({ currency: 'UGX', from: '2026-12-01', to: '2026-12-16', top: 50, branches: [], by_product_branch: [], shop_totals: [], items_total: 0, profit_visible: true, stock_visible: true } as never);

const me = meWithEverything('admin');
const SCOPE = scopeOf('shop-one.example.test', me.user_id ?? '');
const online = (on: boolean) => {
  onlineManager.setOnline(on);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on);
};
/** Every amount on the page, in its order. */
const amounts = () => (document.body.textContent ?? '').match(/UGX\s-?[\d,]+/g) ?? [];

beforeEach(() => {
  window.scrollTo = vi.fn();
  localStorage.clear();
  localStorage.setItem('bms.entry-location', 'no');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

describe('a report opened with internet, and again without', () => {
  it.each(PAGES)('$path: the same figures, and from when they are', async ({ path, record }) => {
    const store = memoryStore();
    online(true);
    const first = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    await openRoute(path, { me, client: first, offline: testOffline(me), record });
    await waitFor(() => expect(first.isFetching()).toBe(0), { timeout: 10_000 });
    await settle(60);
    await keeper.settled();
    const seen = amounts();
    const asked = first.getQueryCache().findAll({ type: 'active' }).filter((q) => q.state.data !== undefined).length;
    expect(asked).toBeGreaterThan(0);
    cleanup();
    keeper.stop();
    forgetInMemory(first);

    online(false);
    const next = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    restore(next, await store.readCache(SCOPE), Date.now(), accessOf(me));
    await openRoute(path, { me, client: next, offline: testOffline(me, { online: false }), record });
    expect(document.querySelector('.loading, .skeleton-list')).toBeNull();
    expect(document.body.textContent).not.toMatch(/not (saved )?on this phone/i);
    expect(document.body.textContent?.match(/no internet|you are offline/gi)).toHaveLength(1);
    expect(amounts()).toEqual(seen);
    expect(document.querySelector('[data-testid="saved-report"]')?.textContent).toMatch(/^Saved at \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}, you are offline\./);
  });
});

describe('a report the mock has no figures for', () => {
  it.each(ASKS)('%s: what it asks for is kept on the phone', async (path) => {
    online(true);
    // Why does cash differ is always opened for a shop, from the cash book.
    const search = path.endsWith('/why') ? `?branch=${me.branches?.[0]?.id ?? ''}` : '';
    const { client } = await openRoute(path, { me, offline: testOffline(me), search });
    const asked = client.getQueryCache().findAll({ type: 'active', queryKey: ['retail'] }).map((q) => q.queryKey);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((key) => !keptForReading(key))).toEqual([]);
  });
});
