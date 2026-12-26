// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../api/retail';
import { businessToday } from '../api/retail';
import { chooseCategory } from '../test-utils/category-picker';
import { newItemRef, type OutboxItem } from './outbox';

// Records added with no network (issue #1055, ADR-153; FR-RET-113, NFR-OFF-15): a supplier added in the shared add sheet on
// Buy stock, a category added on Items, and Quick add, each kept on the phone under a temporary id and chosen at once; what
// names it is kept too, and once online the record goes first and then what names it, each once. Every request fails as with
// no network unless a test says otherwise. Fabricated people, items and amounts.

vi.setConfig({ testTimeout: 20000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
const BaseRequest = globalThis.Request;
globalThis.Request = class extends BaseRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
  }
} as typeof Request;

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const online = vi.fn();
const soaps = { id: 'c1', name: 'Test Soaps', active: true, product_count: 1, version: 1, code_prefix: 'SOP', next_code: 'SOP-0002' };
vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  const called = (name: string) => (...a: unknown[]) => online(name, ...a);
  const offlineNow = () => Promise.reject(new TypeError('Failed to fetch'));
  return {
    ...real,
    retail: {
      ...real.retail,
      // The lists the phone kept while online (read-cache.ts).
      listCategories: () => Promise.resolve([soaps]),
      listUnits: () => Promise.resolve([{ id: 'u1', name: 'piece', active: true, product_count: 1, version: 1 }]),
      listSuppliers: () => Promise.resolve([{ id: 's1', name: 'Test Supplier 01', active: true, version: 1 }]),
      createProduct: called('createProduct'),
      createCategory: called('createCategory'),
      createSupplier: called('createSupplier'),
      quickAdd: called('quickAdd'),
      similarProducts: called('similarProducts'),
      createPurchase: called('createPurchase'),
      suggestCategoryPrefix: offlineNow,
      listProducts: offlineNow,
      getProduct: offlineNow,
      listCustomers: offlineNow,
      branchRoles: offlineNow,
      stockedBranches: offlineNow,
      nameHints: offlineNow,
    },
  };
});

const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { RestockForm } = await import('../areas/staff/retail/restock');
const { ProductForm, ADD_ITEM_KEPT } = await import('../areas/staff/retail/catalogue-products');
const { QuickAddForm, QUICK_ADD_KEPT, QUICK_ADD_EXTRAS_OFFLINE } = await import('../areas/staff/retail/quick-add');
const { OfflineProvider } = await import('./offline-context');
const { testOffline } = await import('./test-kit');
const { setAccessToken } = await import('../auth/session');

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const rope = { id: 'p-old', code: 'ROP-1', description: 'Test Rope 5m', category: 'Test Tools', unit: 'piece', sell_minor: 3000, cost_minor: 2000, qty: '4.000', active: true } as Product;
const catalogue = { pricesAsOf: new Date(Date.now() - 3_600_000).toISOString(), products: { [branch]: [rope] }, customers: [] };

/**
 * A server that makes each new record once under its temporary id and names it in what is sent after it, as
 * RetailOfflineNewRecordsIT proves.
 */
function server() {
  const made = new Map<string, string>();
  const keys = new Map<string, string>();
  const sends: { path: string; key: string; body: string }[] = [];
  return {
    sends,
    made,
    send: async (item: OutboxItem) => {
      const path = item.entry?.path ?? '/api/v1/retail/sales';
      let body = JSON.stringify(item.entry?.body ?? item.request);
      for (const [temp, real] of made) body = body.split(temp).join(real);
      const ref = newItemRef(item);
      if (ref && !made.has(ref)) made.set(ref, `real-${made.size + 1}`);
      sends.push({ path, key: item.key, body });
      if (!keys.has(item.key)) keys.set(item.key, ref ? made.get(ref) ?? '' : `rec-${keys.size + 1}`);
      // Quick add names the item as product_id and has no id (RetailQuickAdd); every other route answers with id.
      return { status: 201, body: item.entry?.kind === 'quick-add' ? { product_id: keys.get(item.key), code: 'SOP-0009', description: 'Test Offline Nylon', item_made: true } : { id: keys.get(item.key) } };
    },
  };
}

function mount(node: ReactNode, offline: ReturnType<typeof testOffline>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <OfflineProvider value={offline}>{node}</OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

async function backOnline(offline: NonNullable<ReturnType<typeof testOffline>>) {
  offline.connectivity.set(true);
  await act(async () => {
    await offline.engine.syncNow();
    await offline.engine.syncNow();
  });
}

beforeEach(() => {
  setAccessToken('test-access-token');
  // A phone, as the shop uses it: the category picker opens its sheet, with its add sheet over it.
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
});

afterEach(() => {
  cleanup();
  online.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});

describe('records added with no network (#1055, ADR-153)', () => {
  it('Buy stock: adds a supplier offline in the shared sheet, chooses it, and sends it before the delivery that names it', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator buys offline');
    mount(<RestockForm initial={{ supplierId: '', purchasedOn: businessToday(), method: 'cash', lines: [{ product: rope, cost: '2000', sell: '3000', qtyByBranch: { [branch]: '5' } }] } as never} />, offline);
    await screen.findByTestId('offline-form-note');
    // Issue #1049: the shared data picker, whose list ends with + Add a supplier.
    fireEvent.click(await screen.findByRole('button', { name: /^Supplier/ }));
    fireEvent.click(await screen.findByRole('option', { name: '+ Add a supplier' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test Offline Depot' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add supplier' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(online).not.toHaveBeenCalled();

    const kept = offline.engine.snapshot().items.find((i) => i.entry?.kind === 'supplier');
    const ref = kept ? newItemRef(kept) : undefined;
    expect(kept?.entry?.path).toBe('/api/v1/retail/suppliers');
    expect(kept?.entry?.body).toEqual({ name: 'Test Offline Depot', client_ref: ref });
    expect(document.getElementById('supplier-open')?.textContent).toBe('Test Offline Depot');

    const save = screen.getAllByRole('button', { name: /^Save/ }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await screen.findByTestId('kept-on-phone');
    const delivery = offline.engine.snapshot().items.find((i) => i.entry?.kind === 'purchase');
    expect(delivery?.entry?.body.supplier_id).toBe(ref);
    expect(online).not.toHaveBeenCalled();

    await backOnline(offline);
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/suppliers', '/api/v1/retail/purchases']);
    expect(api.sends[1]?.body).toContain('"supplier_id":"real-1"');
    expect(api.made.size).toBe(1);
    expect(offline.engine.snapshot().items.every((i) => i.state === 'sent')).toBe(true);
  });

  it('Items: says before anything is typed that the item is kept, adds a category offline, and sends the category before the item', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator adds items offline');
    const onSaved = vi.fn();
    mount(<ProductForm onSaved={onSaved} onCancel={() => undefined} />, offline);
    expect((await screen.findByTestId('item-offline-before')).textContent).toBe(ADD_ITEM_KEPT);

    // The category picker opens on the list the phone kept, with the add row at its foot.
    await waitFor(() => expect(document.getElementById('item-category')).toBeTruthy());
    fireEvent.click(document.getElementById('item-category') as HTMLElement);
    const list = await screen.findByRole('listbox', { name: 'Categories' });
    await within(list).findByRole('option', { name: /^Test Soaps/ });
    fireEvent.click(screen.getByRole('button', { name: '+ Add a category' }));
    fireEvent.change(await screen.findByLabelText(/^Name of the new category/), { target: { value: 'Test Offline Ropes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(offline.engine.snapshot().items.some((i) => i.entry?.kind === 'category')).toBe(true));
    // Chosen at once, under its temporary id, and the item's code is said to follow once the category is sent.
    await waitFor(() => expect(document.getElementById('item-category')?.textContent).toContain('Test Offline Ropes'));
    const category = offline.engine.snapshot().items.find((i) => i.entry?.kind === 'category');
    const categoryRef = category ? newItemRef(category) : undefined;
    expect(category?.entry?.body).toEqual({ name: 'Test Offline Ropes', client_ref: categoryRef });

    fireEvent.change(document.getElementById('item-description') as HTMLInputElement, { target: { value: 'Test Offline Sisal' } });
    await waitFor(() => expect([...(document.getElementById('item-unit') as HTMLSelectElement).options].some((o) => o.value === 'u1')).toBe(true));
    fireEvent.change(document.getElementById('item-unit') as HTMLSelectElement, { target: { value: 'u1' } });
    fireEvent.change(document.getElementById('item-sell') as HTMLInputElement, { target: { value: '1500' } });
    // Issue #1161 (ADR-174): a new item is added with its buying price.
    fireEvent.change(document.getElementById('item-cost') as HTMLInputElement, { target: { value: '900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(online).not.toHaveBeenCalled();
    const item = offline.engine.snapshot().items.find((i) => i.entry?.kind === 'item');
    expect(item?.entry?.body).toMatchObject({ description: 'Test Offline Sisal', category_id: categoryRef, unit_id: 'u1', sell_minor: 1500, client_ref: newItemRef(item as OutboxItem) });
    expect(item?.entry?.newItem).toMatchObject({ description: 'Test Offline Sisal', category: 'Test Offline Ropes' });

    await backOnline(offline);
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/categories', '/api/v1/retail/products']);
    expect(api.sends[1]?.body).toContain('"category_id":"real-1"');
  });

  it('Quick add: keeps the item and its stock on the phone under its key and a temporary id, said first, sent once', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator adds items offline');
    mount(<QuickAddForm />, offline);
    expect((await screen.findByTestId('qa-offline-before')).textContent).toBe(QUICK_ADD_KEPT);
    await waitFor(() => expect((screen.getByLabelText(/^Single unit/) as HTMLSelectElement).value).toBe('u1'));
    await chooseCategory(document.getElementById('qa-category') as HTMLElement, 'Test Soaps');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Test Offline Nylon' } });
    fireEvent.change(screen.getByLabelText(/^Selling price/), { target: { value: '2000' } });
    fireEvent.change(screen.getByLabelText(/^Buying price/), { target: { value: '1200' } });
    // Issue #1161: at one shop, as stock it had before using the app, which is what the phone keeps.
    fireEvent.change(document.getElementById(`qa-qty-${admin.branches?.[0]?.id ?? ''}`) as HTMLInputElement, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Stock I had before using the app' }));
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('kept-on-phone');
    expect(online).not.toHaveBeenCalled();
    const kept = offline.engine.snapshot().items.find((i) => i.entry?.kind === 'quick-add');
    expect(kept?.entry?.path).toBe('/api/v1/retail/quick-add');
    expect(kept?.entry?.body).toMatchObject({ description: 'Test Offline Nylon', sell_minor: 2000, category_id: 'c1', client_ref: kept?.key });
    // Dated the day it was made (review of #1058): its opening stock never lands on the day it arrives.
    expect(kept?.entry?.body.offline).toEqual(expect.objectContaining({ occurred_at: expect.any(String) }));
    expect(kept?.entry?.newItem).toMatchObject({ id: kept?.key, description: 'Test Offline Nylon' });

    await backOnline(offline);
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/quick-add']);
    expect(api.sends[0]?.key).toBe(kept?.key);
    expect(offline.engine.snapshot().items.find((i) => i.id === kept?.id)?.recorded).toEqual({ id: 'real-1', waiting: false });
  });

  it('Quick add: paid with cash offline, says so plainly and keeps nothing (review of #1058, issue #1161)', async () => {
    const offline = testOffline(admin, { online: false, catalogue });
    if (!offline) throw new Error('an administrator adds items offline');
    mount(<QuickAddForm />, offline);
    await screen.findByTestId('qa-offline-before');
    await waitFor(() => expect((screen.getByLabelText(/^Single unit/) as HTMLSelectElement).value).toBe('u1'));
    await chooseCategory(document.getElementById('qa-category') as HTMLElement, 'Test Soaps');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Test Offline Paid Rope' } });
    fireEvent.change(screen.getByLabelText(/^Selling price/), { target: { value: '2000' } });
    fireEvent.change(screen.getByLabelText(/^Buying price/), { target: { value: '1200' } });
    // Cash is the default of Paid with: money leaves a till only online.
    fireEvent.change(document.getElementById(`qa-qty-${admin.branches?.[0]?.id ?? ''}`) as HTMLInputElement, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect((await screen.findByTestId('qa-extras-offline')).textContent).toBe(QUICK_ADD_EXTRAS_OFFLINE);
    expect(offline.engine.snapshot().items).toEqual([]);
    expect(online).not.toHaveBeenCalled();
  });
});
