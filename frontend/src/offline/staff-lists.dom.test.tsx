// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import type { PriceList, Product } from '../api/retail';
import type { SavedPriceList } from './price-lists';
import type { Catalogue } from './store';

// Issue #1808 (FR-RET-155, ADR-254): the owner opens a price list to everyone who sells. A seller, who may set no list, chooses it on
// Sell, with and without a network, and never meets one that is not opened. Every name and figure is invented.

vi.setConfig({ testTimeout: 30000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  const useRouterState = ({ select }: { select: (state: unknown) => unknown }) => select({ location: { pathname: '/', search: {}, state: {} } });
  return { ...real, useNavigate: () => vi.fn(), useRouterState, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});
const groups = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
const server: { lists: () => Promise<PriceList[]>; customers: () => Promise<never[]>; resolve: (body: { price_list_id?: string }) => Promise<unknown> } = {
  lists: () => Promise.resolve([]),
  customers: () => Promise.resolve([]),
  resolve: () => Promise.resolve({ lines: [] }),
};
vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  const kept: Record<string, unknown> = {
    listPriceLists: () => server.lists(),
    listCustomers: () => server.customers(),
    listCustomerGroups: () => groups(),
    listProducts: () => Promise.resolve([rope]),
    resolvePrices: (body: { price_list_id?: string }) => server.resolve(body),
  };
  return { ...real, retail: new Proxy({}, { get: (_, name: string) => kept[name] ?? (() => Promise.reject(new TypeError('Failed to fetch'))) }) };
});

const { mockMe } = await import('../api/retail-mock');
const { RetailError } = await import('../api/retail');
const { StaffContext } = await import('../areas/staff/context');
const { RecordSale } = await import('../areas/staff/retail/sale');
const { OfflineProvider } = await import('./offline-context');
const { readPriceLists, withoutHiddenCosts } = await import('./catalogue');
const { keepsPriceLists } = await import('./price-lists');
const { testOffline } = await import('./test-kit');
const { pickItem } = await import('../test-utils/item-picker');
const { setAccessToken } = await import('../auth/session');

const lists = { retail: ['price_lists', 'units'] };
const base = mockMe('sales');
const seller: Me = { ...base, branches: [base.branches![0]!], module_capabilities: lists };
const owner: Me = { ...mockMe('admin'), module_capabilities: lists };
const branch = seller.branches?.[0]?.id ?? '';
const rope = { id: 'p-1', code: 'ROP-1', description: 'Test Rope 5m', unit: 'piece', unit_id: 'u1', sell_minor: 3_000, qty: '4.000', active: true } as Product;
const list = (id: string, name: string, minor: number, staff: boolean): SavedPriceList => ({ id, name, strict: false, ...(staff ? { staff: true } : {}), prices: [{ product_id: 'p-1', unit_id: 'u1', min_qty: '0.000', price_minor: minor }] });
const copy = (...priceLists: SavedPriceList[]): Catalogue => ({ pricesAsOf: new Date().toISOString(), readAt: Date.now(), products: { [branch]: [rope] }, customers: [], priceLists, listsOff: false });
const said = (id: string, name: string, open: boolean) => ({ id, name, active: true, staff_may_use: open, prices_today: 1 }) as PriceList;

function mount(node: ReactNode, offline: ReturnType<typeof testOffline>, who = seller) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: who, branch }}><OfflineProvider value={offline}>{node}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const settle = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  setAccessToken('test-access-token');
  server.lists = () => Promise.resolve([]);
  server.customers = () => Promise.resolve([]);
  server.resolve = () => Promise.resolve({ lines: [] });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

describe('a seller with no network', () => {
  it('sells at the list opened to staff, and is not offered one that is not', async () => {
    const offline = testOffline(seller, { online: false, catalogue: copy(list('w', 'Wholesale', 2_500, true), list('b', 'Test Buyer list', 2_000, false)) });
    mount(<RecordSale />, offline);
    await pickItem('Test Rope 5m');
    expect((await screen.findAllByRole('radio')).map((r) => r.textContent)).toEqual(expect.arrayContaining(['Retail', 'Wholesale']));
    expect(screen.queryByText('Test Buyer list')).toBeNull();
    expect(screen.getByTestId('line-total-0').textContent).toContain('3,000');
    fireEvent.click(screen.getByRole('radio', { name: 'Wholesale' }));
    expect(screen.getByTestId('line-total-0').textContent).toContain('2,500');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save on this phone/ }));
    await screen.findByText('Sale saved on this phone');
    expect(offline?.engine.snapshot().items[0]?.request).toMatchObject({ price_list_id: 'w', lines: [{ product_id: 'p-1', unit_price_minor: 2_500 }] });
  });

  it('sees no choice while no list is opened to staff', async () => {
    mount(<RecordSale />, testOffline(seller, { online: false, catalogue: copy(list('w', 'Wholesale', 2_500, false)) }));
    await pickItem('Test Rope 5m');
    await settle();
    expect(screen.queryByText('Prices for this sale')).toBeNull();
    expect(screen.getByTestId('line-total-0').textContent).toContain('3,000');
  });
});

describe('a seller online', () => {
  it('chooses the open list, and is shown no other even when an answer names it', async () => {
    server.lists = () => Promise.resolve([said('w', 'Wholesale', true), said('b', 'Test Buyer list', false)]);
    mount(<RecordSale />, testOffline(seller, { catalogue: copy() }));
    expect(await screen.findByRole('radio', { name: 'Wholesale' })).toBeTruthy();
    expect(screen.queryByText('Test Buyer list')).toBeNull();
  });

  it('sees nothing about price lists when the server refuses them, as one from before this does', async () => {
    server.lists = () => Promise.reject(new RetailError('Test refusal', 403, 'permission_denied'));
    mount(<RecordSale />, testOffline(seller, { catalogue: copy() }));
    await settle(50);
    expect(screen.queryByText('Prices for this sale')).toBeNull();
    expect(screen.queryByText('No price lists yet.')).toBeNull();
    expect(screen.queryByText('Test refusal')).toBeNull();
  });

  it('keeps the list of the customer, closed to staff, in the choice after another was chosen, and never asks for the customer groups', async () => {
    server.lists = () => Promise.resolve([said('w', 'Wholesale', true)]);
    server.customers = () => Promise.resolve([{ id: 'c-1', name: 'Test Buyer 01', active: true } as never]);
    const priced = (minor: number) => [{ product_id: 'p-1', qty: '1.000', unit_price_minor: minor, line_total_minor: minor, price_source: 'list' }];
    server.resolve = (body) => Promise.resolve(body.price_list_id
      ? { price_list_id: 'w', price_list: 'Wholesale', origin: 'request', lines: priced(2_500) }
      : { price_list_id: 'b', price_list: 'Test Buyer list', origin: 'customer', lines: priced(2_000) });
    const { newLine } = await import('../areas/staff/retail/sale-state');
    // The list was chosen before the page opened, so no answer without it was seen here.
    sessionStorage.setItem(`retail-draft:sale:${seller.user_id}:${branch}`, JSON.stringify({ key: 'k-1', draft: { branchId: branch, method: 'cash', newBuyerName: '', newBuyerContact: '', dueDate: '', customerId: 'c-1', priceListId: 'w', lines: [newLine(rope)] } }));
    mount(<RecordSale />, testOffline(seller, { catalogue: copy() }));
    const own = await screen.findByRole('radio', { name: 'Test Buyer list' });
    expect((screen.getByRole('radio', { name: 'Retail' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('radio', { name: 'Wholesale' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('price-list-in-force').textContent).toContain('Test Buyer list is the list of this customer');
    fireEvent.click(own);
    await waitFor(() => expect(screen.getByTestId('line-total-0').textContent).toContain('2,000'));
    expect(screen.getByRole('radio', { name: 'Test Buyer list' }).getAttribute('aria-checked')).toBe('true');
    expect(groups).not.toHaveBeenCalled();
  });

  it('is told and given the way back when the owner closes the list during the sale', async () => {
    let open = true;
    server.lists = () => Promise.resolve(open ? [said('w', 'Wholesale', true)] : []);
    server.resolve = (body) => (body.price_list_id && !open
      ? Promise.reject(new RetailError('Test refusal', 403, 'permission_denied'))
      : Promise.resolve({ lines: [{ product_id: 'p-1', qty: '1.000', unit_price_minor: body.price_list_id ? 2_500 : 3_000, line_total_minor: body.price_list_id ? 2_500 : 3_000, price_source: body.price_list_id ? 'list' : 'retail' }] }));
    mount(<RecordSale />, testOffline(seller, { catalogue: copy() }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Wholesale' }));
    open = false;
    await pickItem('Test Rope 5m');
    const alert = await screen.findByTestId('price-list-off');
    expect(alert.textContent).toContain('You can no longer sell at the prices chosen for this sale.');
    fireEvent.click(screen.getByRole('button', { name: 'Use the normal prices' }));
    await waitFor(() => expect(screen.getByTestId('line-total-0').textContent).toContain('3,000'));
    expect(screen.queryByTestId('price-list-off')).toBeNull();
  });
});

describe('the copy on the phone', () => {
  it('keeps the lists for whoever sells, and only those opened to staff for whoever may not set them', async () => {
    expect([keepsPriceLists(owner), keepsPriceLists(seller), keepsPriceLists({ ...seller, module_capabilities: { retail: [] } })]).toEqual([true, true, false]);
    const held = copy(list('w', 'Wholesale', 2_500, true), list('b', 'Test Buyer list', 2_000, false));
    // The owner's copy, once they are no longer the owner: at once, before the server is asked again.
    expect(withoutHiddenCosts(held, seller).priceLists?.map((l) => l.id)).toEqual(['w']);
    expect(withoutHiddenCosts(held, owner)).toBe(held);
    const store = { ...seller, permissions: ['retail.stock.read'] };
    expect(withoutHiddenCosts(held, store).priceLists).toBeUndefined();
  });

  it('takes what the server says now in place of what it held', async () => {
    const source = { priceLists: async () => ({ lists: [], off: false }) } as never;
    expect(await readPriceLists(source, seller)).toEqual({ priceLists: [], listsOff: false });
  });
});
