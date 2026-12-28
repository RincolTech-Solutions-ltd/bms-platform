// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { saveLayout } from './layout-choice';
import { endMainEntry, openMainAddress, setAccessToken } from '../../auth/session';

// One address per shop on the real staff shell (issue #969, ADR-132 decision 7): StaffLayout in route.tsx sends an
// administrator who has not dismissed Business set-up to the checklist from the phone layout's start only when the main address
// has just opened it. A link to /staff/retail, and any later arrival there, opens the shop's pages. Fabricated people only.
//
// The shell takes the checklist once per page load (a module-level flag in route.tsx), so the cases that must not be redirected
// run first and the one that is redirected runs last. The shop's first item and first sale come before it (issue #1153).

const admin = {
  ...mockMe('owner'),
  permissions: [...mockMe('owner').permissions!, 'core.settings.manage'],
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as Me;

let person: Me = admin;
let settingsAnswer: () => Promise<unknown> = () => Promise.resolve({ data: { version: 1, setup_dismissed: false }, response: new Response() });
// Issue #1153 (ADR-180): the checklist waits for the shop's first item and first sale, so by default the shop has both.
const ITEM = { id: 'p1', code: 'TST-0001', description: 'Test item 01', sell_minor: 1000, active: true, version: 1 };
const SALE = { id: 's1', status: 'completed', total_minor: 1000 };
let products: unknown[] = [ITEM];
let sales: unknown[] = [SALE];

function phoneWidth() {
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
}

function start(entry: string) {
  setAccessToken('fabricated-access-token');
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/me') return Promise.resolve({ data: person, response: new Response() });
    if (path === '/api/v1/settings') return settingsAnswer();
    if (path === '/api/v1/retail/products') return Promise.resolve({ data: { items: products }, response: new Response() });
    if (path === '/api/v1/retail/sales') return Promise.resolve({ data: { items: sales }, response: new Response() });
    return new Promise(() => undefined);
  }) as never);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [entry] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const settingsRead = () => waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/settings'), { timeout: 5000 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  window.scrollTo = vi.fn();
  window.localStorage.clear();
  settingsAnswer = () => Promise.resolve({ data: { version: 1, setup_dismissed: false }, response: new Response() });
  person = admin;
  products = [ITEM];
  sales = [SALE];
  // The first step's reads wait for the network like any query (the offline support's ping of /healthz); the test's network is up.
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('ok')));
  onlineManager.setOnline(true);
  phoneWidth();
  // Retail is the first page only of a person who chose it on this device (issue #1511, ADR-236).
  saveLayout(admin.user_id, 'phone');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setAccessToken(null);
  endMainEntry();
});

describe('the Business set-up checklist and the phone layout (#969)', () => {
  it('opens Home on a phone for a person who made no choice', async () => {
    window.localStorage.clear();
    settingsAnswer = () => Promise.resolve({ data: { version: 1, setup_dismissed: true }, response: new Response() });
    await openMainAddress(async () => undefined);
    const router = start('/staff');
    await settingsRead();
    await settle();
    expect(router.state.location.pathname).toBe('/staff');
  }, 20_000);

  it('leaves a link to /staff/retail on the shop pages for an administrator who has not dismissed set-up', async () => {
    const router = start('/staff/retail');
    await settingsRead();
    await settle();
    expect(router.state.location.pathname).toBe('/staff/retail');
  }, 20_000);

  // Issue #1623: a new person's first page is often not Home; what the app has that day is no news to them later.
  it.each([
    ['a new person', {}, 'first'],
    ['a person who used the app before', admin.tours, null],
  ])('notes the first visit of %s on whatever page it is', async (_, tours, mark) => {
    person = { ...admin, tours } as Me;
    start('/staff/retail');
    await settingsRead();
    await settle();
    expect(window.localStorage.getItem(`bms.whatsNew.${admin.user_id}`)).toBe(mark);
  }, 20_000);

  it('leaves a later arrival at /staff/retail on the shop pages when the settings come after the main address opened it', async () => {
    let answer: (value: unknown) => void = () => undefined;
    settingsAnswer = () => new Promise((resolve) => (answer = resolve));
    await openMainAddress(async () => undefined);
    const router = start('/staff');
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/retail'), { timeout: 5000 });
    // The person moves on and comes back by the menu before the settings arrive.
    await router.navigate({ to: '/staff' });
    await router.navigate({ to: '/staff/retail' });
    await settingsRead();
    answer({ data: { version: 1, setup_dismissed: false }, response: new Response() });
    await settle();
    expect(router.state.location.pathname).toBe('/staff/retail');
  }, 20_000);

  // Issue #1153 (ADR-180): a new shop's owner stays on the shop's pages, where Add your first item, then Record your first sale, is
  // the one next step; the checklist waits for the first sale.
  it.each([
    ['no item yet', [], []],
    ['an item and no sale yet', [ITEM], []],
  ])('leaves a new shop with %s on the shop pages when the main address opens them', async (_, items, sold) => {
    products = items;
    sales = sold;
    await openMainAddress(async () => undefined);
    const router = start('/staff');
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/retail'), { timeout: 5000 });
    await settingsRead();
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/retail/products', expect.anything()), { timeout: 5000 });
    await settle();
    expect(router.state.location.pathname).toBe('/staff/retail');
  }, 20_000);

  it('takes the administrator to the checklist when the main address opens the phone layout on a phone', async () => {
    await openMainAddress(async () => undefined);
    const router = start('/staff');
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/setup'), { timeout: 5000 });
  }, 20_000);
});
