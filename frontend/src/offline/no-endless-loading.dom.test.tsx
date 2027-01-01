// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETAIL_ROUTES, meWithEverything, openRoute } from '../test-utils/retail-route';
import { testOffline } from './test-kit';

// Issue #1864: with no internet no page stays on Loading. Every retail page is opened with no network on a phone that has nothing kept: a page that waits for a
// read says in plain words that there is no internet and that this is not on the phone. A new route is in this test by itself.

vi.setConfig({ testTimeout: 30_000 });

/** It waits for nothing with no internet: the kinds of shop are in the app, and what the shop has is looked up when Add these is pressed. */
const NO_WAIT = '/staff/retail/catalogue/set-up';

const SAYS = /no internet|not (saved )?on this phone|you are offline|needs the internet|when you are (back )?online|when the phone is back online/i;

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

  it.each(RETAIL_ROUTES.flatMap((path) => [{ path, role: 'admin' as const }, { path, role: 'sales' as const }]))('$path ($role): never Loading, and says that there is no internet', async ({ path, role }) => {
    const me = meWithEverything(role);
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
