// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, QueryObserver, onlineManager } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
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
  useRouterState: () => ({ location: { pathname: '/staff/retail' } }),
  Link: ({ children }: { children: ReactNode }) => <a href="#top">{children}</a>,
}));

import { api, type Me } from '../api/client';
import { retail, type StockRow } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { SMALL_FIRST_MS, onItemsSaved } from '../api/saved-items';
import { openItemPicker } from '../app/ui/ItemCombobox';
import { StaffContext } from '../areas/staff/context';
import { ProductCard, ProductsPage } from '../areas/staff/retail/catalogue-products';
import { ItemLines } from '../areas/staff/retail/phone-find';
import { ItemOnPhone, SLOW_AFTER_MS } from '../areas/staff/retail/phone-items';
import { PictureGrid } from '../areas/staff/retail/sale-pictures';
import { StockPage } from '../areas/staff/retail/stock';
import { StockByLocationPage } from '../areas/staff/retail/stock-by-location';
import { ProductPicker } from '../areas/staff/retail/ui';
import { MOST_ITEMS, MOST_READS, followItemFigures, figuresOf, itemsScope, stockScope } from './item-figures';
import { COPY_TRIES, OfflineProvider, browserServices, useOfflineSupport, type OfflineServices } from './offline-context';
import { OfflineProductPicker } from './offline-sale';
import type { OutboxItem } from './outbox';
import { isSavedCopy, keepReads, restore } from './read-cache';
import { COPY_AGAIN_MS } from './copy-follows';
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
/** Items switched off: the whole copy leaves them out, a small read still brings them, as the server does. */
let off: Set<string>;
let wholeFails: boolean;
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
  off = new Set();
  wholeFails = false;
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
    const items = Object.keys(shelf).filter((i) => code(i).includes(query) && (query !== '' || path !== '/products' || !off.has(i)));
    const list = path === '/stock' ? { items: level ? [] : items.map((i) => ({ product_id: i, ...line(i) })) }
      : path === '/stock/all-branches' ? { branches: [{ id: shop, name: 'Test Shop' }, { id: id(501), name: 'Test Store' }], items: items.map((i) => { const { qty, ...rest } = line(i); return { product_id: i, ...rest, total_qty: qty, balances: [{ branch_id: id(501), qty: '0.000' }, { branch_id: shop, qty }] }; }) }
        : path === '/products' ? { items: items.map((i) => ({ id: i, ...line(i) })) }
          : path === '/reports/stock-by-location' ? {
            branches: [{ id: shop, name: 'Test Shop', role: 'shop' }],
            items: items.map((i) => { const { qty, ...rest } = line(i); return { product_id: i, ...rest, combined_qty: qty, combined_value_minor: Number(qty) * 800, balances: [{ branch_id: shop, qty }] }; }),
            totals: { by_role: [], combined_value_minor: items.reduce((sum, i) => sum + (shelf[i]?.qty ?? 0) * 800, 0) },
          } : undefined;
    if (!list) return json({ items: [] });
    asked.push(`${path}${query ? `?${query}` : ''}${level ? ` ${level}` : ''}`);
    // The answer is what the shelf held when it was asked, however late it comes.
    const answer = json(list);
    if (query) {
      await smallWaits;
      return smallFails ? json({ detail: 'Test failure' }, 500) : answer;
    }
    if (hold) await new Promise<void>((done) => whole.push({ path, let: done, signal: request.signal }));
    if (wholeFails) return json({ detail: 'Test failure' }, 500);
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
  onlineManager.setOnline(true);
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

  it('keeps its mark to be read again when the screen is left while the whole list is on its way', async () => {
    await listStock();
    const off = watch();
    await settled();
    hold = true;
    await buy(cable, 6);
    await waitFor(() => expect(whole).toHaveLength(1));
    off();
    await settled();
    expect(held()).toBe('10.000');
    expect(client.getQueryState(key)).toMatchObject({ fetchStatus: 'idle', isInvalidated: true });
  });

  it('never makes a save the server confirmed look refused, whatever goes wrong with the figures', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const heard = vi.fn();
    const offs = [onItemsSaved(() => { throw new Error('Test fault'); }), onItemsSaved(heard)];
    write = async () => json({ id: id(700), purchase_no: 'TST-1', lines: [{ product_id: cable }] });
    await expect(retail.createPurchase({ lines: [] } as never, 'key-fault')).resolves.toMatchObject({ purchase_no: 'TST-1' });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(said).toHaveBeenCalledTimes(1);
    offs.forEach((off) => off());
    said.mockRestore();
  });

  it('asks a bounded number of small reads after a long sale with several shops: the list on screen first, then the shop of the sale', async () => {
    const lines = Array.from({ length: 10 }, (_, n) => id(100 + n));
    lines.forEach((i) => { shelf[i] = { qty: 5, sell: 100 }; });
    await listStock();
    const off = watch();
    const others = [id(502), id(503), id(504)];
    for (const branchId of [...others, shop]) await client.fetchQuery({ queryKey: ['retail', 'products', 'all-active', branchId], queryFn: () => retail.listAllProducts({ branchId }) });
    await client.fetchQuery({ queryKey: ['retail', 'stock', 'all-branches', '', '', false, '', false, false], queryFn: () => retail.listStockAllBranches({}) });
    await settled();
    hold = true;
    asked = [];
    write = async () => { lines.forEach((i) => { shelf[i] = { qty: 4, sell: 100 }; }); return json({ id: sale, branch_id: shop, lines: lines.map((i) => ({ product_id: i })) }); };
    await api.POST('/api/v1/retail/sales', { params: { header: { 'Idempotency-Key': 'key-long' } }, body: {} } as never);
    await settled();
    const small = asked.filter((a) => a.includes('?'));
    expect(small).toHaveLength(MOST_READS);
    expect(small.slice(0, 10)).toEqual(lines.map((i) => `/stock?${code(i)}`));
    expect(held(lines[9])).toBe('4.000');
    const known = figuresOf(client);
    expect([stockScope(shop), itemsScope(shop)].map((s) => known?.again(s).size)).toEqual([0, 0]);
    // The lists that got no small read say so, and are read whole when they are opened.
    expect(others.map((b) => known?.again(itemsScope(b)).size)).toEqual([0, 10, 10]);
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

  it('knows those of a quotation made a sale, whose answer names none, and leaves the making and cancelling of one alone', async () => {
    const quotation = id(650);
    await listStock();
    asked = [];
    write = async () => json({ id: quotation, status: 'open', lines: [{ product_id: cable }] });
    await retail.createQuotation({ lines: [] } as never, 'key-quote');
    await retail.cancelQuotation(quotation, 'Test reason');
    await settled();
    expect(asked).toEqual([]);
    client.setQueryData(['retail', 'quotations', shop, 'open', ''], { pages: [{ items: [{ id: quotation, lines: [{ product_id: cable }] }, { id: id(651), lines: [{ product_id: bulb }] }] }], pageParams: [''] });
    write = async () => { shelf[cable] = { qty: 1, sell: 1000 }; return json({ quotation_id: quotation, sale_id: sale, sale_no: 'TST-S1' }); };
    await retail.convertQuotation(quotation, { payment_method: 'cash' } as never, 'key-convert');
    await settled();
    expect(asked).toEqual([`/stock?${code(cable)}`]);
    expect(held()).toBe('1.000');
  });

  it('knows an item that a list sent in at once added to, by its code, and not from its trial run', async () => {
    await listStock();
    asked = [];
    const rows = [{ line: 1, outcome: 'stock', existing_code: code(cable), qty: '3' }, { line: 2, outcome: 'skipped', existing_code: code(bulb) }, { line: 3, outcome: 'added', code: 'TST-NEW' }];
    write = async () => json({ dry_run: true, rows });
    await retail.importProducts('', true);
    await settled();
    expect(asked).toEqual([]);
    write = async () => { shelf[cable] = { qty: 7, sell: 1000 }; return json({ dry_run: false, rows }); };
    await retail.importProducts('', false);
    await settled();
    expect(asked).toEqual([`/stock?${code(cable)}`]);
    expect(held()).toBe('7.000');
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

describe('the totals of Stores and shops', () => {
  const REST = 'The totals show once the whole list is read again.';
  const totals = () => screen.queryByRole('region', { name: 'Totals' });
  const open = async () => {
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me: { ...me, module_capabilities: { retail: ['branch_roles'] } } as Me, branch: shop }}><StockByLocationPage /></StaffContext.Provider></QueryClientProvider>);
    await waitFor(() => expect(totals()?.textContent).toContain('10,400'));
  };
  const newRow = () => waitFor(() => expect(document.body.textContent).toMatch(/Combined 10\b/));

  it('are not shown beside a new row while the whole list is read, nor after that read failed', async () => {
    await open();
    hold = true;
    await act(() => buy(cable, 6));
    await newRow();
    expect(totals()).toBeNull();
    expect(screen.getByText('Reading the rest of the list again.')).toBeTruthy();
    wholeFails = true;
    hold = false;
    await act(async () => { whole.forEach((w) => w.let()); });
    await screen.findByText(REST);
    expect(totals()).toBeNull();
    expect(screen.queryByText('Reading the rest of the list again.')).toBeNull();
    wholeFails = false;
    await act(() => client.refetchQueries({ queryKey: ['retail', 'stock-by-location'] }));
    await waitFor(() => expect(totals()?.textContent).toContain('15,200'));
    expect(screen.queryByText(REST)).toBeNull();
  });

  it('nor while that read waits for the internet', async () => {
    await open();
    act(() => onlineManager.setOnline(false));
    await act(() => buy(cable, 6));
    await newRow();
    expect(client.getQueryCache().findAll({ queryKey: ['retail', 'stock-by-location'] })[0]?.state.fetchStatus).toBe('paused');
    expect(totals()).toBeNull();
    expect(screen.getByText(REST)).toBeTruthy();
  });

  // Issue #1618: a new filter asks a list of its own, and until it answers the rows of the last one stand there, one of them new.
  const onlyNegative = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Show only negative stock' }));

  it('nor when the filter is changed while the list is behind, until the filtered list is in', async () => {
    await open();
    hold = true;
    await act(() => buy(cable, 6));
    await newRow();
    onlyNegative();
    await settled();
    expect(document.body.textContent).toMatch(/Combined 10\b/);
    expect(totals()).toBeNull();
    // It is being read, so nothing says that it waits.
    expect(screen.queryByText(REST)).toBeNull();
    hold = false;
    await act(async () => { whole.forEach((w) => w.let()); });
    await waitFor(() => expect(totals()?.textContent).toContain('15,200'));
  });

  it('nor when it is changed with no internet, where one line says when they come', async () => {
    await open();
    act(() => onlineManager.setOnline(false));
    await act(() => buy(cable, 6));
    await newRow();
    onlyNegative();
    await settled();
    expect(document.body.textContent).toMatch(/Combined 10\b/);
    expect(totals()).toBeNull();
    expect(screen.getByText(REST)).toBeTruthy();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(totals()?.textContent).toContain('15,200'));
    expect(screen.queryByText(REST)).toBeNull();
  });

  it('come back by themselves after an entry the outbox sent, which no screen asks about', async () => {
    await open();
    await act(() => buy(cable, 6, false));
    await waitFor(() => expect(totals()?.textContent).toContain('15,200'));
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

  // Issue #1618: a long delivery reads its first items one by one, and the rest wait for the whole copy. Sell shows one way to find an item at a
  // time, so each is drawn alone: none may lean on another one asking for the copy.
  const many = Array.from({ length: MOST_ITEMS + 5 }, (_, n) => id(100 + n));
  const [first, last] = [100, 121];
  type View = 'search' | 'pictures' | 'offline search';
  async function sell(view: View, opened = true) {
    many.forEach((i) => { shelf[i] = { qty: 0, sell: 100 }; });
    const svc = oneShop();
    const make = () => svc;
    const added = vi.fn();
    function Sell({ open }: { open: boolean }) {
      const offline = useOfflineSupport(me, true, make, client);
      return (
        <StaffContext.Provider value={{ me, branch: shop }}><OfflineProvider value={offline}>
          <p data-testid="copy">{offline?.catalogue?.products[shop]?.length}</p>
          {open && view === 'search' && <ProductPicker id="sale-search" branchId={shop} warnStock onAdd={added} />}
          {open && view === 'pictures' && <PictureGrid branchId={shop} onAdd={added} />}
          {open && view === 'offline search' && <OfflineProductPicker branchId={shop} onAdd={added} />}
        </OfflineProvider></StaffContext.Provider>
      );
    }
    const tree = (open: boolean) => <QueryClientProvider client={client}><Sell open={open} /></QueryClientProvider>;
    const { rerender } = render(tree(opened));
    await waitFor(() => expect(screen.getByTestId('copy').textContent).toBe('27'));
    await settled();
    /** What the screen says of one item: its row in the search, or its picture. */
    const item = async (n: number): Promise<HTMLElement> => {
      if (view === 'pictures') return screen.getByRole('button', { name: new RegExp(`^Test item ${n},`) });
      if (!screen.queryByRole('combobox')) act(() => void openItemPicker('sale-search'));
      fireEvent.change(screen.getByRole('combobox'), { target: { value: code(id(n)) } });
      await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining(`Test item ${n} `)]));
      return screen.getByRole('option');
    };
    const says = async (n: number) => (await item(n)).textContent;
    return { item, says, added, open: () => rerender(tree(true)) };
  }
  /** The delivery, as the outbox sends one: no screen asks for anything after it. The whole copy does not come until the test lets it. */
  async function deliver() {
    hold = true;
    write = async () => { many.forEach((i) => { shelf[i] = { qty: 7, sell: 100 }; }); return json({ id: id(700), lines: many.map((i) => ({ product_id: i })) }); };
    await act(async () => { await retail.createPurchase({ lines: [] } as never, 'key-long-delivery'); });
  }

  it.each([
    { view: 'search' as View, when: 'open before the delivery', opened: true },
    { view: 'search' as View, when: 'opened after it', opened: false },
    { view: 'pictures' as View, when: 'open before the delivery', opened: true },
    { view: 'pictures' as View, when: 'opened after it', opened: false },
  ])('the $view of Sell, $when, says Reading again for an item left out, never Out, and has the copy read', async ({ view, opened }) => {
    const { item, says, added, open } = await sell(view, opened);
    if (opened) expect(await says(last)).toContain('Out');
    await deliver();
    await settled();
    open();
    await waitFor(async () => expect(await says(last)).toContain('Reading again'));
    expect(await says(last)).not.toContain('Out');
    expect(await says(first)).not.toContain('Reading again');
    // Put on the sale now, its line says nothing by the old number, now or later.
    fireEvent.click(await item(last));
    expect(added.mock.calls[0]?.[0]).toMatchObject({ id: id(last), qty: undefined });
    await waitFor(() => expect(whole.some((w) => w.path === '/products')).toBe(true));
    hold = false;
    await act(async () => { whole.forEach((w) => w.let()); });
    await waitFor(async () => expect(await says(last)).not.toContain('Reading again'));
    expect(await says(last)).not.toContain('Out');
    if (view === 'search') expect(await says(last)).toContain('7 pieces');
    // Once it is read, nothing goes on asking for it.
    const before = asked.length;
    await settled();
    expect(asked).toHaveLength(before);
  }, 20_000);

  const copiesRead = () => asked.filter((a) => a === '/products').length;

  // Nothing here looks at the numbers: it fails only when the screen itself does not ask for the copy.
  it.each([
    { view: 'search' as View, when: 'open before the delivery', opened: true },
    { view: 'search' as View, when: 'opened after it', opened: false },
    { view: 'pictures' as View, when: 'open before the delivery', opened: true },
    { view: 'pictures' as View, when: 'opened after it', opened: false },
  ])('the $view of Sell, $when, asks for the copy by itself after a delivery the outbox sent', async ({ view, opened }) => {
    const { open } = await sell(view, opened);
    asked = [];
    await deliver();
    await settled();
    open();
    await waitFor(() => expect(copiesRead()).toBe(1));
  });

  it.each([
    { what: 'one item switched off whose small read was lost', long: false },
    { what: 'a long delivery with items switched off past the first 20', long: true },
  ])('after $what, a sale reads the copy once, not once for the item that left it too', async ({ long }) => {
    const { open } = await sell('pictures');
    if (long) {
      off = new Set([id(121), id(122)]);
      await deliver();
      await act(async () => { hold = false; whole.forEach((w) => w.let()); });
    } else {
      off = new Set([bulb]);
      smallFails = true;
      await act(() => buy(bulb, 1));
    }
    open();
    await settled();
    await settled();
    smallFails = false;
    // The item is still waited for, and the copy does not hold it any more.
    expect(figuresOf(client)?.again(itemsScope(shop)).size).toBe(long ? 2 : 1);
    expect(screen.getByTestId('copy').textContent).toBe(long ? '25' : '26');
    for (let n = 0; n < 3; n++) {
      asked = [];
      await act(() => buy(cable, -1));
      await settled();
      await settled();
      expect(copiesRead()).toBe(1);
    }
  });

  it('tries a copy that could not be read once more after a while, and then leaves it to the next save', async () => {
    const { says } = await sell('pictures');
    await deliver();
    await settled();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    asked = [];
    wholeFails = true;
    await act(async () => { hold = false; whole.forEach((w) => w.let()); });
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await wait(COPY_AGAIN_MS - 1000);
    expect(copiesRead()).toBe(0);
    await wait(1500);
    expect(copiesRead()).toBe(1);
    await wait(COPY_AGAIN_MS * 6);
    expect(copiesRead()).toBe(1);
    expect(await says(last)).toContain('Reading again');
    wholeFails = false;
    await act(() => buy(cable, 1, false));
    await wait(100);
    await waitFor(async () => expect(await says(last)).not.toContain('Reading again'));
  }, 20_000);

  it('the search of Sell with no internet says it too, by the number the copy still has', async () => {
    const { item, says, added } = await sell('offline search');
    expect(await says(last)).toContain('Out of stock');
    await deliver();
    await waitFor(async () => expect(await says(last)).toContain('0 pieces. Reading again'));
    expect(await says(last)).not.toContain('Out of stock');
    expect(await says(first)).toContain('7 pieces');
    fireEvent.click(await item(last));
    expect(added).toHaveBeenLastCalledWith(expect.objectContaining({ id: id(last), qty: undefined }));
  }, 20_000);

  it('says it in the list under the search of a wide screen, and on the page of an item shown from the phone', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    shelf[bulb] = { qty: 0, sell: 500 };
    const product = { id: bulb, ...line(bulb) };
    render(
      <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: shop }}>
        <ProductPicker id="test-search" branchId={shop} warnStock onAdd={() => undefined} />
        <ItemOnPhone branchId={shop} onChanging={() => undefined} saved={{ product, added: false, noServerId: false, sent: false, shops: [{ id: shop, name: 'Test Shop', qty: '0.000' }], at: Date.now() }} />
      </StaffContext.Provider></QueryClientProvider>,
    );
    const page = () => screen.getByTestId('item-on-phone').textContent;
    fireEvent.change(screen.getByRole('combobox'), { target: { value: code(bulb) } });
    const row = async () => (await screen.findByRole('option')).textContent;
    expect(await row()).toContain('Out of stock');
    expect(page()).not.toContain('Reading again');
    smallFails = true;
    await act(() => buy(bulb, 5, false));
    await waitFor(async () => expect(await row()).toContain('Reading again'));
    expect(await row()).not.toContain('Out of stock');
    expect(page()).toContain('Reading again');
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

  /** A copy on its way, asked for and not answered: how to let it come, and how to wait for it. */
  const copying = async (svc: OfflineServices, before: () => void = () => undefined) => {
    const make = () => svc;
    const { result } = renderHook(() => useOfflineSupport(me, true, make, client));
    await waitFor(() => expect(inCopy(result.current?.catalogue)?.qty).toBe('4.000'));
    await settled();
    before();
    hold = true;
    let done!: Promise<void>;
    act(() => { done = result.current?.refresh() as Promise<void>; });
    /** Answers the reads on their way and waits for the next one. */
    const next = async () => {
      const now = whole.splice(0);
      await act(async () => { now.forEach((w) => w.let()); });
      await waitFor(() => expect(whole.length).toBeGreaterThan(0));
    };
    const finish = () => act(async () => {
      hold = false;
      whole.splice(0).forEach((w) => w.let());
      await done;
    });
    await waitFor(() => expect(whole.length).toBeGreaterThan(0));
    return { shown: (item = cable) => result.current?.catalogue?.products[shop]?.find((p) => p.id === item)?.qty, stored: async () => inCopy(await svc.store.catalogue(result.current?.scope ?? ''))?.qty, next, finish };
  };
  /** The shops of the copy, read one after another. */
  const oneShop = (over: Partial<OfflineServices['source']> = {}) => {
    const { products } = browserServices().source;
    return services({ products: (branchId, cursor) => (branchId === shop ? products(branchId, cursor) : Promise.resolve({ items: [] })), ...over });
  };

  it('nor lets the copy read a second time take back a save made while that one was on its way', async () => {
    const copy = await copying(oneShop());
    smallFails = true;
    await act(() => buy(cable, 6, false));
    await settled();
    // The first copy does not know of the save, and neither does the phone, so it is read once more.
    await copy.next();
    smallFails = false;
    write = async () => { shelf[cable] = { qty: 3, sell: 1000 }; return json({ id: sale, lines: [{ product_id: cable }] }); };
    await act(async () => { await api.POST('/api/v1/retail/sales', { params: { header: { 'Idempotency-Key': 'key-b' } }, body: {} } as never); });
    await waitFor(() => expect(copy.shown()).toBe('3.000'));
    // The second copy was read when there were 10.
    await copy.finish();
    expect([copy.shown(), await copy.stored()]).toEqual(['3.000', '3.000']);
  });

  it('reads the copy again a few times at most', async () => {
    let reads = 0;
    const { products } = browserServices().source;
    const copy = await copying(oneShop({ products: async (branchId, cursor) => {
      if (branchId !== shop) return { items: [] };
      reads += 1;
      return products(branchId, cursor);
    } }));
    reads = 1;
    smallFails = true;
    // A save during every read, none of whose items could be read on its own.
    await act(() => buy(cable, 1, false));
    for (let n = 1; n < COPY_TRIES; n++) {
      await copy.next();
      await act(() => buy(cable, 1, false));
    }
    await copy.finish();
    expect(reads).toBe(COPY_TRIES);
    expect(copy.shown()).toBe(`${3 + COPY_TRIES}.000`);
  });

  it('keeps the copy that came when the one read after it fails', async () => {
    let reads = 0;
    const { products } = browserServices().source;
    const copy = await copying(oneShop({ products: async (branchId, cursor) => {
      if (branchId !== shop) return { items: [] };
      reads += 1;
      if (reads > 2) throw new Error('Test failure');
      return products(branchId, cursor);
    } }), () => { shelf[bulb] = { qty: 20, sell: 500 }; });
    smallFails = true;
    await act(() => buy(cable, 6, false));
    await copy.finish();
    expect(reads).toBe(3);
    expect([copy.shown(), copy.shown(bulb)]).toEqual(['4.000', '20.000']);
  });

  it('writes the copy a few times for a save of many items, not once for each', async () => {
    const many = Array.from({ length: MOST_ITEMS }, (_, n) => id(100 + n));
    many.forEach((i) => { shelf[i] = { qty: 1, sell: 100 }; });
    const svc = oneShop();
    const make = () => svc;
    const { result } = renderHook(() => useOfflineSupport(me, true, make, client));
    await waitFor(() => expect(result.current?.catalogue?.products[shop]).toHaveLength(MOST_ITEMS + 2));
    await settled();
    const real = svc.store.putCatalogue;
    const puts = vi.spyOn(svc.store, 'putCatalogue').mockImplementation(async (...args) => {
      await new Promise((done) => { setTimeout(done, 20); });
      await real(...args);
    });
    write = async () => { many.forEach((i) => { shelf[i] = { qty: 8, sell: 100 }; }); return json({ id: id(700), lines: many.map((i) => ({ product_id: i })) }); };
    await act(async () => { await retail.createPurchase({ lines: [] } as never, 'key-many'); });
    await waitFor(async () => expect((await svc.store.catalogue(result.current?.scope ?? ''))?.products[shop]?.filter((p) => p.qty === '8.000')).toHaveLength(MOST_ITEMS));
    expect(puts.mock.calls.length).toBeLessThan(5);
  });

  it('goes on saying Reading again on Items while the row there is the copy, with the price from before the save', async () => {
    const svc = oneShop();
    const make = () => svc;
    function Layout({ open }: { open: boolean }) {
      const offline = useOfflineSupport(me, true, make, client);
      return <StaffContext.Provider value={{ me, branch: shop }}><OfflineProvider value={offline}>{open && <ProductsPage />}<p data-testid="copy">{inCopy(offline?.catalogue)?.qty}</p><button type="button" onClick={() => void offline?.refresh()}>Test refresh</button></OfflineProvider></StaffContext.Provider>;
    }
    const tree = (open: boolean) => <QueryClientProvider client={client}><Layout open={open} /></QueryClientProvider>;
    const { rerender } = render(tree(false));
    await waitFor(() => expect(screen.getByTestId('copy').textContent).toBe('4.000'));
    await settled();
    hold = true;
    rerender(tree(true));
    // The server's list does not come, so Items shows what is on the phone.
    await screen.findByTestId('phone-list', {}, { timeout: SLOW_AFTER_MS + 2000 });
    const row = () => screen.getByRole('button', { name: /Test cable/ });
    expect(row().textContent).toContain('1,000');
    write = async () => { shelf[cable] = { qty: 10, sell: 1500 }; return json({ id: cable, sell_minor: 1500 }); };
    await act(async () => { await api.PATCH('/api/v1/retail/products/{product_id}', { params: { path: { product_id: cable } }, body: {} } as never); });
    await waitFor(() => expect(row().querySelector('.list-row-amount')?.textContent).toMatch(/^10\b/));
    expect(row().textContent).toContain('1,000');
    expect(row().textContent).toContain('Reading again');
    expect(screen.getByRole('button', { name: /Test item 2/ }).textContent).not.toContain('Reading again');
    // The next whole copy has the new price.
    whole = whole.filter((w) => w.path !== '/products');
    act(() => screen.getByRole('button', { name: 'Test refresh' }).click());
    await waitFor(() => expect(whole.some((w) => w.path === '/products')).toBe(true));
    await act(async () => { whole.filter((w) => w.path === '/products').at(-1)?.let(); });
    await waitFor(() => expect(row().textContent).toContain('1,500'));
    expect(row().textContent).not.toContain('Reading again');
  });

  it('says Reading again on Items with no shop chosen too, and on the cards of a wide screen', () => {
    const product = { id: cable, ...line(cable) };
    render(
      <QueryClientProvider client={client}>
        <ItemLines items={[product]} columns={{ stock: false, price: true }} levels={{ again: new Set([cable]) }} onOpen={() => undefined} />
        <ul><ProductCard product={product} again showCost={false} canPrice={false} onEdit={() => undefined} onPrice={() => undefined} /></ul>
      </QueryClientProvider>,
    );
    expect(screen.getAllByText('Reading again')).toHaveLength(2);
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
