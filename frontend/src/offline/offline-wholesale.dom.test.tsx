// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import type { Product } from '../api/retail';
import type { Catalogue } from './store';

// Wholesale with no network (issue #1613, ADR-243): the first wholesale price typed offline on Quick add makes the list on the phone, Sell
// takes the new price from it at once, and once online the item goes first. A price saved online is in the copy Sell uses at once, also when
// a copy read before it comes in after it. Every request fails unless a test says otherwise. Invented names and figures.

vi.setConfig({ testTimeout: 30000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  const useRouterState = ({ select }: { select: (state: unknown) => unknown }) => select({ location: { pathname: '/', search: {}, state: {} } });
  return { ...real, useNavigate: () => vi.fn(), useRouterState, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});
vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  const kept: Record<string, unknown> = {
    listCategories: () => Promise.resolve([{ id: 'c1', name: 'General', active: true, version: 1 }]),
    listUnits: () => Promise.resolve([{ id: 'u1', name: 'piece', active: true, version: 1 }]),
  };
  return { ...real, retail: new Proxy({}, { get: (_, name: string) => kept[name] ?? (() => Promise.reject(new TypeError('Failed to fetch'))) }) };
});

const { mockMe } = await import('../api/retail-mock');
const { noteAnswered } = await import('../api/saved-items');
const { StaffContext } = await import('../areas/staff/context');
const { QuickAddForm } = await import('../areas/staff/retail/quick-add');
const { RestockPage } = await import('../areas/staff/retail/restock');
const { RecordSale } = await import('../areas/staff/retail/sale');
const { OfflineProvider, useOfflineSupport } = await import('./offline-context');
const { memoryStore, scopeOf } = await import('./store');
const { testConnectivity, testOffline } = await import('./test-kit');
const { pickItem } = await import('../test-utils/item-picker');
const { setAccessToken } = await import('../auth/session');

const base = mockMe('admin');
const me: Me = { ...base, branches: [base.branches![0]!], module_capabilities: { retail: ['price_lists', 'units'] } };
const branch = me.branches?.[0]?.id ?? '';
const rope = { id: 'p-1', code: 'ROP-1', description: 'Test Rope 5m', unit: 'piece', unit_id: 'u1', sell_minor: 3_000, qty: '4.000', active: true } as Product;
const copy = (over: Partial<Catalogue> = {}): Catalogue => ({ pricesAsOf: new Date(Date.now() - 3_600_000).toISOString(), products: { [branch]: [rope] }, customers: [], ...over });
const wholesale = (minor: number) => [{ id: 'w', name: 'Wholesale', strict: false, prices: [{ product_id: 'p-1', unit_id: 'u1', min_qty: '0.000', price_minor: minor }] }];

function mount(node: ReactNode, offline: ReturnType<typeof testOffline>, who = me) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: who, branch }}><OfflineProvider value={offline}>{node}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const saveSale = async () => {
  await settle();
  fireEvent.click(screen.getByRole('button', { name: /^Save on this phone/ }));
  await screen.findByText('Sale saved on this phone');
};

beforeEach(() => setAccessToken('test-access-token'));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

describe('Sell with Wholesale chosen and no network', () => {
  it('takes the first wholesale price a moment after it was typed offline, and goes after the item', async () => {
    const sends: string[] = [];
    const offline = testOffline(me, { online: false, catalogue: copy({ priceLists: [], listsOff: false }), deps: { send: async (i) => { sends.push(i.entry?.kind ?? 'sale'); return { status: 201, body: { id: `r-${sends.length}`, product_id: 'p-new' } }; } } });
    mount(<QuickAddForm />, offline);
    fireEvent.click(await screen.findByRole('button', { name: /^Wholesale prices/ }));
    fireEvent.change(await screen.findByLabelText(/^Wholesale price for one piece/), { target: { value: '900' } });
    const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(/^Name/, 'Test Cable 01');
    type(/^Buying price per/, '700');
    type(/^Selling price per/, '1000');
    fireEvent.click(screen.getByRole('radio', { name: 'Stock I had before using the app' }));
    type(/^How many/, '5');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
    await waitFor(() => expect(offline?.engine.snapshot().items).toHaveLength(1));
    const body = offline?.engine.snapshot().items[0]?.entry?.body as { client_ref: string; wholesale_list_ref: string; wholesale_prices: unknown };
    expect(body.wholesale_prices).toEqual([{ price_minor: 900 }]);
    expect(body.wholesale_list_ref).not.toBe(body.client_ref);
    cleanup();

    mount(<RecordSale />, offline);
    await pickItem('Test Cable 01');
    fireEvent.click(await screen.findByRole('radio', { name: 'Wholesale' }));
    expect(screen.getByTestId('line-total-0').textContent).toContain('900');
    await saveSale();
    const sale = offline?.engine.snapshot().items.find((i) => !i.entry);
    expect(sale?.totalMinor).toBe(900);
    expect(sale?.request).toMatchObject({ price_list_id: body.wholesale_list_ref, lines: [{ product_id: body.client_ref, unit_price_minor: 900 }] });
    offline?.connectivity.set(true);
    await act(async () => { await offline?.engine.syncNow(); });
    expect(sends).toEqual(['quick-add', 'sale']);
  });

  it('Buy stock says "Not read yet" with no price lists on the phone, and "None" only when they are there (issue #1641)', async () => {
    const other = [{ ...wholesale(2_500)[0]!, prices: [] }];
    for (const [lists, words] of [[undefined, 'Not read yet'], [other, 'None'], [wholesale(2_500), 'UGX 2,500 for one piece']] as const) {
      mount(<RestockPage />, testOffline(me, { online: false, catalogue: copy(lists ? { priceLists: [...lists], listsOff: false } : {}) }));
      await pickItem('Test Rope 5m');
      expect((await screen.findByRole('button', { name: /^Wholesale prices/ })).textContent).toContain(words);
      cleanup();
      sessionStorage.clear();
      localStorage.clear();
    }
  });

  it('shows no choice to a shop with no wholesale price, and none to a seller who may not choose a list', async () => {
    const seller = { ...me, permissions: (me.permissions ?? []).filter((p) => p !== 'retail.pricelist.use'), permission_scopes: Object.fromEntries(Object.entries(me.permission_scopes ?? {}).filter(([p]) => p !== 'retail.pricelist.use')) } as Me;
    for (const [who, lists] of [[me, []], [seller, wholesale(2_500)]] as const) {
      mount(<RecordSale />, testOffline(who, { online: false, catalogue: copy({ priceLists: [...lists] }) }), who);
      await pickItem('Test Rope 5m');
      expect(screen.queryByText('Prices for this sale')).toBeNull();
      expect(screen.getByTestId('line-total-0').textContent).toContain('3,000');
      cleanup();
      sessionStorage.clear();
    }
  });
});

describe('a wholesale price saved online', () => {
  const saved = (minor: number) => noteAnswered('/api/v1/retail/purchases', undefined, {
    data: { id: 'd-1', lines: [], wholesale: { price_list_id: 'w', price_list: 'Wholesale', prices: [{ product_id: 'p-1', unit_id: 'u1', price_minor: minor }] } }, response: new Response('{}', { status: 201 }),
  });

  it('is in the copy at once, on the phone too, and is not lost to lists that were on their way; the items never wait for those', async () => {
    let let_: (() => void) | undefined;
    const store = memoryStore();
    const services = {
      store, connectivity: testConnectivity(true), host: 'test.example', now: () => new Date(),
      source: {
        products: async () => ({ items: [rope], serverTime: new Date().toUTCString() }),
        customers: async () => [],
        priceLists: async () => { const lists = wholesale(2_500); if (let_) await new Promise<void>((done) => { let_ = done; }); return { lists, off: false }; },
      },
      reportWaiting: async () => {},
      engineDeps: (s: typeof store, scope: string) => ({ store: s, scope, send: async () => ({ status: 503, body: {} }), refreshSession: async () => false, report: async (i: { id: string }) => ({ id: i.id, client_sale_id: i.id, status: 'open' as const }), decisions: async () => [], now: () => Date.now(), later: () => () => {} }),
    };
    const make = () => services as never;
    const client = new QueryClient();
    const stale = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useOfflineSupport(me, true, make, client));
    const price = () => result.current?.catalogue?.priceLists?.[0]?.prices[0]?.price_minor;
    await waitFor(() => expect(price()).toBe(2_500));
    act(() => saved(2_400));
    expect(price()).toBe(2_400);
    expect(stale).toHaveBeenCalledWith({ queryKey: ['retail', 'prices'] });
    await waitFor(async () => expect((await store.catalogue(result.current?.scope ?? ''))?.priceLists?.[0]?.prices[0]?.price_minor).toBe(2_400));
    // A copy asked for before the next save, and in after it, still has the lists of before.
    let_ = () => undefined;
    const waits = let_;
    let done: Promise<void> | undefined;
    act(() => { done = result.current?.refresh(); });
    await act(async () => { await done; });
    await waitFor(() => expect(let_).not.toBe(waits));
    act(() => saved(2_300));
    await act(async () => { let_?.(); await Promise.resolve(); });
    expect(price()).toBe(2_300);
    await waitFor(async () => expect((await store.catalogue(result.current?.scope ?? ''))?.priceLists?.[0]?.prices[0]?.price_minor).toBe(2_300));
    // A change made on the Price lists page, from its answer.
    act(() => noteAnswered('/api/v1/retail/price-lists/{price_list_id}', undefined, { data: { id: 'w', name: 'Wholesale', active: false }, response: new Response('{}') }));
    expect(result.current?.catalogue?.priceLists).toEqual([]);
  });

  it('has the lists read again on their own, not twice in a row, and brings the switch of a list the save has just made (issue #1808)', async () => {
    const store = memoryStore();
    const products = vi.fn(async () => ({ items: [rope], serverTime: new Date().toUTCString() }));
    let made = false;
    const priceLists = vi.fn(async () => ({ lists: made ? [{ ...wholesale(900)[0]!, staff: true as const }] : [], off: false }));
    let clock = Date.now();
    const services = {
      store, connectivity: testConnectivity(true), host: 'test.example', now: () => new Date(clock),
      source: { products, customers: async () => [], priceLists }, reportWaiting: async () => {},
      engineDeps: (s: typeof store, scope: string) => ({ store: s, scope, send: async () => ({ status: 503, body: {} }), refreshSession: async () => false, report: async (i: { id: string }) => ({ id: i.id, client_sale_id: i.id, status: 'open' as const }), decisions: async () => [], now: () => Date.now(), later: () => () => {} }),
    };
    const make = () => services as never;
    const client = new QueryClient();
    const { result } = renderHook(() => useOfflineSupport(me, true, make, client));
    await waitFor(() => expect(result.current?.catalogue?.priceLists).toEqual([]));
    await settle();
    const [items, before] = [products.mock.calls.length, priceLists.mock.calls.length];
    await act(async () => { await result.current?.refreshLists?.(); });
    expect(priceLists).toHaveBeenCalledTimes(before);
    clock += 3 * 60_000;
    await act(async () => { await result.current?.refreshLists?.(); await result.current?.refreshLists?.(); });
    expect(priceLists).toHaveBeenCalledTimes(before + 1);
    made = true;
    act(() => saved(900));
    await waitFor(() => expect(result.current?.catalogue?.priceLists?.[0]).toMatchObject({ id: 'w', staff: true }));
    expect(products).toHaveBeenCalledTimes(items);
  });

  it('is still there after a start on a weak line that reads the items and not the lists', async () => {
    const store = memoryStore();
    const services = {
      store, connectivity: testConnectivity(true), host: 'test.example', now: () => new Date(),
      source: { products: async () => ({ items: [rope], serverTime: new Date().toUTCString() }), customers: async () => [], priceLists: () => Promise.reject(new TypeError('Failed to fetch')) },
      reportWaiting: async () => {},
      engineDeps: (s: typeof store, scope: string) => ({ store: s, scope, send: async () => ({ status: 503, body: {} }), refreshSession: async () => false, report: async (i: { id: string }) => ({ id: i.id, client_sale_id: i.id, status: 'open' as const }), decisions: async () => [], now: () => Date.now(), later: () => () => {} }),
    };
    const make = () => services as never;
    const scope = scopeOf('test.example', me.user_id ?? '');
    await store.putCatalogue(scope, copy({ priceLists: wholesale(2_500), products: { [branch]: [] } }));
    const { result } = renderHook(() => useOfflineSupport(me, true, make, new QueryClient()));
    await waitFor(() => expect(result.current?.catalogue?.products[branch]).toHaveLength(1));
    await settle();
    expect(result.current?.catalogue?.priceLists?.[0]?.prices[0]?.price_minor).toBe(2_500);
    expect((await store.catalogue(scope))?.priceLists).toHaveLength(1);
  });
});
