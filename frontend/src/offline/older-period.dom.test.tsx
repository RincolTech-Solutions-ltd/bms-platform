// @vitest-environment jsdom
import { QueryClient, hashKey, onlineManager } from '@tanstack/react-query';
import { act, cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accessOf, forgetInMemory, keepReads, restore, type ReadCache } from './read-cache';
import { UNREACHED_MS } from './older-period';
import { memoryStore, scopeOf } from './store';
import { testOffline } from './test-kit';

// Issue #1864, ADR-261 decision 7: "This month" opened on an earlier day is another period today. With no internet the page shows the older days
// kept, says those days and when they were saved at the top, never as today's, and goes back to This month once online. Figures are made up.

vi.setConfig({ testTimeout: 30_000 });
vi.hoisted(() => vi.stubEnv('VITE_RETAIL_MOCK', '1'));
const { meWithEverything, openRoute, settle } = await import('../test-utils/retail-route');
const { retailAnalytics } = await import('../api/retail-analytics');
const { businessToday } = await import('../api/retail');
const { presetRange } = await import('../app/ui/PeriodPicker');

const figures = {
  period: { sales_minor: 900_000, profit_minor: 200_000 },
  today: { sales_minor: 30_000, profit_minor: 10_000 },
  stock: { at_cost_minor: 2_000_000, at_price_minor: 3_300_000, expected_profit_minor: 1_300_000, over_cost_bp: 6_500 },
  run_rate: { sales_minor: 0, profit_minor: 0, avg_daily_sales_minor: 30_000, avg_daily_profit_minor: 10_000, days_of_stock_capped: false },
};
vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue({ from: '2026-11-01', to: '2026-11-30', currency: 'UGX', top: 1, run_rate_days: 30, note: 'An estimate.', total: figures, branches: [{ branch_id: 'shop-a', ...figures }] } as never);
vi.spyOn(retailAnalytics, 'profitDrill').mockResolvedValue({ currency: 'UGX', group: 'year', periods: [] } as never);
vi.spyOn(retailAnalytics, 'itemByShop').mockResolvedValue({ currency: 'UGX', top: 50, branches: [], by_product_branch: [], shop_totals: [], items_total: 0, profit_visible: true, stock_visible: true } as never);

const me = meWithEverything('admin');
const SCOPE = scopeOf('shop-one.example.test', me.user_id ?? '');
const online = (on: boolean) => {
  onlineManager.setOnline(on);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on);
};
const amounts = () => (document.body.textContent ?? '').match(/UGX\s-?[\d,]+/g) ?? [];

/** The kept copy as if read for 1 to 30 Nov: in each key the chosen days, first and then last, become those. */
function asNovember(cache: ReadCache, from: string, to: string): ReadCache {
  return {
    ...cache,
    entries: cache.entries.map((e) => {
      let n = 0;
      const queryKey = e.queryKey.map((p) => {
        if (p !== from && p !== to) return p;
        const first = from === to ? n++ % 2 === 0 : p === from;
        return first ? '2026-11-01' : '2026-11-30';
      });
      return { ...e, queryKey, queryHash: hashKey(queryKey) };
    }),
  };
}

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

it('What my stock is worth: the older days kept, said at the top, and This month again once online', async () => {
  const store = memoryStore();
  online(true);
  const first = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
  await openRoute('/staff/retail/evaluation', { me, client: first, offline: testOffline(me) });
  await waitFor(() => expect(first.isFetching()).toBe(0), { timeout: 10_000 });
  await settle(60);
  await keeper.settled();
  const seen = amounts();
  const { from, to } = presetRange('month', businessToday());
  cleanup();
  keeper.stop();
  forgetInMemory(first);

  online(false);
  const next = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  restore(next, asNovember((await store.readCache(SCOPE))!, from, to), Date.now(), accessOf(me));
  const offline = testOffline(me, { online: false })!;
  await openRoute('/staff/retail/evaluation', { me, client: next, offline });
  await settle(60);
  expect(document.querySelector('[data-testid="nothing-here"], [data-testid="nothing-saved"], .loading, .skeleton-list')).toBeNull();
  expect(amounts()).toEqual(seen);
  expect(document.querySelector('[data-testid="saved-report"]')?.textContent).toMatch(
    /^Saved at \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}, you are offline\. This shows 1 Nov to 30 Nov 2026 as it was then, not this month, which is not on this phone\.$/,
  );
  // The page says once that it is offline.
  expect((document.body.textContent ?? '').match(/offline|no internet/gi)).toHaveLength(1);
  // The days button says the days shown, not the choice.
  expect(document.querySelector('.rh-days')?.textContent).not.toMatch(/This month/);

  online(true);
  await act(async () => {
    offline.connectivity.set(true);
    window.dispatchEvent(new Event('online'));
  });
  await settle(60);
  expect(document.querySelector('.rh-days')?.textContent).toMatch(/This month/);
  expect(document.querySelector('[data-testid="saved-report"]')).toBeNull();
});

it('one request cut off while the phone has internet moves nothing; older days stand in only once the server stays out of reach', async () => {
  const store = memoryStore();
  online(true);
  const first = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
  await openRoute('/staff/retail/evaluation', { me, client: first, offline: testOffline(me) });
  await waitFor(() => expect(first.isFetching()).toBe(0), { timeout: 10_000 });
  await settle(60);
  await keeper.settled();
  const { from, to } = presetRange('month', businessToday());
  cleanup();
  keeper.stop();
  forgetInMemory(first);

  // The app loads again for a new version: its requests end with no answer, and the phone is online all the while.
  const next = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  restore(next, asNovember((await store.readCache(SCOPE))!, from, to), Date.now(), accessOf(me));
  vi.spyOn(retailAnalytics, 'evaluation').mockRejectedValue(new TypeError('Load failed'));
  vi.spyOn(retailAnalytics, 'profitDrill').mockRejectedValue(new TypeError('Load failed'));
  vi.spyOn(retailAnalytics, 'itemByShop').mockRejectedValue(new TypeError('Load failed'));
  await openRoute('/staff/retail/evaluation', { me, client: next, offline: testOffline(me, { online: false })! });
  await settle(60);
  expect(document.querySelector('.rh-days')?.textContent).toMatch(/This month/);
  await act(() => new Promise((r) => setTimeout(r, UNREACHED_MS + 200)));
  await settle(60);
  expect(document.querySelector('.rh-days')?.textContent).not.toMatch(/This month/);
});
