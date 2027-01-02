// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, markDropped, type Me } from '../api/client';
import { retail } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { ALL_BRANCHES } from '../auth/branch';
import { StaffContext } from '../areas/staff/context';
import { writeView } from '../areas/staff/retail/list-chain-state';
import { PricesAndStockPage } from '../areas/staff/retail/prices-and-stock';
import { StockPage } from '../areas/staff/retail/stock';
import { OfflineProvider, useOfflineSupport, type Offline, type OfflineServices } from './offline-context';
import { accessOf } from './read-cache';
import { memoryStore, scopeOf, type OfflineStore } from './store';
import { testConnectivity, type TestConnectivity } from './test-kit';

// Issue #1391 (ADR-262, NFR-OFF-09, FR-RET-161): My stock and Prices and stock open with no internet every time, on All shops and on each shop, with a
// category, a search and negative only, though nobody opened them on that phone before. Through the offline support the staff layout uses,
// on a phone that is closed and opened again. Every name, code and amount is made up.

configure({ asyncUtilTimeout: 20_000 });
vi.setConfig({ testTimeout: 120_000 });

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => () => Promise.resolve(),
}));

const SHOPS = [1, 2, 3, 4].map((n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, code: `T${n}`, name: `Test Shop ${n}`, active: true, stocks_goods: true }));
const [S1, , S3, S4] = SHOPS.map((s) => s.id) as [string, string, string, string];
const CATEGORIES = [0, 1, 2].map((n) => ({ id: `cat-${n}`, name: `Test Category ${n}`, active: true, version: 1, product_count: 10 }));
const owner = (over: Partial<Me> = {}): Me => ({ ...mockMe('admin'), default_branch_id: S1, branches: SHOPS as never, ...over });

interface Item { id: string; code: string; name: string; category: number; inactive?: boolean; held: number[]; sell: number; cost: number }
/** What the server has now. Item `n` has n in the first shop, n + 1 in the second ...; every 50th is one below zero in the third. */
const shelf = (count: number): Item[] => Array.from({ length: count }, (_, n) => ({
  id: `item-${n}`, code: `TST-${String(n).padStart(4, '0')}`, name: `${n % 100 === 7 ? 'Lantern' : 'Sample'} number${n}`, category: n % 3, held: [n, n + 1, n % 50 === 0 ? -1 : n + 2, n + 3], sell: 1000 + n, cost: 800 + n,
}));
let items: Item[] = [];
let online = true;
let asked: string[] = [];
/** Whether the server sends buying prices; `shops`: in the list of one shop alone, to a person who may see them there and not everywhere. */
let mayCost: boolean | 'shops' = true;
/** The shops whose quantities the server lists under an item, unless the owner keeps them to themselves. */
let otherShops = true;

const qty = (n: number) => `${n}.000`;
type Query = { branch_id?: string; query?: string; category_id?: string; negative_only?: boolean; include_inactive?: boolean; stock_level?: string };
function answer(path: string, q: Query = {}): unknown {
  const basics = (i: Item) => ({ product_id: i.id, code: i.code, description: i.name, category_id: `cat-${i.category}`, category: `Test Category ${i.category}`, unit: 'piece', sell_minor: i.sell, ...((mayCost === true || (mayCost === 'shops' && path === '/api/v1/retail/stock')) && { cost_minor: i.cost }) });
  const found = items.filter((i) => (q.include_inactive || !i.inactive) && (!q.category_id || q.category_id === `cat-${i.category}`) && (!q.query || i.name.toLowerCase().includes(q.query.toLowerCase()) || i.code === q.query) && !q.stock_level);
  if (path === '/api/v1/retail/categories') return { items: CATEGORIES };
  if (path === '/api/v1/retail/stock/all-branches') {
    return {
      branches: SHOPS.map(({ id, code, name }) => ({ id, code, name })), closed_branches: 0,
      items: found.filter((i) => !q.negative_only || i.held.some((n) => n < 0)).map((i) => ({ ...basics(i), total_qty: qty(i.held.reduce((a, b) => a + b, 0)), negative: i.held.some((n) => n < 0), balances: SHOPS.map((s, at) => ({ branch_id: s.id, qty: qty(i.held[at] ?? 0), negative: (i.held[at] ?? 0) < 0 })) })),
    };
  }
  if (path === '/api/v1/retail/stock') {
    const at = SHOPS.findIndex((s) => s.id === q.branch_id);
    return { items: found.filter((i) => !q.negative_only || (i.held[at] ?? 0) < 0).map((i) => ({ ...basics(i), qty: qty(i.held[at] ?? 0), negative: (i.held[at] ?? 0) < 0, ...(otherShops && { shops: SHOPS.map((s, n) => ({ branch_id: s.id, name: s.name, qty: qty(i.held[n] ?? 0), negative: false, here: n === at })) }) })) };
  }
  return { items: [] };
}

/** One start of the app on the phone: a new memory, the store that stays. */
function start(me: Me, store: OfflineStore, connectivity: TestConnectivity, branch: string | null, page: ReactNode, signedIn = true) {
  const services: OfflineServices = {
    store, connectivity, host: 'shop-one.example.test', now: () => new Date(),
    source: { products: async () => ({ items: [] }), customers: async () => [] },
    reportWaiting: async () => undefined,
    engineDeps: (s, scope) => ({ store: s, scope, send: async () => ({ status: 503, body: {} }), refreshSession: async () => false, report: async (i) => ({ id: i.id, client_sale_id: i.id, status: 'open' }), decisions: async () => [], now: () => Date.now(), later: () => () => {} }),
  };
  const give = () => services;
  // As in main.tsx: a read that drops as the app starts waits for the internet.
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
  const seen: { offline: Offline | null } = { offline: null };
  function Layout({ who, at, children }: { who: Me; at: string | null; children: ReactNode }) {
    const offline = useOfflineSupport(who, signedIn, give, client);
    seen.offline = offline;
    return (
      <OfflineProvider value={offline}>
        <StaffContext.Provider value={{ me: who, branch: at, chooseBranch: () => undefined, signOut: () => undefined, signingOut: false } as never}>{children}</StaffContext.Provider>
      </OfflineProvider>
    );
  }
  const tree = (who: Me, at: string | null, children: ReactNode) => <QueryClientProvider client={client}><Layout who={who} at={at}>{children}</Layout></QueryClientProvider>;
  const view = render(tree(me, branch, page));
  return { client, seen, show: (at: string | null, children: ReactNode, who = me) => view.rerender(tree(who, at, children)) };
}

/** What the phone has written: both records, as text. */
const written = async (store: OfflineStore, me: Me) => {
  const scope = scopeOf('shop-one.example.test', me.user_id ?? '');
  return JSON.stringify([await store.readCache(scope), await (store.readCache as (s: string, part?: string) => Promise<unknown>)(scope, 'stock')]);
};
const shutDown = () => cleanup();
const Blank = () => <p>Another page</p>;
const NOT_HERE = /not on this phone|not saved on this phone|kept on this phone/;

/** The page says how many there are of an item, in a row or in a table. */
const row = async (name: string) => {
  const at = (await screen.findAllByText((_, el) => el?.textContent?.trim().startsWith(name) === true && el.matches('.list-row-title, td, .ps-title span')))[0];
  return (at?.closest('li') ?? at?.closest('tr'))?.textContent ?? '';
};

beforeEach(() => {
  online = true;
  onlineManager.setOnline(true);
  mayCost = true;
  otherShops = true;
  asked = [];
  items = shelf(60);
  localStorage.clear();
  // A phone: each item is one row.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
  vi.spyOn(api, 'GET').mockImplementation(((path: string, init?: { params?: { query?: Query } }) => {
    if (!online) return Promise.reject(markDropped(new TypeError('Failed to fetch')));
    const q = init?.params?.query;
    asked.push(`${path} ${q?.branch_id ?? ''} ${q?.query ?? ''}`.trim());
    return Promise.resolve({ data: answer(path, q), response: new Response(null, { status: 200 }) });
  }) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

const noInternet = () => {
  online = false;
  return testConnectivity(false);
};

describe('a phone that never opened My stock', () => {
  /** Signs in, stays a moment on another page, and closes the app. */
  async function onceOnline(me: Me) {
    const store = memoryStore();
    start(me, store, testConnectivity(true), ALL_BRANCHES, <Blank />);
    await waitFor(async () => expect(await written(store, me)).toContain('TST-0059'));
    shutDown();
    return store;
  }

  it('opens My stock on All shops and on each shop with no internet, and never says that the list is not there', async () => {
    const me = owner();
    const store = await onceOnline(me);
    const app = start(me, store, noInternet(), ALL_BRANCHES, <StockPage />, false);
    expect(await row('Sample number9')).toMatch(/42/); // 9 + 10 + 11 + 12
    expect(screen.queryByText(NOT_HERE)).toBeNull();
    for (const [at, shop] of SHOPS.entries()) {
      app.show(shop.id, <StockPage />);
      await waitFor(async () => expect(await row('Sample number9')).toMatch(new RegExp(`(^|\\D)${9 + at}(\\D|$)`)));
      expect(screen.queryByText(NOT_HERE)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    }
  });

  it('opens Prices and stock the same way', async () => {
    const me = owner();
    const store = await onceOnline(me);
    const app = start(me, store, noInternet(), ALL_BRANCHES, <PricesAndStockPage />, false);
    expect(await row('Sample number9')).toMatch(/42/);
    app.show(S4, <PricesAndStockPage />);
    await waitFor(async () => expect(await row('Sample number9')).toMatch(/12/));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lantern' } });
    expect(await row('Lantern number7')).toMatch(/10/);
    await waitFor(() => expect(screen.queryByText('Sample number9')).toBeNull());
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing like it' } });
    expect(await screen.findByText(/Not in the list kept on this phone/)).toBeTruthy();
  });

  it('with a category, a search and negative only', async () => {
    const me = owner();
    const store = await onceOnline(me);
    start(me, store, noInternet(), S3, <StockPage />, false);
    await row('Sample number9');
    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: 'lantern' } });
    await waitFor(() => expect(screen.queryByText('Sample number9')).toBeNull());
    expect(await row('Lantern number7')).toMatch(/9/);
    fireEvent.change(box, { target: { value: '' } });
    await row('Sample number9');
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Test Category 1/ }));
    await waitFor(() => expect(screen.queryByText('Sample number9')).toBeNull());
    await row('Sample number10');
    fireEvent.click(screen.getAllByRole('button', { name: /^All/ }).find((b) => b.className === 'find-chip')!);
    fireEvent.click(screen.getByRole('switch', { name: /negative/i }));
    await waitFor(() => expect(screen.queryByText('Sample number9')).toBeNull());
    expect(await row('Sample number50')).toMatch(/1/);
  });

  it('shows every item in place of the totals by category that the server adds up', async () => {
    const me = owner();
    const store = await onceOnline(me);
    writeView(me.user_id ?? '', 'stock', 'grouped');
    start(me, store, noInternet(), ALL_BRANCHES, <StockPage />, false);
    await row('Sample number9');
    expect(screen.getByTestId('no-totals').textContent).toContain('Here are the items');
  });

  it('says plainly that Low needs the internet, and gives no count', async () => {
    const me = owner();
    const store = await onceOnline(me);
    start(me, store, noInternet(), ALL_BRANCHES, <StockPage />, false);
    await row('Sample number9');
    const low = screen.getByRole('radio', { name: /^Low/ });
    expect(low.textContent).toBe('Low');
    fireEvent.click(low);
    expect(await screen.findByText(/Which items are low is not on this phone yet/)).toBeTruthy();
    expect(screen.queryByText('Sample number9')).toBeNull();
  });
});

describe('a large business', () => {
  it('1,500 items and 4 shops: after every list, several searches and many newer reads, every stock list is still there', async () => {
    items = shelf(1500);
    const me = owner();
    const store = memoryStore();
    const app = start(me, store, testConnectivity(true), ALL_BRANCHES, <Blank />);
    const fetch = <T,>(queryKey: unknown[], queryFn: () => Promise<T>) => app.client.fetchQuery({ queryKey, queryFn });
    const all = (query: string) => fetch(['retail', 'stock', 'all-branches', query, '', false, '', false, false], () => retail.listStockAllBranches({ query }));
    await waitFor(() => expect(app.seen.offline?.readsLoading).toBe(false));
    await all('');
    for (const s of SHOPS) await fetch(['retail', 'stock', s.id, '', '', false, '', false], () => retail.listStock({ branchId: s.id }));
    for (const term of ['sample', 'number1', 'number2', 'lantern']) await all(term);
    for (let n = 0; n < 25; n++) await fetch(['retail', 'sales', { page: n }], async () => ({ items: [], note: 'x'.repeat(100_000) }));
    await waitFor(async () => expect(await written(store, me)).toContain('"page":24'));
    shutDown();

    const opened = start(me, store, noInternet(), ALL_BRANCHES, <Blank />, false);
    await waitFor(() => expect(opened.seen.offline?.readsLoading).toBe(false));
    opened.show(ALL_BRANCHES, <StockPage />);
    const box = async () => screen.findByPlaceholderText(/Search 1,500 items/);
    await box();
    for (const s of SHOPS) {
      opened.show(s.id, <StockPage />);
      await box();
      expect(screen.queryByText(NOT_HERE)).toBeNull();
    }
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lantern' } });
    await waitFor(() => expect(document.querySelectorAll('.stock-row')).toHaveLength(15));
  });
});

describe('what the phone may not say', () => {
  async function kept(me: Me, until = 'TST-0059') {
    const store = memoryStore();
    start(me, store, testConnectivity(true), null, <Blank />);
    await waitFor(async () => expect(await written(store, me)).toContain(until));
    shutDown();
    return store;
  }

  it('the other shops of an item, when the owner keeps them to each shop', async () => {
    const me = owner({ module_capabilities: { ...mockMe('admin').module_capabilities, retail: ['own_shop_stock_only'] } });
    otherShops = false;
    const store = await kept(me);
    start(me, store, noInternet(), S3, <StockPage />, false);
    expect(await row('Sample number9')).toMatch(/11/);
    expect(document.body.textContent).not.toMatch(/Test Shop [124]/);
  });

  it('a buying price to a person who may not see it', async () => {
    mayCost = false;
    const me = owner();
    const store = await kept(me);
    expect(await written(store, me)).not.toContain('cost_minor');
  });

  it('a shop that was taken from the person since: the copy of before is not shown', async () => {
    const store = await kept(owner());
    const fewer = owner({ branches: SHOPS.slice(0, 2) as never });
    start(fewer, store, noInternet(), S1, <StockPage />, false);
    expect(await screen.findByText(NOT_HERE)).toBeTruthy();
    expect(screen.queryByText('Sample number9')).toBeNull();
  });

  it('a person with one shop has the list of that shop, and the other shops are never asked for', async () => {
    const me = owner({ branches: SHOPS.slice(0, 1) as never });
    const store = await kept(me);
    expect(asked.filter((a) => a.includes('/stock')).every((a) => a.includes(S1))).toBe(true);
    start(me, store, noInternet(), S1, <StockPage />, false);
    expect(await row('Sample number9')).toMatch(/9/);
  });

  it('that there are no inactive items: one line says they show online', async () => {
    const me = owner();
    const store = await kept(me);
    start(me, store, noInternet(), S1, <StockPage />, false);
    await row('Sample number9');
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    fireEvent.click(await screen.findByRole('switch', { name: /inactive/i }));
    expect((await screen.findByTestId('not-in-the-copy')).textContent).toBe('Inactive items show when you are online.');
    await row('Sample number9');
  });

  it('that a list too long for the phone is merely not there yet', async () => {
    const me = owner();
    const store = memoryStore();
    const scope = scopeOf('shop-one.example.test', me.user_id ?? '');
    await store.putReadCache(scope, { savedAt: Date.now(), access: accessOf(me), entries: [], tooLong: true }, 'stock');
    start(me, store, noInternet(), ALL_BRANCHES, <StockPage />, false);
    expect(await screen.findByText('Your list of items is too long to keep on this phone. It shows when you are online.')).toBeTruthy();
  });

  it.each(['on My stock itself', 'on another page first'])('that the buying price of one shop is an average of them all, opened %s', async (how) => {
    mayCost = 'shops';
    const me = owner();
    const store = memoryStore();
    start(me, store, testConnectivity(true), S1, <StockPage />);
    await row('Sample number9');
    await waitFor(async () => expect((await store.readCache(scopeOf('shop-one.example.test', me.user_id ?? ''), 'stock'))?.entries.length).toBe(2));
    shutDown();
    const app = start(me, store, noInternet(), S1, how.includes('itself') ? <StockPage /> : <Blank />, false);
    await waitFor(() => expect(app.seen.offline?.readsLoading).toBe(false));
    app.show(S1, <StockPage />);
    await row('Sample number9');
    expect(app.client.getQueryData(['retail', 'stock', S1, '', '', false, '', false])).toContainEqual(expect.objectContaining({ product_id: 'item-9', cost_minor: 809 }));
    expect(screen.queryByTestId('averages-of-all')).toBeNull();
  });

  it('but says so of a price that is', async () => {
    const me = owner();
    const store = await kept(me);
    start(me, store, noInternet(), S1, <StockPage />, false);
    await row('Sample number9');
    expect(screen.getByTestId('averages-of-all')).toBeTruthy();
  });

  it.each([false, true])('that every item is here, in the grouped view with nothing on the phone (too long: %s)', async (tooLong) => {
    const me = owner();
    const store = memoryStore();
    if (tooLong) await store.putReadCache(scopeOf('shop-one.example.test', me.user_id ?? ''), { savedAt: Date.now(), access: accessOf(me), entries: [], tooLong: true }, 'stock');
    writeView(me.user_id ?? '', 'stock', 'grouped');
    const app = start(me, store, noInternet(), ALL_BRANCHES, <StockPage />, false);
    await waitFor(() => expect(app.seen.offline?.readsLoading).toBe(false));
    expect(await screen.findByText(tooLong ? /too long to keep/ : NOT_HERE)).toBeTruthy();
    expect(screen.queryByTestId('no-totals')).toBeNull();
  });

  it('that the list is too long, once the rights changed', async () => {
    const me = owner();
    const store = memoryStore();
    await store.putReadCache(scopeOf('shop-one.example.test', me.user_id ?? ''), { savedAt: Date.now(), access: accessOf(me), entries: [], tooLong: true }, 'stock');
    const app = start(me, store, noInternet(), S1, <StockPage />, false);
    await waitFor(() => expect(app.seen.offline?.stockTooLong).toBe(true));
    app.show(S1, <StockPage />, owner({ branches: SHOPS.slice(0, 2) as never }));
    await waitFor(() => expect(app.seen.offline?.stockTooLong).toBe(false));
  });
});
