// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { endMainEntry, setAccessToken } from '../../../auth/session';

// The Name your shop step on the real staff shell (issue #1153 slice 3, ADR-182; the dev lead, 17 Dec 2026). A business as
// activation makes it (no item, and only its head office, still called Head Office) cannot skip naming its shop: every retail page,
// a deep link included, opens on the step in its place, and opens the page itself once the shop is named. Someone who may not manage
// branches sees one line asking the owner. Help and Settings stay open; a business with items never sees the step. Fabricated
// people and names only.

const HQ = { id: '00000000-0000-4000-8000-0000000000a1', code: 'HQ', name: 'Head Office', is_head_office: true, stocks_goods: true, sells_goods: true };
const TOURS_OFF: Me['tours'] = { 'tours-off': { status: 'dismissed', version: 1 } };
const base = mockMe('owner');
const owner: Me = {
  ...base,
  is_owner: true,
  permissions: [...(base.permissions ?? []), 'core.branches.read', 'core.branches.manage'],
  tours: TOURS_OFF,
  branches: [HQ],
  default_branch_id: HQ.id,
};
const seller: Me = { ...mockMe('sales'), tours: TOURS_OFF, branches: [HQ], default_branch_id: HQ.id };
const ITEM = { id: 'p1', code: 'TST-0001', description: 'Test item 01', sell_minor: 1000, active: true, version: 1 };

let me: Me = owner;
let products: unknown[] = [];
// A plan with room for one branch: the add is refused, as the server does.
let planFull = false;
// The profile read again still without the new shop (no answer, or late), as after the ten-second release.
let staleMe = false;
// What the server holds, for GET /branches.
let server: Record<string, unknown>[] = [];

function start(entry: string) {
  setAccessToken('fabricated-access-token');
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/me') return Promise.resolve({ data: me, response: new Response() });
    if (path === '/api/v1/settings') return Promise.resolve({ data: { version: 1, setup_dismissed: true }, response: new Response() });
    if (path === '/api/v1/retail/products') return Promise.resolve({ data: { items: products }, response: new Response() });
    if (path === '/api/v1/retail/sales') return Promise.resolve({ data: { items: [] }, response: new Response() });
    if (path === '/api/v1/retail/reports/valuation') return Promise.resolve({ data: { rows: [] }, response: new Response() });
    if (path === '/api/v1/branches') return Promise.resolve({ data: { items: server.map((b) => ({ ...b })) }, response: new Response() });
    return new Promise(() => undefined);
  }) as never);
  vi.spyOn(api, 'POST').mockImplementation(((path: string, init: { body: Record<string, unknown> }) => {
    if (path !== '/api/v1/branches') return new Promise(() => undefined);
    if (planFull) return Promise.resolve({ error: { code: 'plan_limit_reached', detail: 'No room.' }, response: new Response(null, { status: 422 }) });
    const shop = { id: '00000000-0000-4000-8000-0000000000b1', code: 'TESTSH', name: String(init.body.name), is_head_office: false, stocks_goods: true, sells_goods: true, version: 0 };
    server.push({ ...shop, status: 'active' });
    if (!staleMe) me = { ...me, branches: [...(me.branches ?? []), shop] };
    return Promise.resolve({ data: shop, response: new Response(null, { status: 201 }) });
  }) as never);
  vi.spyOn(api, 'PATCH').mockImplementation(((_: string, init: { body: Record<string, unknown> }) => {
    me = { ...me, branches: (me.branches ?? []).map((b) => (b.is_head_office ? { ...b, ...init.body } : b)) };
    server = server.map((b) => (b.is_head_office ? { ...b, ...init.body, version: 2 } : b));
    return Promise.resolve({ data: { ...HQ, ...init.body, version: 2 }, response: new Response() });
  }) as never);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [entry] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  window.scrollTo = vi.fn();
  window.localStorage.clear();
  me = owner;
  products = [];
  planFull = false;
  staleMe = false;
  server = [{ ...HQ, status: 'active', version: 1 }];
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('ok')));
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  onlineManager.setOnline(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setAccessToken(null);
  endMainEntry();
});

describe('a new business names its shop before any retail page', () => {
  it.each([
    ['Quick add', '/staff/retail/quick-add'],
    ['Sell', '/staff/retail/sale'],
    ['a deep link to Buy stock', '/staff/retail/restock?product=p9'],
    ['Items', '/staff/retail/catalogue/products'],
    ['Add many', '/staff/retail/catalogue/import'],
    ['Home', '/staff'],
    ['Retail', '/staff/retail'],
  ])('opens %s on the step, at the same address', async (_, entry) => {
    const router = start(entry);
    expect(await screen.findByRole('heading', { name: 'Name your shop' }, { timeout: 5000 })).toBeTruthy();
    expect(router.state.location.pathname).toBe(entry.split('?')[0]);
  }, 20_000);

  it('shows a seller one line asking the owner, and no form', async () => {
    me = seller;
    start('/staff/retail/sale');
    expect((await screen.findByTestId('shop-ask-owner', {}, { timeout: 5000 })).textContent).toBe('Ask the owner to set up the shop first.');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your shop has no name yet');
    expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  }, 20_000);

  it('leaves Help open', async () => {
    start('/staff/help');
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/retail/products', expect.anything()), { timeout: 5000 });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull();
  }, 20_000);

  it('never shows the step to a business with items, even with only Head Office', async () => {
    products = [ITEM];
    start('/staff/retail/quick-add');
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/retail/products', expect.anything()), { timeout: 5000 });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull();
  }, 20_000);

  it('never shows the step once the head office has been renamed into the shop', async () => {
    me = { ...owner, branches: [{ ...HQ, name: 'Test Shop Kawempe' }] };
    start('/staff/retail/quick-add');
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/retail/products', expect.anything()), { timeout: 5000 });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull();
  }, 20_000);

  it('opens the page asked for once the shop is named, with the new shop in use', async () => {
    const router = start('/staff/retail/quick-add');
    const box = (await screen.findByRole('textbox', { name: /What is your shop called\?/ }, { timeout: 5000 })) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Test Shop Kawempe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull(), { timeout: 5000 });
    expect(router.state.location.pathname).toBe('/staff/retail/quick-add');
    expect(api.POST).toHaveBeenCalledWith('/api/v1/branches', expect.objectContaining({ body: expect.objectContaining({ name: 'Test Shop Kawempe' }) }));
    // The new shop is the branch in use: the bar names it.
    await waitFor(() => expect(document.querySelector('.staff-bar-top .top-title')?.textContent).toContain('Test Shop Kawempe'), { timeout: 5000 });
  }, 20_000);

  it('on a plan with room for one branch, renames Head Office into the shop and opens the page asked for in it', async () => {
    planFull = true;
    const router = start('/staff/retail/sale');
    const box = (await screen.findByRole('textbox', { name: /What is your shop called\?/ }, { timeout: 5000 })) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Test Shop Kawempe' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Where is it?' }), { target: { value: 'Test Market' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull(), { timeout: 5000 });
    expect(router.state.location.pathname).toBe('/staff/retail/sale');
    expect(api.PATCH).toHaveBeenCalledWith(
      '/api/v1/branches/{branch_id}',
      expect.objectContaining({ body: { name: 'Test Shop Kawempe', location: 'Test Market', sells_goods: true, stocks_goods: true } }),
    );
    await waitFor(() => expect(document.querySelector('.staff-bar-top .top-title')?.textContent).toContain('Test Shop Kawempe'), { timeout: 5000 });
  }, 20_000);
});

describe('after the shop is saved (review of #1191, round 3)', () => {
  it('after the ten-second release with a profile that still lacks the shop, a second Save makes no second shop', async () => {
    staleMe = true;
    start('/staff/retail/quick-add');
    const box = (await screen.findByRole('textbox', { name: /What is your shop called\?/ }, { timeout: 5000 })) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Test Shop Kawempe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    expect((await screen.findByTestId('shop-opening', {}, { timeout: 5000 })).textContent).toBe('Opening your shop');
    // Ten seconds on, the profile still has only Head Office: the form is back, fresh.
    const again = (await screen.findByRole('textbox', { name: /What is your shop called\?/ }, { timeout: 12_000 })) as HTMLInputElement;
    fireEvent.change(again, { target: { value: 'Test Shop Kawempe' } });
    // This time the profile lists the shop.
    staleMe = false;
    me = { ...me, branches: [...(me.branches ?? []), server[1] as never] };
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull(), { timeout: 5000 });
    expect((api.POST as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(1);
    await waitFor(() => expect(document.querySelector('.staff-bar-top .top-title')?.textContent).toContain('Test Shop Kawempe'), { timeout: 5000 });
  }, 30_000);

  it('offline, says the shop is saved and opens it once back online', async () => {
    start('/staff/retail/quick-add');
    const box = (await screen.findByRole('textbox', { name: /What is your shop called\?/ }, { timeout: 5000 })) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Test Shop Kawempe' } });
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    expect((await screen.findByTestId('shop-opening', {}, { timeout: 5000 })).textContent).toBe('Saved. Your shop opens when you are back online.');
    onlineManager.setOnline(true);
    await waitFor(() => expect(screen.queryByTestId('shop-opening')).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(document.querySelector('.staff-bar-top .top-title')?.textContent).toContain('Test Shop Kawempe'), { timeout: 5000 });
  }, 20_000);
});

describe('businesses the step never holds (review of #1191)', () => {
  const unguarded = async (entry: string) => {
    start(entry);
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/me'), { timeout: 5000 });
    await settle();
    await settle();
    expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull();
    expect(screen.queryByTestId('shop-ask-owner')).toBeNull();
  };

  it.each(['/staff', '/staff/money', '/staff/insights'])('a lending business with one Head Office and no item: %s is never held', async (entry) => {
    me = { ...owner, modules: ['lending'], permissions: [...(owner.permissions ?? []), 'lending.members.read'] };
    await unguarded(entry);
  }, 20_000);

  it.each(['/staff', '/staff/retail', '/staff/retail/quick-add'])('a business with lending and retail, one Head Office and no item: %s is never held', async (entry) => {
    me = { ...owner, modules: ['lending', 'retail'] };
    await unguarded(entry);
    expect(api.GET).toHaveBeenCalledWith('/api/v1/retail/products', expect.anything());
  }, 20_000);

  it.each(['/staff/money', '/staff/insights'])('a new retail business keeps %s open', async (entry) => {
    start(entry);
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/retail/products', expect.anything()), { timeout: 5000 });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Name your shop' })).toBeNull();
  }, 20_000);
});
