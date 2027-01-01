// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepSteps } from '../areas/staff/retail/reports-open';
import { RETAIL_ROUTES, meWithEverything, openRoute } from '../test-utils/retail-route';
import { testOffline } from './test-kit';

// Issue #1864: with no internet no page stays on Loading. Every retail and agent banking page is opened, on the days and on By shop, with no network on a phone that has nothing kept: a page that waits for a
// read says in plain words that there is no internet and that this is not on the phone. A new route is in this test by itself.

vi.setConfig({ testTimeout: 30_000 });

/** It waits for nothing with no internet: the kinds of shop are in the app, and what the shop has is looked up when Add these is pressed. */
const NO_WAIT = '/staff/retail/catalogue/set-up';

/** Every dated report whose last tap of By shop is kept on the phone (reports-open.ts). */
const STEP_REPORTS = ['sales', 'credit', 'restocks', 'usage', 'cashSummary', 'advances', 'expenses', 'expensesReport', 'savings', 'bankings', 'withdrawals', 'repayments'];

const SAYS =/no internet|not (saved )?on this phone|you are offline|needs the internet|when you are (back )?online|when the phone is back online/i;

beforeEach(() => {
  window.scrollTo = vi.fn();
  localStorage.clear();
  localStorage.setItem('bms.entry-location', 'no');
  sessionStorage.clear();
  onlineManager.setOnline(false);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe('a retail page with no internet and nothing kept on the phone', () => {
  it('has the pages to check', () => expect(RETAIL_ROUTES.length).toBeGreaterThan(80));

  // On the days, and on the steps (By shop, or By year for one shop) that the person last tapped on this phone (issue #1873).
  it.each(RETAIL_ROUTES.flatMap((path) => (['admin', 'sales'] as const).flatMap((role) => [{ path, role, view: 'days' }, { path, role, view: 'steps' }])))('$path ($role, $view): never Loading, and says that there is no internet', async ({ path, role, view }) => {
    const me = meWithEverything(role);
    if (view === 'steps') STEP_REPORTS.forEach((name) => keepSteps(me, name, true));
    const { client } = await openRoute(path, { me, offline: testOffline(me, { online: false }) });
    expect([...document.querySelectorAll('.loading, .skeleton-list, .skeleton-rows, .skeleton, [aria-busy="true"]')].map((e) => e.textContent)).toEqual([]);
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\bLoading\b/);
    // One notice about the internet on a page, never two (issue #1864).
    expect(text.match(/no internet|you are offline/gi)?.length ?? 0, text).toBeLessThanOrEqual(1);
    const waits = client.getQueryCache().findAll({ type: 'active' }).filter((q) => q.state.data === undefined && q.state.fetchStatus === 'paused');
    // A page that is not for this person says so, whatever it would have read.
    if (waits.length > 0 && path !== NO_WAIT && !/You do not have access/.test(text)) expect(text, waits.map((q) => JSON.stringify(q.queryKey)).join(' ')).toMatch(SAYS);
  });
});
