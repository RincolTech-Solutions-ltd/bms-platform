// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, cleanup, configure, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1603 (ADR-240): after a save the server confirmed, the items it changed show their new figures on every list within one small
// read each, however long the whole list takes. The whole way is run, from the API client down: a small shop stands in for the server,
// and each whole list is answered only when the test lets it. Fabricated names, codes and amounts.

configure({ asyncUtilTimeout: 5000 });

const server = vi.hoisted(() => {
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  const box: { answer: (request: Request) => Promise<Response> } = { answer: async () => new Response('{}') };
  globalThis.fetch = ((input: Request | string, init?: RequestInit) => box.answer(input instanceof Base ? input : new Request(new URL(String(input), 'http://localhost'), init))) as typeof fetch;
  return box;
});

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a href="#top">{children}</a>,
}));

import { api, type Me } from '../api/client';
import { retail, type StockRow } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { SMALL_FIRST_MS } from '../api/saved-items';
import { StaffContext } from '../areas/staff/context';
import { StockPage } from '../areas/staff/retail/stock';
import { MOST_ITEMS, followItemFigures, figuresOf, stockScope } from './item-figures';
import { browserServices, useOfflineSupport, type OfflineServices } from './offline-context';
import type { OutboxItem } from './outbox';
import { isSavedCopy, keepReads, restore } from './read-cache';
import { memoryStore } from './store';
import { testConnectivity } from './test-kit';

const me: Me = mockMe('admin');
const shop = me.branches?.[0]?.id ?? '';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [cable, bulb, sale] = [id(1), id(2), id(900)];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'Bms-Build': 'test' } });

/** The shop's shelves: how many there are of each item, and its price. */
let shelf: Record<string, { qty: number; sell: number }>;
/** The whole lists asked for and not answered yet. Each was read off the shelf when it was asked. */
let whole: { path: string; let: () => void; signal: AbortSignal }[];
let hold: boolean;
let smallFails: boolean;
let smallWaits: Promise<void> | undefined;
let asked: string[];
/** What a write answers; it has already changed the shelf. */
let write: (request: Request) => Promise<Response>;

const code = (item: string) => `TST-${item.slice(-4)}`;
const line = (item: string) => {
  const { qty, sell } = shelf[item] ?? { qty: 0, sell: 0 };
  return { code: code(item), description: item === cable ? 'Test cable' : `Test item ${Number(item.slice(-4))}`, category: 'Test goods', unit: 'piece', qty: `${qty}.000`, negative: qty < 0, sell_minor: sell, cost_minor: 800 };
};

beforeEach(() => {
  shelf = { [cable]: { qty: 4, sell: 1000 }, [bulb]: { qty: 9, sell: 500 } };
  whole = [];
  hold = false;
  smallFails = false;
  smallWaits = undefined;
  asked = [];
  write = async () => json({});
  localStorage.clear();
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  server.answer = async (request) => {
    const url = new URL(request.url);
    const path = url.pathname.replace('/api/v1/retail', '');
    if (request.method !== 'GET') return write(request);
    const query = url.searchParams.get('query') ?? '';
    const level = url.searchParams.get('stock_level');
    const items = Object.keys(shelf).filter((i) => code(i).includes(query));
    const list = path === '/stock' ? { items: level ? [] : items.map((i) => ({ product_id: i, ...line(i) })) }
      : path === '/stock/all-branches' ? { branches: [{ id: shop, name: 'Test Shop' }, { id: id(501), name: 'Test Store' }], items: items.map((i) => { const { qty, ...rest } = line(i); return { product_id: i, ...rest, total_qty: qty, balances: [{ branch_id: id(501), qty: '0.000' }, { branch_id: shop, qty }] }; }) }
        : path === '/products' ? { items: items.map((i) => ({ id: i, ...line(i) })) } : undefined;
    if (!list) return json({ items: [] });
    asked.push(`${path}${query ? `?${query}` : ''}${level ? ` ${level}` : ''}`);
    // The answer is what the shelf held when it was asked, however late it comes.
    const answer = json(list);
    if (query) {
      await smallWaits;
      return smallFails ? json({ detail: 'Test failure' }, 500) : answer;
    }
    if (hold) await new Promise<void>((done) => whole.push({ path, let: done, signal: request.signal }));
    return answer;
  };
});

let stop: (() => void) | undefined;
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  stop = followItemFigures(client);
});
afterEach(() => {
  cleanup();
  stop?.();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const key = ['retail', 'stock', shop, '', '', false, '', false];
const listStock = () => client.fetchQuery({ queryKey: key, queryFn: ({ signal }) => retail.listStock({ branchId: shop, signal }) }).catch(() => undefined);
/** The list as a screen holds it, read again when it is told to be. */
const watch = () => new QueryObserver<StockRow[]>(client, { queryKey: key, queryFn: ({ signal }) => retail.listStock({ branchId: shop, signal }) }).subscribe(() => undefined);
const held = (item = cable, at: unknown[] = key) => (client.getQueryData<StockRow[]>(at) ?? []).find((r) => r.product_id === item)?.qty;
const settled = () => act(() => new Promise<void>((done) => { setTimeout(done, 30); }));

/** Buys some of an item as Buy stock does, and asks for everything again as its screen does, unless no screen is open (`asks` false). */
async function buy(item: string, qty: number, asks = true) {
  write = async () => {
    (shelf[item] as { qty: number }).qty += qty;
    return json({ id: id(700), purchase_no: 'TST-1', lines: [{ product_id: item }] });
  };
  await retail.createPurchase({ lines: [] } as never, `key-${Math.random()}`);
  if (asks) void client.invalidateQueries({ queryKey: ['retail'] });
}

describe('an item just changed, on the lists already on the phone', () => {
  it('shows its new number on My stock before the whole list is in, once, and the rest follows', async () => {
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: shop }}><StockPage /></StaffContext.Provider></QueryClientProvider>);
    const row = await screen.findByRole('button', { name: /Test cable/ });
    expect(row.textContent).toContain('4');
    await settled();
    hold = true;
    await act(() => buy(cable, 6));
    await waitFor(() => expect(row.querySelector('.list-row-amount')?.textContent).toMatch(/^10\b/));
    expect(row.textContent).not.toContain('Reading again');
    // The whole list is still on its way, and says so in one line; the other rows stand as they were.
    expect(await screen.findByText('Reading the rest of the list again.')).toBeTruthy();
    await waitFor(() => expect(whole.length).toBeGreaterThan(0));
    hold = false;
    await act(async () => { whole.forEach((w) => w.let()); });
    await waitFor(() => expect(screen.queryByText('Reading the rest of the list again.')).toBeNull());
    expect(screen.getAllByRole('button', { name: /Test cable/ })).toHaveLength(1);
    expect(row.querySelector('.list-row-amount')?.textContent).toMatch(/^10\b/);
  });

  it('puts it in the lists on no screen too: every shop, Items and the item search, with a price the save changed', async () => {
    const all = ['retail', 'stock', 'all-branches', '', '', false, '', false, false];
    const items = ['retail', 'catalogue', 'products', '', '', '', 'active', shop];
    const find = ['retail', 'products', 'all-active', shop];
    await client.fetchQuery({ queryKey: all, queryFn: () => retail.listStockAllBranches({}) });
    // The list on the phone has its shops in another order than the small read will.
    client.setQueryData(all, (d: { branches: unknown[]; items: { balances: unknown[] }[] } | undefined) => d && { ...d, branches: [...d.branches].reverse(), items: d.items.map((i) => ({ ...i, balances: [...i.balances].reverse() })) });
    await client.fetchInfiniteQuery({ queryKey: items, queryFn: () => retail.listCatalogue({ branchId: shop }), initialPageParam: '' });
    await client.fetchQuery({ queryKey: find, queryFn: () => retail.listAllProducts({ branchId: shop }) });
    write = async () => { shelf[cable] = { qty: 4, sell: 1500 }; return json({ id: cable, sell_minor: 1500 }); };
    await api.PATCH('/api/v1/retail/products/{product_id}', { params: { path: { product_id: cable } }, body: {} } as never);
    await settled();
    const every = client.getQueryData<{ branches: { id: string }[]; items: { product_id: string; sell_minor: number; balances: { branch_id: string }[] }[] }>(all);
    expect(every?.items.find((r) => r.product_id === cable)?.sell_minor).toBe(1500);
    expect(every?.items.find((r) => r.product_id === cable)?.balances.map((b) => b.branch_id)).toEqual(every?.branches.map((b) => b.id));
    expect(client.getQueryData<{ pages: { items: { id: string; sell_minor: number }[] }[] }>(items)?.pages[0]?.items.find((p) => p.id === cable)?.sell_minor).toBe(1500);
    expect(client.getQueryData<{ id: string; sell_minor: number }[]>(find)?.find((p) => p.id === cable)?.sell_minor).toBe(1500);
    expect(client.getQueryState(key)).toBeUndefined();
    // Still to be read again whole when a screen opens it.
    expect(client.getQueryState(find)?.isInvalidated).toBe(true);
  });

  it('never lets a list that left before the save bring the old number back', async () => {
    await listStock();
    const off = watch();
    await settled();
    hold = true;
    void client.refetchQueries({ queryKey: key });
    await waitFor(() => expect(whole).toHaveLength(1));
    // No screen asks for the list again, as when the outbox sends a kept entry.
    await buy(cable, 6, false);
    await settled();
    expect(held()).toBe('10.000');
    // The old list comes at last, with 4 in it.
    whole[0]?.let();
    await settled();
    expect(held()).toBe('10.000');
    off();
  });

  it('nor one that was the first to be read, with nothing on the phone yet, or on no screen', async () => {
    hold = true;
    const off = watch();
    const other = ['retail', 'stock', shop, '', '', false, '', true];
    void client.fetchQuery({ queryKey: other, queryFn: () => retail.listStock({ branchId: shop, includeInactive: true }) }).catch(() => undefined);
    await waitFor(() => expect(whole).toHaveLength(2));
    const late = [...whole];
    await buy(cable, 6);
    await waitFor(() => expect(whole).toHaveLength(3));
    late.forEach((w) => w.let());
    await settled();
    expect(held()).toBeUndefined();
    expect(held(cable, other)).toBeUndefined();
    whole[2]?.let();
    await waitFor(() => expect(held()).toBe('10.000'));
    off();
  });

  it('changes nothing for a save the server refused, or one that waits for approval', async () => {
    await listStock();
    const before = asked.length;
    write = async () => json({ code: 'validation_failed', detail: 'Test refusal' }, 422);
    await expect(retail.createPurchase({ lines: [{ product_id: cable }] } as never, 'key-refused')).rejects.toThrow();
    write = async () => json({ approval_id: id(800), product_id: cable }, 202);
    await api.POST('/api/v1/retail/stock/corrections', { params: { header: { 'Idempotency-Key': 'key-waits' } }, body: { product_id: cable } } as never);
    await settled();
    expect(asked).toHaveLength(before);
    expect(held()).toBe('4.000');
    expect(figuresOf(client)?.again(stockScope(shop)).size).toBe(0);
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it('after two saves one after the other shows the second, also when the first small read comes last', async () => {
    await listStock();
    const off = watch();
    await settled();
    hold = true;
    let first!: () => void;
    smallWaits = new Promise((done) => { first = done; });
    await buy(cable, 6);
    await settled();
    smallWaits = undefined;
    await buy(cable, 5);
    await waitFor(() => expect(held()).toBe('15.000'));
    // The first small read, asked when there were 10.
    first();
    await settled();
    expect(held()).toBe('15.000');
    expect(figuresOf(client)?.again(stockScope(shop)).size).toBe(0);
    off();
  });

  it('does not show the number between two saves while the second is still being read', async () => {
    await listStock();
    const off = watch();
    await settled();
    hold = true;
    const come: (() => void)[] = [];
    smallWaits = new Promise((done) => { come.push(done); });
    await buy(cable, 6);
    await settled();
    smallWaits = new Promise((done) => { come.push(done); });
    await buy(cable, 5);
    await settled();
    come[0]?.();
    await settled();
    expect(held()).toBe('4.000');
    expect(figuresOf(client)?.again(stockScope(shop)).has(cable)).toBe(true);
    come[1]?.();
    await settled();
    expect(held()).toBe('15.000');
    expect(figuresOf(client)?.again(stockScope(shop)).size).toBe(0);
    off();
  });

  it('says a row is being read again when its small read fails, until the whole list is in', async () => {
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: shop }}><StockPage /></StaffContext.Provider></QueryClientProvider>);
    const row = await screen.findByRole('button', { name: /Test cable/ });
    await settled();
    hold = true;
    smallFails = true;
    await act(() => buy(cable, 6));
    await waitFor(() => expect(row.textContent).toContain('Reading again'));
    await settled();
    expect(row.textContent).toContain('Reading again');
    expect(screen.getByRole('button', { name: /Test item 2/ }).textContent).not.toContain('Reading again');
    hold = false;
    await act(async () => { whole.forEach((w) => w.let()); });
    await waitFor(() => expect(row.querySelector('.list-row-amount')?.textContent).toMatch(/^10\b/));
    expect(row.textContent).not.toContain('Reading again');
  });

  it('reads the changed item before the whole list, but never holds the list longer than its time', async () => {
    await listStock();
    const off = watch();
    await settled();
    // One on its way already: the save stops it and asks again, and then the screen does too. Only the last is sent.
    hold = true;
    void client.refetchQueries({ queryKey: key });
    await waitFor(() => expect(whole).toHaveLength(1));
    hold = false;
    vi.useFakeTimers();
    asked = [];
    smallWaits = new Promise(() => undefined);
    await buy(cable, 6);
    await vi.advanceTimersByTimeAsync(SMALL_FIRST_MS - 100);
    expect(asked).toEqual([`/stock?${code(cable)}`]);
    await vi.advanceTimersByTimeAsync(200);
    expect(asked).toEqual([`/stock?${code(cable)}`, '/stock']);
    expect(held()).toBe('10.000');
    off();
  });

  it('leaves a save of very many items to the whole list, their rows marked meanwhile', async () => {
    const many = Array.from({ length: MOST_ITEMS + 5 }, (_, n) => id(100 + n));
    many.forEach((i) => { shelf[i] = { qty: 1, sell: 100 }; });
    await listStock();
    asked = [];
    write = async () => json({ id: id(700), lines: many.map((i) => ({ product_id: i })) });
    await retail.createPurchase({ lines: [] } as never, 'key-many');
    await settled();
    expect(asked).toHaveLength(MOST_ITEMS);
    expect(figuresOf(client)?.again(stockScope(shop)).size).toBe(5);
    await listStock();
    expect(figuresOf(client)?.again(stockScope(shop)).size).toBe(0);
  });
});

describe('which items a save changed', () => {
  it('knows those of an undone entry, whose answer names none, from the records on the phone', async () => {
    await listStock();
    client.setQueryData(['retail', 'usage-history', '', '', shop, '', 'both'], { pages: [{ items: [{ id: id(600), source_id: id(601), product_id: cable }, { id: id(602), source_id: id(603), product_id: bulb }] }], pageParams: [''] });
    asked = [];
    write = async () => { shelf[cable] = { qty: 7, sell: 1000 }; return json({ report_id: id(601), items_back: 1 }); };
    await retail.undoUsage(id(601), 'Test reason');
    await settled();
    expect(asked).toEqual([`/stock?${code(cable)}`]);
    expect(held()).toBe('7.000');
  });

  it('counts the items a changed sale no longer has', async () => {
    await listStock();
    client.setQueryData(['retail', 'sale', sale], { id: sale, lines: [{ product_id: cable }] });
    write = async () => { shelf[cable] = { qty: 5, sell: 1000 }; shelf[bulb] = { qty: 8, sell: 500 }; return json({ id: id(901), lines: [{ product_id: bulb }] }, 201); };
    await retail.editSale(sale, {} as never, 'key-edit');
    await settled();
    expect([held(cable), held(bulb)]).toEqual(['5.000', '8.000']);
  });

  it('leaves a count alone until it is committed, and then reads only what was different', async () => {
    await listStock();
    asked = [];
    const lines = [{ product_id: cable, variance_qty: '2.000' }, { product_id: bulb, variance_qty: '0.000' }];
    write = async () => json({ id: id(400), status: 'draft', lines });
    await retail.createStocktake({ lines: [] } as never, 'key-count');
    await settled();
    expect(asked).toEqual([]);
    write = async () => { shelf[cable] = { qty: 6, sell: 1000 }; return json({ id: id(400), status: 'committed', lines }); };
    await retail.commitStocktake(id(400));
    await settled();
    expect(asked).toEqual([`/stock?${code(cable)}`]);
    expect(held()).toBe('6.000');
  });
});

describe('entries kept on the phone, and the copies it keeps', () => {
  const kept = (): OutboxItem => ({
    id: id(300), scope: 'test', key: 'key-kept', branchId: shop, branchName: 'Test Shop', occurredAt: '2026-01-02T08:00:00Z', totalMinor: 0, lines: [], provisionalNo: 'OFF-1', state: 'queued', attempts: 0, nextAttemptAt: 0,
    entry: { kind: 'purchase', path: '/api/v1/retail/purchases', body: { lines: [{ product_id: cable }] } },
  } as unknown as OutboxItem);

  it('changes no number for an entry that is only kept, and the right one once it is sent', async () => {
    await listStock();
    asked = [];
    const store = memoryStore();
    await store.putItem(kept());
    await settled();
    expect(asked).toEqual([]);
    expect(held()).toBe('4.000');
    // Sent later by the outbox, with no screen that asks for anything.
    write = async () => { shelf[cable] = { qty: 10, sell: 1000 }; return json({ id: id(700), lines: [{ product_id: cable }] }); };
    await browserServices().engineDeps(store, 'test').send(kept());
    await settled();
    expect(asked).toEqual([`/stock?${code(cable)}`]);
    expect(held()).toBe('10.000');
  });

  it('keeps the new number for reading offline, with the time the list itself is from', async () => {
    const store = memoryStore();
    const keeper = keepReads(client, store, 'test', 'rights', () => Date.now(), 0);
    await listStock();
    const at = client.getQueryState(key)?.dataUpdatedAt;
    await settled();
    await buy(cable, 6);
    await settled();
    await keeper.settled();
    const cache = await store.readCache('test');
    const entry = cache?.entries.find((e) => e.queryKey[1] === 'stock');
    expect((entry?.state.data as StockRow[]).find((r) => r.product_id === cable)?.qty).toBe('10.000');
    expect(entry?.state.dataUpdatedAt).toBe(at);
    keeper.stop();
    // Put back on the next start it is still a saved copy, also after one row of it was read again.
    const next = new QueryClient();
    const off = followItemFigures(next);
    restore(next, cache, Date.now(), 'rights');
    await buy(cable, 1);
    await settled();
    expect(next.getQueryData<StockRow[]>(key)?.find((r) => r.product_id === cable)?.qty).toBe('11.000');
    expect(isSavedCopy(next.getQueryCache().find({ queryKey: key }) as never)).toBe(true);
    off();
  });

  const services = (over: Partial<OfflineServices['source']> = {}): OfflineServices => {
    const real = browserServices();
    return { ...real, store: memoryStore(), connectivity: testConnectivity(true), host: 'test.example', reportWaiting: async () => undefined, source: { ...real.source, customers: async () => [], ...over } };
  };
  const inCopy = (copy: { products: Record<string, { id?: string; qty?: string; sell_minor?: number }[]> } | null | undefined) => copy?.products[shop]?.find((p) => p.id === cable);

  it('puts the quantity in the copy Sell uses, and leaves its prices of one time', async () => {
    const svc = services();
    const make = () => svc;
    const { result } = renderHook(() => useOfflineSupport(me, true, make, client));
    await waitFor(() => expect(inCopy(result.current?.catalogue)?.qty).toBe('4.000'));
    write = async () => { shelf[cable] = { qty: 10, sell: 1500 }; return json({ id: id(700), lines: [{ product_id: cable }] }); };
    await act(async () => { await retail.createPurchase({ lines: [] } as never, 'key-copy'); });
    await waitFor(() => expect(inCopy(result.current?.catalogue)?.qty).toBe('10.000'));
    expect(inCopy(result.current?.catalogue)?.sell_minor).toBe(1000);
    await waitFor(async () => expect(inCopy(await svc.store.catalogue(result.current?.scope ?? ''))?.qty).toBe('10.000'));
  });

  it('nor lets a copy that left before the save take it back', async () => {
    const svc = services();
    const make = () => svc;
    const { result } = renderHook(() => useOfflineSupport(me, true, make, client));
    await waitFor(() => expect(inCopy(result.current?.catalogue)?.qty).toBe('4.000'));
    await settled();
    hold = true;
    let done!: Promise<void>;
    act(() => { done = result.current?.refresh() as Promise<void>; });
    await waitFor(() => expect(whole.length).toBeGreaterThan(0));
    const late = [...whole];
    await act(() => buy(cable, 6));
    await waitFor(() => expect(inCopy(result.current?.catalogue)?.qty).toBe('10.000'));
    hold = false;
    await act(async () => { late.forEach((w) => w.let()); whole.forEach((w) => w.let()); await done; });
    expect(inCopy(result.current?.catalogue)?.qty).toBe('10.000');
    expect(inCopy(await svc.store.catalogue(result.current?.scope ?? ''))?.qty).toBe('10.000');
  });

  it('forgets what it read for one person before the next', async () => {
    await listStock();
    let come!: () => void;
    smallWaits = new Promise((done) => { come = done; });
    await buy(cable, 6);
    figuresOf(client)?.forget();
    client.clear();
    client.setQueryData(key, [{ product_id: cable, qty: '3.000' }]);
    come();
    await settled();
    expect(held()).toBe('3.000');
    expect(figuresOf(client)?.again(stockScope(shop)).size).toBe(0);
  });
});
