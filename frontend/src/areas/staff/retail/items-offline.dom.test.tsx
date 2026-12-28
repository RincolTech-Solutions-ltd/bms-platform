// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Product } from '../../../api/retail';
import type { components } from '../../../api/schema';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { OfflineProvider } from '../../../offline/offline-context';
import type { Catalogue } from '../../../offline/store';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';

// Items from the phone's own copy (issue #1597): with no internet, on a weak signal and after a read that failed, the page shows the items
// this phone holds, narrowed as the server would, until the server's answer takes their place. Every name and amount is invented.

configure({ asyncUtilTimeout: 6000 });
vi.setConfig({ testTimeout: 30_000 });

const listCatalogue = vi.fn();
const listCategories = vi.fn();
const listUnits = vi.fn();
const getProduct = vi.fn();
const editPrices = vi.fn();
const never = () => new Promise(() => undefined);

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCatalogue: (q: unknown) => listCatalogue(q),
      listCategories: () => listCategories(),
      listUnits: () => listUnits(),
      getProduct: (id: string) => getProduct(id),
      editPrices: (...sent: unknown[]) => editPrices(...sent),
      priceHistory: () => Promise.resolve([]),
      listStock: () => Promise.resolve([]),
      findByBarcode: () => new Promise(() => undefined),
    },
  };
});

let opened = '';
const itemStock = vi.fn();
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, getRouteApi: (id: string) => (id === '/staff/retail/items/$productId' ? { useParams: () => ({ productId: opened }), useSearch: () => ({}) } : real.getRouteApi(id as never)) };
});
vi.mock('../../../api/item-page', async (original) => {
  const real = await original<typeof import('../../../api/item-page')>();
  return { ...real, itemPageApi: { ...real.itemPageApi, item: (id: string) => itemStock(id) } };
});

const { router: appRouter } = await import('../../../app/router');
const { ProductsPage } = await import('./catalogue-products');
const { ItemPage } = await import('./item-page');
const { StockPage } = await import('./stock');
const { DELETED_NOT_KEPT, NEW_NOT_SENT, REST_NEEDS_NET, SENT_NOT_READ, SLOW_AFTER_MS, phoneListWords } = await import('./phone-items');
const { readChip, writeChip } = await import('./phone-find-state');
const { RetailError } = await import('../../../api/retail');

const admin = { ...mockMe('admin') } as Me;
const [one = '', two = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const CATEGORIES = [
  { id: 'c1', name: 'Test Cables', active: true, product_count: 900, version: 1 },
  { id: 'c2', name: 'Test Lighting', active: true, product_count: 800, version: 1 },
];

const cable = (n: number, qty: string): Product => ({
  id: `p${n}`, code: `CB-${String(n).padStart(4, '0')}`, description: `Test cable ${String(n).padStart(3, '0')}`, category: 'Test Cables', category_id: 'c1',
  unit: 'roll', unit_id: 'u1', qty, sell_minor: 2000 + n, cost_minor: 1111, version: 3, active: true,
});
const bulb = (qty: string): Product => ({
  id: 'b1', code: 'LG-0001', description: 'Test bulb', category: 'Test Lighting', category_id: 'c2', unit: 'piece', unit_id: 'u2', qty, sell_minor: 6000, cost_minor: 4444, version: 2, active: true,
  barcodes: [{ code: '5012345678900', format: 'ean13' }],
});
const SOME = 120;
const shopItems = (qty: string) => [...Array.from({ length: SOME }, (_, i) => cable(i + 1, qty)), bulb(qty)];
const copyOf = (products: Record<string, Product[]>): Catalogue => ({ pricesAsOf: '2026-04-01T07:30:00Z', readAt: Date.parse('2026-04-01T07:30:00Z'), products, customers: [] });
const COPY = copyOf({ [one]: shopItems('7.000'), [two]: shopItems('9.000') });

interface Setup { online?: boolean; copy?: Catalogue | null; branch?: string; me?: Me; path?: string; page?: ReactNode; /** How many times a failed read is tried again: the app's own is 1 (main.tsx). */ retry?: number; send?: () => Promise<{ status: number; body: unknown }>; kept?: (client: QueryClient) => void }

function show({ online = false, copy = COPY, branch = one, me = admin, path = '/staff/retail/catalogue/products', page = <ProductsPage />, send, retry, kept }: Setup = {}) {
  onlineManager.setOnline(online);
  window.history.replaceState({}, '', path);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: retry ?? false } } });
  kept?.(client);
  const offline = testOffline(me, { online, catalogue: copy, ...(send ? { deps: { send } } : {}) });
  const tree = (support: typeof offline) => (
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={support}>{page}</OfflineProvider></StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>
  );
  const { rerender } = render(tree(offline));
  /** The phone reads its copy again. */
  const readAgain = (catalogue: Catalogue) => rerender(tree(offline && { ...offline, catalogue }));
  return { client, offline, readAgain };
}

const rows = () => within(screen.getByRole('list', { name: 'Items', hidden: true })).getAllByRole('button', { hidden: true }).map((b) => b.textContent ?? '');
const chips = () => within(screen.getByRole('group', { name: 'Filters', hidden: true })).getAllByRole('button', { hidden: true }).map((b) => `${b.getAttribute('aria-pressed') === 'true' ? '+' : ''}${b.textContent}`);
const tapChip = (name: RegExp) => fireEvent.click(within(screen.getByRole('group', { name: 'Filters' })).getByRole('button', { name }));
const type = (text: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });
const choose = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
  fireEvent.click(await screen.findByRole('radio', { name }));
};
const note = () => screen.findByTestId('phone-list');
const NOT_HERE = /not on this phone yet/;

beforeEach(() => {
  localStorage.clear();
  listCatalogue.mockImplementation(never);
  listCategories.mockResolvedValue(CATEGORIES);
  listUnits.mockResolvedValue([{ id: 'u1', name: 'roll', active: true, version: 1 }, { id: 'u2', name: 'piece', active: true, version: 1 }]);
  getProduct.mockImplementation(never);
  itemStock.mockImplementation(never);
  editPrices.mockImplementation(async (_id: string, _version: number, body: { sell_minor: number }) => ({ ...bulb('7.000'), ...body, version: 3 }));
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const f of [listCatalogue, listCategories, listUnits, getProduct, editPrices, itemStock]) f.mockReset();
});

/** An item added on this phone, waiting to be sent. */
const addLamp = (offline: ReturnType<typeof testOffline>, kind: 'item' | 'quick-add' = 'item', more: object = {}, code = 'New item') => act(async () => {
  await offline?.engine.queue({
    id: 'new-1', scope: offline.scope, key: 'new-1', occurredAt: '2026-04-01T08:00:00Z', branchId: one, branchName: 'Test Shop', totalMinor: 0, lines: [], provisionalNo: 'OFF-1', state: 'queued', attempts: 0, nextAttemptAt: Date.now() + 1e9,
    entry: { kind, path: `/api/v1/retail/${kind === 'item' ? 'products' : 'quick-add'}`, body: {}, newItem: { id: 'new-1', code, description: 'Test new lamp', category_id: 'c2', category: 'Test Lighting', unit: 'piece', sell_minor: 900, active: true, qty: '0', version: 1 } }, ...more,
  } as never);
});
const withCategories = (client: QueryClient) => client.setQueryData(['retail', 'catalogue', 'categories'], CATEGORIES);

describe('Items with no internet', () => {
  it('shows the chosen shop\'s items from the phone, with its stock, and says from when', async () => {
    show();
    expect((await note()).textContent).toMatch(/^No internet, so this is the list saved on this phone at .+ on 1 Apr\.$/);
    expect(rows()[0]).toContain('Test cable 001');
    expect(rows()[0]).toContain('7');
    expect(screen.queryByText(NOT_HERE)).toBeNull();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('shows 50 at a time, and every one in the end', async () => {
    show();
    await note();
    expect(rows()).toHaveLength(50);
    fireEvent.click(screen.getByRole('button', { name: 'Show more items' }));
    expect(rows()).toHaveLength(100);
    fireEvent.click(screen.getByRole('button', { name: 'Show more items' }));
    expect(rows()).toHaveLength(SOME + 1);
    expect(screen.queryByRole('button', { name: 'Show more items' })).toBeNull();
  });

  it('in all shops shows each item once, with no stock of one shop', async () => {
    show({ branch: ALL_BRANCHES });
    await note();
    type('bulb');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain('6,000');
    expect(rows()[0]).not.toMatch(/\b[79]\b/);
  });

  it('says the stock is not known at a shop the phone has no copy of', async () => {
    show({ branch: two, copy: copyOf({ [one]: [bulb('7.000')] }) });
    await note();
    expect(rows()[0]).toContain('Not known yet');
  });

  it('searches by the start of a word and by barcode, and says what is not on the phone', async () => {
    show();
    await note();
    type('bul');
    await waitFor(() => expect(rows()).toHaveLength(1));
    type('ulb');
    expect(await screen.findByText('No item called "ulb" on this phone.')).toBeTruthy();
    type('5012345678900');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain('Test bulb');
  });

  it('narrows by a category chip, whose count is the number of rows it shows', async () => {
    show({ kept: withCategories });
    await note();
    expect(chips()).toEqual([`Test Cables ${SOME}`, 'Test Lighting 1']);
    tapChip(/^Test Lighting/);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(chips()).toEqual(['+Test Lighting 1', `Test Cables ${SOME}`]);
  });

  it('has the chips of its own items when the categories were never read here', async () => {
    show();
    await note();
    expect(chips()).toEqual([`Test Cables ${SOME}`, 'Test Lighting 1']);
    tapChip(/^Test Lighting/);
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  it('still remembers a category the phone\'s copy has no item of', async () => {
    writeChip('items', 'c9');
    show();
    await note();
    expect(chips()).toEqual([`Test Cables ${SOME}`, 'Test Lighting 1']);
    expect(readChip('items')).toBe('c9');
  });

  it('says no count for a category it has only from the phone, over a list the server gave', async () => {
    show({ kept: (client) => client.setQueryData(['retail', 'catalogue', 'products', '', '', '', 'active', one], { pages: [{ items: [bulb('5.000')] }], pageParams: [''] }) });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(chips()).toEqual(['Test Cables', 'Test Lighting']);
  });

  it('narrows to one unit, by name though the units were never read here', async () => {
    show({ path: '/staff/retail/catalogue/products?unit=u2' });
    await note();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(chips()[0]).toBe('+Unit: piece');
  });

  it('says plainly that the phone has no deleted items, and never that there are none', async () => {
    show();
    await note();
    await choose('Deleted only');
    expect(await screen.findByText(DELETED_NOT_KEPT)).toBeTruthy();
    expect(screen.queryByText(/No items found/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Items', hidden: true })).toBeNull();
    expect(chips().some((c) => /\d/.test(c))).toBe(false);
    fireEvent.click(await screen.findByRole('radio', { name: 'Show deleted too' }));
    await waitFor(() => expect(rows()).toHaveLength(50));
    expect(screen.getByText(DELETED_NOT_KEPT)).toBeTruthy();
  });

  it('keeps an answer kept from before, and goes on past its first page from the phone', async () => {
    show({ kept: (client) => client.setQueryData(['retail', 'catalogue', 'products', '', '', '', 'active', one], { pages: [{ items: shopItems('5.000').slice(0, 50), next_cursor: 'n' }], pageParams: [''] }) });
    await waitFor(() => expect(rows()).toHaveLength(50));
    expect(screen.queryByTestId('phone-list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show more items' }));
    await note();
    expect(rows()).toHaveLength(100);
  });

  it('shows an item added on this phone, its stock not known, and opens it', async () => {
    const { offline } = show();
    await note();
    await addLamp(offline);
    await waitFor(() => expect(rows()[0]).toContain('Test new lamp'));
    expect(rows()[0]).toContain('Not known yet');
    fireEvent.click(screen.getByRole('button', { name: /Test new lamp/ }));
    expect(await screen.findByText(NEW_NOT_SENT)).toBeTruthy();
    // Back online and not sent yet: the server does not know it, so it is still not asked.
    await act(async () => { offline?.connectivity.set(true); onlineManager.setOnline(true); });
    expect(screen.getByText(NEW_NOT_SENT)).toBeTruthy();
    expect(getProduct).not.toHaveBeenCalledWith('new-1');
  });

  it('opens an item on what the phone has, with its price to change', async () => {
    show();
    await note();
    type('bulb');
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /Test bulb/ }));
    const item = await screen.findByTestId('item-on-phone');
    expect(item.textContent).toContain('6,000');
    expect(item.textContent).toContain('4,444');
    expect(item.textContent).toMatch(/In stock at .+: 7 /);
    expect(item.textContent).toContain(REST_NEEDS_NET);
    expect(within(item).getByRole('button', { name: /^Change the price/ })).toBeTruthy();
  });

  it('never shows a buying price to a person without the right, even one the copy holds', async () => {
    const seller = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.profit.read' && p !== 'retail.cost.read'), roles: [] } as Me;
    show({ me: seller });
    await note();
    fireEvent.click(screen.getByRole('button', { name: /Test cable 001/ }));
    const item = await screen.findByTestId('item-on-phone');
    expect(item.textContent).toContain('2,001');
    expect(item.textContent).not.toContain('1,111');
  });

  it('shows the stock only of a shop the person may read the stock of, and no price to change without the right to', async () => {
    const held = admin.permission_scopes ?? {};
    const other = { ...held, 'retail.stock.read': { all_branches: false, branch_ids: [two] } };
    const seller = { ...admin, roles: [], permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.price.edit'), permission_scopes: other } as unknown as Me;
    show({ me: seller });
    await note();
    fireEvent.click(screen.getByRole('button', { name: /Test cable 001/ }));
    const item = await screen.findByTestId('item-on-phone');
    expect(item.textContent).toContain('2,001');
    expect(item.textContent).not.toMatch(/In stock at/);
    expect(within(item).queryByRole('button', { name: /^Change the price/ })).toBeNull();
  });

  it.each([['no copy at all', null], ['a person who sells nowhere', copyOf({})]])('says the list is not on the phone with %s', async (_name, copy) => {
    show({ copy });
    expect(await screen.findByText(NOT_HERE)).toBeTruthy();
    expect(screen.queryByText(/No items found/)).toBeNull();
  });
});

const noReasons = { ...admin, require_change_reasons: false } as Me;
type Shown = ReturnType<typeof show>;
const backOnline = ({ offline }: Shown) => act(async () => { offline?.connectivity.set(true); onlineManager.setOnline(true); });
/** A read that answers when the test says so, and at once from then on. */
function later(read: typeof getProduct) {
  const waiting: ((item: unknown) => void)[] = [];
  read.mockImplementation(() => new Promise((resolve) => { waiting.push(resolve); }));
  return async (item: unknown) => {
    expect(waiting.length).toBeGreaterThan(0);
    read.mockResolvedValue(item);
    await act(async () => waiting.forEach((resolve) => resolve(item)));
  };
}
const priceBox = () => screen.getByLabelText(/^Selling price/) as HTMLInputElement;
/** The item's price sheet, opened with no internet, with a new price typed and not saved. */
async function typePrice() {
  fireEvent.click(within(await screen.findByTestId('item-on-phone')).getByRole('button', { name: /^Change the price/ }));
  await screen.findByRole('dialog', { name: 'Change the price' });
  fireEvent.change(priceBox(), { target: { value: '6500' } });
}
const savePrice = () => fireEvent.submit(priceBox().closest('form') as HTMLFormElement);

describe('a price typed with no internet, when the internet comes back', () => {
  it('stays on Items as the server\'s item arrives, is saved online, and then the server\'s item shows', async () => {
    const answer = later(getProduct);
    const shown = show({ me: noReasons });
    await note();
    type('bulb');
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /Test bulb/ }));
    await typePrice();
    await backOnline(shown);
    expect(priceBox().value).toBe('6,500');
    // The server's own item is in, and still nothing typed is taken away.
    await answer({ ...bulb('7.000'), description: 'Test bulb from the server' });
    expect(shown.client.getQueryData(['retail', 'product', 'b1'])).toBeTruthy();
    expect(priceBox().value).toBe('6,500');
    savePrice();
    await waitFor(() => expect(editPrices).toHaveBeenCalledWith('b1', 2, { sell_minor: 6500, reason: '' }, expect.any(String)));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByTestId('item-on-phone')).toBeNull();
    expect(await screen.findByDisplayValue('Test bulb from the server')).toBeTruthy();
  });

  it('stays on the item\'s own page until its sheet is closed', async () => {
    opened = 'b1';
    const answer = later(itemStock);
    const shown = show({ page: <ItemPage />, path: '/staff/retail/items/b1' });
    await typePrice();
    await backOnline(shown);
    expect(priceBox().value).toBe('6,500');
    await answer({ product_id: 'b1', description: 'Test bulb', unit: 'piece', total_qty: '3.000', shops: [] });
    expect(shown.client.getQueryData(['retail', 'item-stock', 'b1'])).toBeTruthy();
    expect(priceBox().value).toBe('6,500');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('item-on-phone')).toBeNull());
    expect(await screen.findByText('Every movement, newest first')).toBeTruthy();
  });

  it('stays in the price form of a laptop while the server\'s item is on its way', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const shown = show({ me: noReasons });
    await note();
    type('bulb');
    fireEvent.click(await screen.findByRole('button', { name: 'Change the price of Test bulb' }));
    const box = () => screen.getByLabelText(/^New selling price/) as HTMLInputElement;
    await waitFor(() => expect(box()).toBeTruthy());
    fireEvent.change(box(), { target: { value: '6500' } });
    await backOnline(shown);
    expect(box().value).toBe('6,500');
    fireEvent.submit(box().closest('form') as HTMLFormElement);
    await waitFor(() => expect(editPrices).toHaveBeenCalledWith('b1', 2, { sell_minor: 6500, reason: '' }, expect.any(String)));
  });
});

const ANSWERS = {
  item: { id: 'real-1', code: 'LG-0002', description: 'Test new lamp' } satisfies components['schemas']['RetailProduct'],
  // Quick add has no id of its own: the item is product_id.
  'quick-add': { product_id: 'real-1', code: 'LG-0002', description: 'Test new lamp', item_made: true, category_made: false, unit_made: false } satisfies components['schemas']['RetailQuickAdd'],
};
describe.each(['item', 'quick-add'] as const)('an item added on this phone (%s), once it was sent', (kind) => {
  const send = async () => ({ status: 201, body: ANSWERS[kind] });
  const lamp: Product = { ...bulb('4.000'), id: 'real-1', code: 'LG-0002', description: 'Test new lamp' };

  it('is no longer called not sent on Items, and is asked for by the id the server gave it', async () => {
    const answer = later(getProduct);
    const shown = show({ send });
    await note();
    await addLamp(shown.offline, kind);
    fireEvent.click(await screen.findByRole('button', { name: /Test new lamp/ }));
    expect(await screen.findByText(NEW_NOT_SENT)).toBeTruthy();
    await backOnline(shown);
    await act(async () => { await shown.offline?.engine.syncNow(); });
    expect(screen.queryByText(NEW_NOT_SENT)).toBeNull();
    await waitFor(() => expect(getProduct).toHaveBeenCalledWith('real-1'));
    // On a weak signal it is what the phone has of it, and its price cannot be changed without the server's version.
    const item = await screen.findByTestId('item-on-phone');
    expect(item.textContent).toContain('Test new lamp');
    expect(item.textContent).toContain(REST_NEEDS_NET);
    // The phone's copy has the real item now, and the temporary id is in neither list.
    shown.readAgain(copyOf({ [one]: [lamp] }));
    expect(screen.getByTestId('item-on-phone').textContent).toMatch(/In stock at .+: 4 /);
    await answer({ ...lamp, description: 'Test lamp from the server' });
    expect(await screen.findByDisplayValue('Test lamp from the server')).toBeTruthy();
    expect(getProduct).not.toHaveBeenCalledWith('new-1');
  });

  it('is asked for on its own page by the id the server gave it, and never by the temporary one', async () => {
    opened = 'new-1';
    itemStock.mockImplementation(async (id: string) => {
      if (id !== 'real-1') throw new RetailError('Item not found.', 404);
      return { product_id: 'real-1', description: 'Test new lamp', unit: 'piece', total_qty: '4.000', shops: [] };
    });
    const shown = show({ page: <ItemPage />, path: '/staff/retail/items/new-1', send });
    await addLamp(shown.offline, kind);
    expect(await screen.findByText(NEW_NOT_SENT)).toBeTruthy();
    await backOnline(shown);
    // Online and not sent yet: the server does not know it, which is never said as an item not found.
    expect(screen.getByText(NEW_NOT_SENT)).toBeTruthy();
    expect(screen.queryByText('Item not found.')).toBeNull();
    itemStock.mockClear();
    await act(async () => { await shown.offline?.engine.syncNow(); });
    expect(await screen.findByText('Every movement, newest first')).toBeTruthy();
    shown.readAgain(copyOf({ [one]: [lamp] }));
    expect(screen.getByText('Every movement, newest first')).toBeTruthy();
    expect(new Set(itemStock.mock.calls.map(([id]) => id))).toEqual(new Set(['real-1']));
  });
});

describe('a Quick add sent before the app kept the server\'s id', () => {
  const old = { state: 'sent', sentAt: Date.now(), recorded: { id: '', waiting: false } };
  const lamp: Product = { ...bulb('4.000'), id: 'real-1', code: 'LG-0002', description: 'Test new lamp' };

  it('is said to be sent, is never asked for by its temporary id, and is one item once the phone has read its list', async () => {
    opened = 'new-1';
    const shown = show({ online: true, page: <><ItemPage /><ProductsPage /></>, path: '/staff/retail/items/new-1' });
    await addLamp(shown.offline, 'quick-add', old, 'LG-0002');
    itemStock.mockClear();
    expect(await screen.findByText(SENT_NOT_READ)).toBeTruthy();
    expect(screen.queryByText(NEW_NOT_SENT)).toBeNull();
    await note();
    expect(rows()).toHaveLength(50);
    shown.readAgain(copyOf({ [one]: [lamp] }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain('4');
    await waitFor(() => expect(itemStock).toHaveBeenCalledWith('real-1'));
    expect(itemStock).not.toHaveBeenCalledWith('new-1');
    expect(screen.queryByText(SENT_NOT_READ)).toBeNull();
  });
});

it('an item not sent yet is not asked of the server when its own page is opened online', async () => {
  opened = 'b1';
  const shown = show({ online: true, page: <ItemPage />, path: '/staff/retail/items/b1' });
  await addLamp(shown.offline);
  opened = 'new-1';
  shown.readAgain(COPY);
  expect(await screen.findByText(NEW_NOT_SENT)).toBeTruthy();
  expect(itemStock).toHaveBeenCalledWith('b1');
  expect(itemStock).not.toHaveBeenCalledWith('new-1');
});

describe('Items on a weak signal', () => {
  it('shows the phone\'s list after a few seconds, and the server\'s answer in its place with what was typed', async () => {
    let answer: (page: unknown) => void = () => undefined;
    listCatalogue.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    show({ online: true });
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(screen.queryByTestId('phone-list')).toBeNull();
    expect((await note()).textContent).toMatch(/^The internet is slow, so/);
    expect(rows()).toHaveLength(50);
    type('bulb');
    // Typing on does not go back to Loading.
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByText('Loading')).toBeNull();
    await act(async () => answer({ items: [{ ...bulb('3.000'), description: 'Test bulb from the server' }] }));
    await waitFor(() => expect(screen.queryByTestId('phone-list')).toBeNull());
    expect(rows()[0]).toContain('Test bulb from the server');
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('bulb');
  });

  it('keeps as many rows on screen until the server has sent as many', async () => {
    const all = shopItems('3.000');
    const answers: ((page: unknown) => void)[] = [];
    listCatalogue.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    show({ online: true });
    await note();
    fireEvent.click(screen.getByRole('button', { name: 'Show more items' }));
    expect(rows()).toHaveLength(100);
    await act(async () => answers[0]?.({ items: all.slice(0, 50), next_cursor: 'n1' }));
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(rows()).toHaveLength(100);
    await act(async () => answers[1]?.({ items: all.slice(50, 100), next_cursor: 'n2' }));
    await waitFor(() => expect(screen.queryByTestId('phone-list')).toBeNull());
    expect(rows()).toHaveLength(100);
    expect(rows()[0]).toContain('3');
    expect(answers).toHaveLength(2);
  });

  it('opens an item on what the phone has while the server\'s is on its way', async () => {
    show({ online: true });
    await note();
    fireEvent.click(screen.getByRole('button', { name: /Test cable 001/ }));
    expect((await screen.findByTestId('item-on-phone')).textContent).toContain('2,001');
  });
});

describe('Items when the read fails', () => {
  it('shows the phone\'s list, says so, and reads again on Try again', async () => {
    listCatalogue.mockRejectedValue(new RetailError('Something broke.', 500));
    show({ online: true });
    // At once, not after the wait for a slow answer.
    expect((await screen.findByTestId('phone-list', {}, { timeout: 2000 })).textContent).toMatch(/^Could not load the list, so/);
    expect(rows()).toHaveLength(50);
    listCatalogue.mockResolvedValue({ items: [bulb('3.000')] });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('phone-list')).toBeNull());
    expect(rows()).toHaveLength(1);
  });

  it('shows the refusal and no list when the server says no', async () => {
    listCatalogue.mockRejectedValue(new RetailError('You may not see items.', 403));
    show({ online: true });
    expect(await screen.findByText('You may not see items.')).toBeTruthy();
    expect(screen.queryByTestId('phone-list')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Items', hidden: true })).toBeNull();
  });
});

describe('the phone\'s list never stands in for a refusal', () => {
  const NO = 'You may not see items.';
  const past = (ms: number) => act(() => new Promise((done) => { setTimeout(done, ms); }));

  it('nor for the next search, chip or filter after one that has been on screen a while', async () => {
    listCatalogue.mockRejectedValue(new RetailError(NO, 403));
    show({ online: true });
    expect(await screen.findByText(NO)).toBeTruthy();
    await past(SLOW_AFTER_MS + 500);
    listCatalogue.mockReset();
    let refuse: (error: unknown) => void = () => undefined;
    listCatalogue.mockImplementation(() => new Promise((_done, no) => { refuse = no; }));
    tapChip(/^Test Lighting/);
    await waitFor(() => expect(listCatalogue).toHaveBeenCalled());
    await past(300);
    expect(screen.queryByTestId('phone-list')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Items', hidden: true })).toBeNull();
    await act(async () => refuse(new RetailError(NO, 403)));
    expect(await screen.findByText(NO)).toBeTruthy();
    expect(screen.queryByTestId('phone-list')).toBeNull();
  });

  it('nor while the app tries a refused read once more by itself and that try is slow', async () => {
    listCatalogue.mockRejectedValueOnce(new RetailError(NO, 403));
    show({ online: true, retry: 1 });
    await waitFor(() => expect(listCatalogue).toHaveBeenCalledTimes(2));
    await past(SLOW_AFTER_MS + 500);
    expect(screen.queryByTestId('phone-list')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Items', hidden: true })).toBeNull();
  });

  it('nor for a further page that is refused', async () => {
    const answers: { yes: (page: unknown) => void; no: (error: unknown) => void }[] = [];
    listCatalogue.mockImplementation(() => new Promise((yes, no) => { answers.push({ yes, no }); }));
    show({ online: true });
    await note();
    fireEvent.click(screen.getByRole('button', { name: 'Show more items' }));
    await act(async () => answers[0]?.yes({ items: shopItems('3.000').slice(0, 50), next_cursor: 'n1' }));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1]?.no(new RetailError(NO, 403)));
    expect(await screen.findByText(NO)).toBeTruthy();
    expect(screen.queryByTestId('phone-list')).toBeNull();
    expect(rows()).toHaveLength(50);
  });

  it('nor its categories for categories that were refused', async () => {
    listCategories.mockRejectedValue(new RetailError('You may not see categories.', 403));
    listCatalogue.mockResolvedValue({ items: [bulb('3.000')] });
    show({ online: true });
    await waitFor(() => expect(rows()).toHaveLength(1));
    await past(300);
    expect(screen.queryByRole('button', { name: /^Test Cables/ })).toBeNull();
  });
});

describe('the item\'s own page with no internet', () => {
  it('shows what the phone has of it', async () => {
    opened = 'b1';
    show({ page: <ItemPage />, path: '/staff/retail/items/b1' });
    expect((await screen.findByTestId('item-on-phone')).textContent).toMatch(/In stock at .+: 7 /);
    expect(screen.queryByText('Loading the item')).toBeNull();
  });

  it('says an item the phone does not have is not on it', async () => {
    opened = 'gone';
    show({ page: <ItemPage />, path: '/staff/retail/items/gone' });
    expect(await screen.findByText('This item is not on this phone yet. It shows when you are online.')).toBeTruthy();
    expect(screen.queryByText('Loading the item')).toBeNull();
  });
});

describe('the item\'s own page on a weak signal', () => {
  it('shows what the phone has after a few seconds, and then the server\'s item', async () => {
    opened = 'b1';
    const answer = later(itemStock);
    show({ online: true, page: <ItemPage />, path: '/staff/retail/items/b1' });
    expect(screen.getByText('Loading the item')).toBeTruthy();
    expect(screen.queryByTestId('item-on-phone')).toBeNull();
    expect((await screen.findByTestId('item-on-phone')).textContent).toMatch(/In stock at .+: 7 /);
    await answer({ product_id: 'b1', description: 'Test bulb', unit: 'piece', total_qty: '3.000', shops: [] });
    expect(await screen.findByText('Every movement, newest first')).toBeTruthy();
    expect(screen.queryByTestId('item-on-phone')).toBeNull();
  });

  it('shows it with what went wrong when the read failed, and only the refusal when the server says no', async () => {
    opened = 'b1';
    itemStock.mockRejectedValue(new RetailError('Something broke.', 500));
    show({ online: true, page: <ItemPage />, path: '/staff/retail/items/b1' });
    expect(await screen.findByTestId('item-on-phone', {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByText('Something broke.')).toBeTruthy();
    cleanup();
    itemStock.mockRejectedValue(new RetailError('You may not see this item.', 403));
    show({ online: true, page: <ItemPage />, path: '/staff/retail/items/b1' });
    expect(await screen.findByText('You may not see this item.')).toBeTruthy();
    await act(() => new Promise((done) => { setTimeout(done, SLOW_AFTER_MS + 500); }));
    expect(screen.queryByTestId('item-on-phone')).toBeNull();
  });
});

it('My stock says a view is not on the phone when its read dropped as the internet went (issue #1391)', async () => {
  // The support of the staff layout leaves such a read waiting, not paused.
  show({ page: <StockPage />, path: '/staff/retail/stock?item=p1' });
  expect(await screen.findByText(NOT_HERE)).toBeTruthy();
  expect(screen.queryByText('Loading stock')).toBeNull();
});

it('the lines of the phone\'s list and items are one short sentence each', () => {
  for (const words of [DELETED_NOT_KEPT, NEW_NOT_SENT, SENT_NOT_READ, REST_NEEDS_NET]) expect(words.length, words).toBeLessThanOrEqual(90);
  for (const why of ['offline', 'slow', 'failed'] as const) {
    const words = phoneListWords(why, Date.parse('2026-04-28T07:30:00Z'), Date.parse('2026-12-28T07:30:00Z'));
    expect(words.length, words).toBeLessThanOrEqual(90);
    expect(words.match(/[.!?](\s|$)/g)).toHaveLength(1);
  }
});
