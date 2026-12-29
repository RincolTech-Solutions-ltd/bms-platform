// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { pickData } from '../test-utils/item-picker';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../api/retail';
import { chooseCategory } from '../test-utils/category-picker';
import { newItemRef, type OutboxItem } from './outbox';

// An item added with no network (issue #1055, ADR-151; FR-RET-111, NFR-OFF-13): on Sell and on Buy stock, Not in the list?
// Add it here keeps the new item on the phone with a temporary id and puts it on the line at once; the sale or the delivery
// kept offline names that id, and once online the item goes first and then what uses it, each once. A screen that cannot keep
// its work on the phone says so before anything is typed. Every request fails as with no network unless a test says
// otherwise. Fabricated people, items and amounts.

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
  return {
    ...real,
    retail: {
      ...real.retail,
      // The lists the phone kept while online (read-cache.ts).
      listCategories: () => Promise.resolve([soaps]),
      listUnits: () => Promise.resolve([{ id: 'u1', name: 'piece', active: true, product_count: 1, version: 1 }]),
      createProduct: called('createProduct'),
      similarProducts: called('similarProducts'),
      createSale: called('createSale'),
      createPurchase: called('createPurchase'),
      listProducts: () => Promise.reject(new TypeError('Failed to fetch')),
      getProduct: () => Promise.reject(new TypeError('Failed to fetch')),
      listCustomers: () => Promise.reject(new TypeError('Failed to fetch')),
      branchRoles: () => Promise.reject(new TypeError('Failed to fetch')),
      stockedBranches: () => Promise.reject(new TypeError('Failed to fetch')),
      nameHints: () => Promise.reject(new TypeError('Failed to fetch')),
    },
  };
});

const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { RecordSale } = await import('../areas/staff/retail/sale');
const { RestockForm } = await import('../areas/staff/retail/restock');
const { StocktakePage } = await import('../areas/staff/retail/stocktake');
const { TransferForm } = await import('../areas/staff/retail/transfer');
const { ProductPicker } = await import('../areas/staff/retail/ui');
const { NewItemHere, OFFLINE_BEFORE } = await import('../areas/staff/retail/new-item-here');
const { OfflineProvider } = await import('./offline-context');
const { testOffline } = await import('./test-kit');
const { markDropped } = await import('../api/client');
const { setAccessToken } = await import('../auth/session');

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const rope = { id: 'p-old', code: 'ROP-1', description: 'Test Rope 5m', category: 'Test Tools', unit: 'piece', sell_minor: 3000, cost_minor: 2000, qty: '4.000', active: true } as Product;
const catalogue = { pricesAsOf: new Date(Date.now() - 3_600_000).toISOString(), products: { [branch]: [rope] }, customers: [] };
const ready = (b: unknown) => !(b as HTMLButtonElement).disabled && (b as HTMLElement).getAttribute('data-not-ready') !== 'true';

/** A server that makes a new item once under its temporary id and names it in what uses it, as RetailOfflineNewItemsIT proves. */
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
      const ref = newItemRef(item);
      if (ref && !made.has(ref)) made.set(ref, `real-${made.size + 1}`);
      if (!ref) for (const [temp, real] of made) body = body.split(temp).join(real);
      sends.push({ path, key: item.key, body });
      if (!keys.has(item.key)) keys.set(item.key, ref ? made.get(ref) ?? '' : `rec-${keys.size + 1}`);
      return { status: 201, body: { id: keys.get(item.key), sale_no: 'RS-0001' } };
    },
  };
}

function mount(node: ReactNode, offline: ReturnType<typeof testOffline>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'suppliers'], [{ id: 's1', name: 'Test Supplier 01', active: true, version: 1 }]);
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <OfflineProvider value={offline}>{node}</OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const form = () => screen.getByRole('group', { name: 'Add a new item' });
const field = (label: RegExp) => within(form()).getByLabelText(label) as HTMLInputElement;

/** Opens Not in the list? Add it here and fills it: a soap at UGX 1,500, bought at UGX 1,000. */
async function addSoap(qty?: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Not in the list? Add it here' }));
  await within(form()).findByRole('option', { name: 'piece' });
  expect(within(form()).getByTestId(/-kept-note$/)).toBeTruthy();
  await chooseCategory(field(/^Category/), 'Test Soaps');
  fireEvent.change(field(/^Description/), { target: { value: 'Test Offline Soap' } });
  fireEvent.change(field(/^Single unit/), { target: { value: 'u1' } });
  if (within(form()).queryByLabelText(/^Buying price/)) fireEvent.change(field(/^Buying price/), { target: { value: '1000' } });
  fireEvent.change(field(/^Selling price/), { target: { value: '1500' } });
  if (qty !== undefined) fireEvent.change(field(/^Quantity bought/), { target: { value: qty } });
  // A photo is not kept on the phone, so none is offered offline.
  expect(within(form()).queryByText('Take a picture')).toBeNull();
  fireEvent.click(within(form()).getByRole('button', { name: 'Save the item' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Add a new item' })).toBeNull());
}

beforeEach(() => setAccessToken('test-access-token'));

afterEach(() => {
  cleanup();
  online.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});

describe('an item added with no network (#1055)', () => {
  // Issue #1739: no photo is kept on the phone, so it is never dropped without a word; the words stay under the button, as the line's
  // own toast takes the place of the one before it. Sell offers a photo only online, where it keeps no new item on the phone.
  it.each([
    { on: 'Buy stock', how: 'the network drops as it is saved', chosen: true, goes: false },
    { on: 'Buy stock', how: 'the network went after the photo was chosen', chosen: true, goes: true },
    { on: 'Buy stock', how: 'no photo was chosen', chosen: false, goes: false },
    { on: 'Count stock', how: 'the network drops as it is saved', chosen: true, goes: false },
  ])('$on: says that the photo of a new item kept on the phone stayed behind: $how', async ({ on, chosen, goes }) => {
    online.mockImplementation(() => Promise.reject(markDropped(new TypeError('Failed to fetch'))));
    const offline = testOffline(admin, { online: true, catalogue });
    if (!offline) throw new Error('an administrator works offline');
    mount(on === 'Count stock' ? <StocktakePage /> : <RestockForm />, offline);
    fireEvent.click(await screen.findByRole('button', { name: 'Not in the list? Add it here' }));
    await within(form()).findByRole('option', { name: 'piece' });
    await chooseCategory(field(/^Category/), 'Test Soaps');
    fireEvent.change(field(/^Description/), { target: { value: 'Test Offline Soap' } });
    fireEvent.change(field(/^Single unit/), { target: { value: 'u1' } });
    fireEvent.change(field(/^Buying price/), { target: { value: '1000' } });
    fireEvent.change(field(/^Selling price/), { target: { value: '1500' } });
    const many = within(form()).queryByLabelText(/^(Quantity bought|How many)/);
    if (many) fireEvent.change(many, { target: { value: '3' } });
    const picker = form().querySelector('input[type="file"]') as HTMLInputElement;
    if (chosen) fireEvent.change(picker, { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'soap.png', { type: 'image/png' })] } });
    if (goes) act(() => offline.connectivity.set(false));
    fireEvent.click(within(form()).getByRole('button', { name: 'Save the item' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Add a new item' })).toBeNull());
    expect(offline.engine.snapshot().items.map((i) => i.entry?.kind)).toEqual(['item']);
    const words = 'The photo was not kept on this phone. Add it on Items once the item is sent.';
    expect(screen.queryAllByRole('alert').filter((a) => a.textContent?.includes(words))).toHaveLength(chosen ? 1 : 0);
  });

  // Issue #1746: the count's own words and the words about the photo are said together, neither in place of the other.
  it('Count stock: says both why the item is not on the count and that its photo stayed behind', async () => {
    const offline = testOffline(admin, { online: true, catalogue });
    if (!offline) throw new Error('an administrator works offline');
    const said = 'Test Offline Soap is saved, but it is not on the count.';
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: admin, branch }}>
          <OfflineProvider value={offline}><NewItemHere id="count-new" counting keepsOffline askCost onAdded={() => said} /></OfflineProvider>
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Not in the list? Add it here' }));
    await within(form()).findByRole('option', { name: 'piece' });
    await chooseCategory(field(/^Category/), 'Test Soaps');
    fireEvent.change(field(/^Description/), { target: { value: 'Test Offline Soap' } });
    fireEvent.change(field(/^Single unit/), { target: { value: 'u1' } });
    fireEvent.change(field(/^Buying price/), { target: { value: '1000' } });
    fireEvent.change(field(/^Selling price/), { target: { value: '1500' } });
    fireEvent.change(form().querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'soap.png', { type: 'image/png' })] } });
    act(() => offline.connectivity.set(false));
    fireEvent.click(within(form()).getByRole('button', { name: 'Save the item' }));
    expect((await screen.findByTestId('count-new-note')).textContent).toBe(`${said} The photo was not kept on this phone. Add it on Items once the item is sent.`);
  });

  it('Sell: keeps the new item on the phone, sells it at once, and sends the item and then the sale once each', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator sells offline');
    mount(<RecordSale />, offline);
    await screen.findByTestId('offline-note');
    await addSoap();
    expect(online).not.toHaveBeenCalled();

    const [kept] = offline.engine.snapshot().items;
    const ref = kept ? newItemRef(kept) : undefined;
    expect(kept?.entry?.kind).toBe('item');
    expect(kept?.entry?.path).toBe('/api/v1/retail/products');
    expect(kept?.entry?.body).toMatchObject({ description: 'Test Offline Soap', category_id: 'c1', unit_id: 'u1', sell_minor: 1500, client_ref: ref });
    expect(kept?.entry?.body).not.toHaveProperty('offline');
    expect(kept?.entry?.newItem).toMatchObject({ id: ref, description: 'Test Offline Soap', sell_minor: 1500 });

    // On the sale at once, at its own price, and saved on the phone naming the temporary id.
    const save = screen.getByRole('button', { name: /^Save on this phone/ }) as HTMLButtonElement;
    await waitFor(() => expect(ready(save)).toBe(true));
    fireEvent.click(save);
    expect(await screen.findByText('Sale saved on this phone')).toBeTruthy();
    const sale = offline.engine.snapshot().items.find((i) => !i.entry);
    expect(sale?.request?.lines).toEqual([expect.objectContaining({ product_id: ref, unit_price_minor: 1500 })]);
    expect(online).not.toHaveBeenCalled();

    // Back online: the item first, then the sale, which the server records against the real item; a second run sends nothing.
    offline.connectivity.set(true);
    await act(async () => {
      await offline.engine.syncNow();
      await offline.engine.syncNow();
    });
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/products', '/api/v1/retail/sales']);
    expect(api.sends[1]?.body).toContain('real-1');
    expect(api.made.size).toBe(1);
    expect(offline.engine.snapshot().items.every((i) => i.state === 'sent')).toBe(true);
  });

  it('Buy stock: keeps the new item and the delivery of it on the phone, and sends the item before the delivery', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator buys offline');
    mount(<RestockForm />, offline);
    await screen.findByTestId('offline-form-note');
    await addSoap('6');
    expect(await screen.findByText('Test Offline Soap', { selector: 'strong' })).toBeTruthy();
    const ref = newItemRef(offline.engine.snapshot().items[0] as OutboxItem);
    expect(ref).toBeTruthy();

    await pickData('Supplier', 'Test Supplier 01');
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const save = screen.getAllByRole('button', { name: /^Save/ }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await screen.findByTestId('kept-on-phone');
    const delivery = offline.engine.snapshot().items.find((i) => i.entry?.kind === 'purchase');
    expect(JSON.stringify(delivery?.entry?.body)).toContain(`"product_id":"${ref}"`);
    expect(online).not.toHaveBeenCalled();

    offline.connectivity.set(true);
    await act(async () => {
      await offline.engine.syncNow();
    });
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/products', '/api/v1/retail/purchases']);
    expect(api.sends[1]?.body).toContain('real-1');
    expect(api.sends[1]?.body).not.toContain(ref ?? 'none');
  });

  it('shows the new item in the items saved on the phone, so the next sale finds it by name', async () => {
    const offline = testOffline(admin, { online: false, catalogue });
    if (!offline) throw new Error('an administrator sells offline');
    mount(<RecordSale />, offline);
    await screen.findByTestId('offline-note');
    await addSoap();
    fireEvent.change(screen.getByRole('combobox', { name: 'Find an item by name, code or category' }), { target: { value: 'offline soap' } });
    expect(await screen.findByRole('option', { name: /^Test Offline Soap/ })).toBeTruthy();
  });

  it('keeps a delivery of a new item not sent yet on the phone when saved online, and sends it after the item (review of #1056)', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator buys offline');
    mount(<RestockForm />, offline);
    await screen.findByTestId('offline-form-note');
    await addSoap('6');
    // Back online before the outbox has sent the item: the delivery is saved online, but it names the item's temporary id.
    offline.connectivity.set(true);
    await pickData('Supplier', 'Test Supplier 01');
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const save = screen.getAllByRole('button', { name: /^Save/ }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await screen.findByTestId('kept-on-phone');
    expect(online).not.toHaveBeenCalledWith('createPurchase', expect.anything(), expect.anything());
    expect(offline.engine.snapshot().items.map((i) => i.entry?.kind)).toEqual(['item', 'purchase']);
    await act(async () => {
      await offline.engine.syncNow();
    });
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/products', '/api/v1/retail/purchases']);
  });

  // ADR-154 (last slice of #1055): Move stock and usage now resolve a temporary id too, so they offer it; a picker of a
  // screen whose route cannot name it (no `newItems`) still never does.
  it('offers a new item on Sell, Buy stock and Move stock, never on a screen whose route cannot name it (review of #1056)', async () => {
    const offline = testOffline(admin, { online: false, catalogue });
    if (!offline) throw new Error('an administrator works offline');
    mount(<RecordSale />, offline);
    await screen.findByTestId('offline-note');
    await addSoap();
    cleanup();
    mount(<TransferForm fromBranchId={branch} />, offline);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }), { target: { value: 'offline soap' } });
    expect((await screen.findAllByRole('option', { name: /^Test Offline Soap/ })).length).toBeGreaterThan(0);
    cleanup();
    mount(<ProductPicker id="labels-search" branchId={branch} onAdd={() => undefined} />, offline);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }), { target: { value: 'offline soap' } });
    // Said in the list and to a screen reader alike.
    expect((await screen.findAllByText('No item saved on this phone matches "offline soap".')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('option', { name: /^Test Offline Soap/ })).toBeNull();
  });

  it('Sell online: keeps a sale of a new item not sent yet on the phone, never posting it before the item (review of #1056)', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, catalogue, deps: { send: api.send } });
    if (!offline) throw new Error('an administrator sells offline');
    mount(<RecordSale />, offline);
    await screen.findByTestId('offline-note');
    await addSoap();
    // Back online before the outbox has sent the item, with the item still on the sale.
    act(() => offline.connectivity.set(true));
    const record = await screen.findByRole('button', { name: /^Record sale/ });
    await waitFor(() => expect(ready(record)).toBe(true));
    fireEvent.click(record);
    await waitFor(() => expect(offline.engine.snapshot().items.some((i) => !i.entry)).toBe(true));
    expect(online).not.toHaveBeenCalledWith('createSale', expect.anything(), expect.anything());
    await act(async () => {
      await offline.engine.syncNow();
    });
    expect(api.sends.map((s) => s.path)).toEqual(['/api/v1/retail/products', '/api/v1/retail/sales']);
  });

  it('Buy stock opened from Edit says before anything is typed that a new item needs the internet (review of #1056)', async () => {
    const uid = admin.user_id ?? '';
    const offline = testOffline(admin, { online: false, catalogue });
    mount(<RestockForm draftName={`restock-again:${uid}:r1`} fixSearch={{ edit: 'r1' }} fromEdit again />, offline);
    expect(await screen.findByText(OFFLINE_BEFORE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Not in the list? Add it here' })).toBeNull();
  });

  // ADR-154: Count stock keeps a new item offline too, so New item here is offered there and nothing says it needs the internet.
  it('offers New item here on Count stock offline, now that the count is kept on the phone (ADR-154)', async () => {
    const offline = testOffline(admin, { online: false, catalogue });
    mount(<StocktakePage />, offline);
    expect(await screen.findByRole('button', { name: 'Not in the list? Add it here' })).toBeTruthy();
    expect(screen.queryByText(OFFLINE_BEFORE)).toBeNull();
  });
});
