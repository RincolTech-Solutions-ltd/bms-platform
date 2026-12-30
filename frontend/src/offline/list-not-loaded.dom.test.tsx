// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager, useQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { businessToday, retail } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { LOAD_FAILED } from '../app/ui/EmptyChoice';
import { DataPickerWithAdd } from '../app/ui/PickerWithAdd';
import { StaffContext } from '../areas/staff/context';
import { CategoryPicker } from '../areas/staff/retail/category-picker';
import { CustomerPicker } from '../areas/staff/retail/customer-picker';
import { newCustomersOf } from '../areas/staff/retail/unanswered-customers';
import { NewItemHere } from '../areas/staff/retail/new-item-here';
import { RestockForm } from '../areas/staff/retail/restock';
import { SupplierField, useSuppliers } from '../areas/staff/retail/purchasing-ui';
import { UnitPicker } from '../areas/staff/retail/unit-picker';
import { OfflineProvider, useOfflineSupport, type OfflineServices } from './offline-context';
import { accessOf, followConnectivity, keepReads } from './read-cache';
import { memoryStore, scopeOf } from './store';
import type { OutboxItem } from './outbox';
import { testConnectivity, testOffline } from './test-kit';

// A list that is not loaded yet is never drawn as an empty choice (issue #1584): while it is on its way the field says so, a read
// that failed or has no internet says that with Try again, and the lists already read on this phone are there at once on the next
// start with no internet. Every name is invented.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const me = mockMe('admin');
const branch = me.branches?.[0]?.id ?? '';
const HOST = 'shop-one.example.test';
const LISTS: Record<string, unknown> = {
  '/api/v1/retail/units': { items: [{ id: 'u-1', name: 'Test metre', active: true, version: 1 }] },
  '/api/v1/retail/categories': { items: [{ id: 'c-1', name: 'Test Ropes', active: true, version: 1 }] },
  '/api/v1/retail/suppliers': { items: [{ id: 's-1', name: 'Test Supplier 01', active: true }] },
  '/api/v1/retail/customers': { items: [{ id: 'k-1', name: 'Test Customer 01', active: true }] },
};

type Net = 'up' | 'slow' | 'down';
let net: Net = 'up';
let stopFollowing: () => void = () => undefined;

beforeEach(() => {
  net = 'up';
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (net === 'slow') return new Promise(() => undefined);
    if (net === 'down') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ data: LISTS[path] ?? { items: [] }, response: new Response(null, { status: 200 }) });
  }) as never);
});

afterEach(() => {
  cleanup();
  stopFollowing();
  stopFollowing = () => undefined;
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const Staff = ({ children }: { children: ReactNode }) => (
  <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined, signOut: () => undefined, signingOut: false } as never}>{children}</StaffContext.Provider>
);
const show = (ui: ReactElement, client = newClient()) => {
  render(<QueryClientProvider client={client}><Staff>{ui}</Staff></QueryClientProvider>);
  return client;
};

function Units() {
  const units = useQuery({ queryKey: ['retail', 'catalogue', 'units'], queryFn: () => retail.listUnits() });
  const [value, setValue] = useState('');
  return <UnitPicker id="unit" units={units.data ?? []} loading={units.data === undefined} load={units} value={value} onChange={setValue} error={null} showError={false} />;
}
function Categories({ filter = false }: { filter?: boolean }) {
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  return <CategoryPicker id="category" categories={categories.data ?? []} value="" onChange={() => undefined} noneLabel={filter ? 'General' : undefined} />;
}
const Suppliers = () => <SupplierField id="supplier" value="" suppliers={useSuppliers()} onChange={() => undefined} />;
function BuyStockSupplier() {
  const suppliers = useQuery({ queryKey: ['retail', 'suppliers'], queryFn: () => retail.listSuppliers() });
  return (
    <DataPickerWithAdd id="supplier" label="Supplier" thing="supplier" things="suppliers" placeholder="Choose the supplier" empty="No suppliers yet." ask="Ask the owner."
      options={(suppliers.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} value="" onChange={() => undefined}
      canAdd form={() => null} loading={suppliers.data === undefined} load={suppliers} />
  );
}
function Customers() {
  const customers = useQuery({ queryKey: ['retail', 'customers'], queryFn: () => retail.listCustomers() });
  return <CustomerPicker id="customer" label="Customer" placeholder="No customer" customers={customers} value="" onChange={() => undefined} newCustomers={newCustomersOf('u1', () => 'ref-1')} quietWhenEmpty />;
}

const FIELDS: [string, string, () => ReactElement][] = [
  ['the single unit', 'units', () => <Units />],
  ['the category', 'categories', () => <Categories />],
  ['the supplier of a purchase order', 'suppliers', () => <Suppliers />],
  ['the supplier of Buy stock', 'suppliers', () => <BuyStockSupplier />],
  ['the customer of an order', 'customers', () => <Customers />],
];

const noInternet = (things: string) => `No internet, so your ${things} cannot be loaded yet. Nothing is deleted.`;

describe('a slow read (issue #1584)', () => {
  it.each(FIELDS)('%s says its list is loading, and offers no choice and no add', async (_name, things, field) => {
    net = 'slow';
    show(field());
    expect(screen.getByText(`Loading your ${things}`)).toBeTruthy();
    expect(screen.queryByText(/^\+ Add/)).toBeNull();
    expect(screen.queryByText(/^(Choose|No customer)/)).toBeNull();
  });

  it('a category field with a first choice of its own says so inside its list, with no add', () => {
    net = 'slow';
    show(<Categories filter />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByText('Loading your categories')).toBeTruthy();
    expect(screen.queryByText('+ Add a category')).toBeNull();
  });

  it('shows the units and + Add your own once they are read', async () => {
    show(<Units />);
    await screen.findByRole('option', { name: 'Test metre' });
    const select = screen.getByLabelText(/^Single unit/) as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['Choose a unit', 'Test metre', '+ Add your own']);
  });
});

describe('a failed read (issue #1584)', () => {
  it.each(FIELDS)('%s says there is no internet, with Try again, and reads the list once it is back', async (_name, things, field) => {
    // The support of the staff layout quiets a read that dropped, so the field never hears of an error.
    net = 'down';
    const connectivity = testConnectivity(false);
    const client = newClient();
    stopFollowing = followConnectivity(client, connectivity);
    show(field(), client);
    expect(await screen.findByText(noInternet(things))).toBeTruthy();
    expect(screen.queryByText(/^\+ Add/)).toBeNull();
    net = 'up';
    act(() => connectivity.set(true));
    fireEvent.click(screen.queryByRole('button', { name: 'Try again' }) ?? document.body);
    await waitFor(() => expect(screen.queryByText(noInternet(things))).toBeNull());
    await waitFor(() => expect(screen.queryByText(`Loading your ${things}`)).toBeNull());
  });

  it.each(FIELDS)('%s says a read that failed could not be loaded, and Try again reads it', async (_name, things, field) => {
    net = 'down';
    show(field());
    expect(await screen.findByText(LOAD_FAILED)).toBeTruthy();
    expect(screen.queryByText(/^\+ Add/)).toBeNull();
    net = 'slow';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(`Loading your ${things}`)).toBeTruthy();
  });

  it('keeps the units it holds when reading them again fails', async () => {
    const client = show(<Units />);
    await screen.findByRole('option', { name: 'Test metre' });
    net = 'down';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['retail', 'catalogue', 'units'] });
      // The field is told a moment after the cache is.
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(client.getQueryState(['retail', 'catalogue', 'units'])?.status).toBe('error');
    expect(screen.getByRole('option', { name: 'Test metre' })).toBeTruthy();
    expect(screen.queryByText(LOAD_FAILED)).toBeNull();
  });
});

describe('a cold start with no internet (issue #1584)', () => {
  const form = <NewItemHere id="new" ask="Ask the owner." askCost keepsOffline onAdded={() => undefined} />;

  it('Add a new item has the units and categories last read on this phone at once', async () => {
    const store = memoryStore();
    const scope = scopeOf(HOST, me.user_id ?? '');
    // Read once online, and kept.
    const first = newClient();
    const keeper = keepReads(first, store, scope, accessOf(me), () => Date.now(), 0);
    show(<><Units /><Categories /></>, first);
    await screen.findByRole('option', { name: 'Test metre' });
    await waitFor(async () => expect((await store.readCache(scope))?.entries.length ?? 0).toBeGreaterThan(0));
    await waitFor(() => expect(first.isFetching()).toBe(0));
    await new Promise((r) => setTimeout(r, 50));
    keeper.stop();
    cleanup();

    // The app closed and opened again (as an update does), with no internet: nothing in memory, only the phone's own copy.
    net = 'down';
    const services: OfflineServices = {
      store, connectivity: testConnectivity(false), host: HOST, now: () => new Date(),
      source: { products: async () => ({ items: [] }), customers: async () => [] },
      reportWaiting: async () => undefined,
      engineDeps: (s, at) => ({ store: s, scope: at, send: async () => ({ status: 503, body: {} }), refreshSession: async () => false, report: async (i) => ({ id: i.id, client_sale_id: i.id, status: 'open' }), decisions: async () => [], now: () => 0, later: () => () => {} }),
    };
    const make = () => services;
    const client = newClient();
    function Layout() {
      return <OfflineProvider value={useOfflineSupport(me, false, make, client)}><Staff>{form}</Staff></OfflineProvider>;
    }
    render(<QueryClientProvider client={client}><Layout /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Not in the list? Add it here' }));
    expect(await screen.findByRole('option', { name: 'Test metre' })).toBeTruthy();
    fireEvent.click(document.getElementById('new-category') as HTMLElement);
    expect(await screen.findByRole('option', { name: 'Test Ropes' })).toBeTruthy();
    expect(screen.queryByText(noInternet('units'))).toBeNull();
  });
});

describe('records added on this phone, while the list was never read (review of #1589)', () => {
  /** One record the phone added, already sent, so it is offered online and offline. */
  const added = (kind: 'unit' | 'category' | 'supplier', name: string): OutboxItem =>
    ({ id: `o-${kind}`, key: `k-${kind}`, state: 'sent', recorded: { id: `real-${kind}` }, entry: { kind, path: '', body: {}, newRecord: { id: `temp-${kind}`, name } } }) as unknown as OutboxItem;
  function withAdded(ui: ReactElement, item: OutboxItem, connected: boolean) {
    const base = testOffline(me, { online: connected });
    if (!base) throw new Error('an administrator works offline');
    const snap = { items: [item], syncing: false, needsSignIn: false };
    const engine = { subscribe: () => () => undefined, snapshot: () => snap };
    show(<OfflineProvider value={{ ...base, engine } as never}>{ui}</OfflineProvider>);
  }
  const buyStock = <RestockForm initial={{ supplierId: '', purchasedOn: businessToday(), method: 'cash', lines: [] } as never} />;

  it('Buy stock says the suppliers could not be loaded, beside the one added here, with Try again and no add', async () => {
    net = 'down';
    withAdded(buyStock, added('supplier', 'Test Offline Depot'), true);
    expect(await screen.findByText(LOAD_FAILED)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Supplier/ }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Test Offline Depot', LOAD_FAILED]);
    fireEvent.click(screen.getByRole('option', { name: 'Test Offline Depot' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Supplier/ }).textContent).toContain('Test Offline Depot'));
    net = 'up';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(LOAD_FAILED)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^Supplier/ }));
    expect(await screen.findByRole('option', { name: 'Test Supplier 01' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '+ Add a supplier' })).toBeTruthy();
  });

  it.each([['unit', 'units'], ['category', 'categories']] as const)('Add a new item offers the %s added here with no internet, beside the words, with no add', async (kind, things) => {
    net = 'down';
    onlineManager.setOnline(false);
    withAdded(<NewItemHere id="new" ask="Ask the owner." askCost keepsOffline onAdded={() => undefined} />, added(kind, 'Test Added Here'), false);
    fireEvent.click(await screen.findByRole('button', { name: 'Not in the list? Add it here' }));
    expect((await screen.findByTestId(`new-${kind}-unread`)).textContent).toContain(noInternet(things));
    const field = document.getElementById(`new-${kind}`) as HTMLSelectElement;
    if (kind === 'category') fireEvent.click(field);
    else expect([...field.options].map((o) => o.text)).toEqual(['Choose a unit', 'Test Added Here']);
    const option = await screen.findByRole('option', { name: 'Test Added Here' });
    if (kind === 'category') fireEvent.click(option);
    else fireEvent.change(field, { target: { value: 'temp-unit' } });
    await waitFor(() => expect((document.getElementById(`new-${kind}`) as HTMLSelectElement).value).toBe(`temp-${kind}`));
    expect(screen.queryByText(/^\+ Add/)).toBeNull();
  });
});

describe('a list known to be empty (review of #1589)', () => {
  it.each(FIELDS)('%s keeps its add when reading it again fails', async (_name, _things, field) => {
    vi.mocked(api.GET).mockImplementation((() => (net === 'down' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ data: { items: [] }, response: new Response(null, { status: 200 }) }))) as never);
    const client = show(field());
    expect(await screen.findByText(/^\+ Add a/)).toBeTruthy();
    net = 'down';
    await act(async () => {
      await client.refetchQueries();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(client.getQueryCache().getAll().some((q) => q.state.status === 'error')).toBe(true);
    expect(screen.getByText(/^\+ Add a/)).toBeTruthy();
    expect(screen.queryByText(LOAD_FAILED)).toBeNull();
  });
});
