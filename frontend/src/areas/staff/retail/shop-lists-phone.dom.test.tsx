// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Customer, Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// Issue #1402 (ADR-216): Items and Customers who owe on a phone, on the header of My stock. A line opens the item or the customer,
// where every action is; the + adds; the filters are chips and a sheet; and a session sees no more than it did. Fabricated names,
// numbers and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const listCatalogue = vi.fn();
const listCustomerPage = vi.fn();
const createCustomer = vi.fn();
const updateCustomer = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCatalogue: (q: unknown) => listCatalogue(q),
      listCustomerPage: (q: unknown) => listCustomerPage(q),
      createCustomer: (b: unknown) => createCustomer(b),
      updateCustomer: (id: string, v: number, b: unknown) => updateCustomer(id, v, b),
      listCustomerGroups: () => Promise.resolve([]),
      listPriceLists: () => Promise.resolve([]),
      listUnits: () => Promise.resolve([{ id: 'u1', name: 'roll', active: true, version: 1 }]),
      getProduct: () => new Promise(() => undefined),
      listCategories: () => Promise.resolve([
        { id: 'c1', name: 'Test Cables', active: true, product_count: 9, version: 1 },
        { id: 'c2', name: 'Test Lighting', active: true, product_count: 4, version: 1 },
      ]),
    },
  };
});

const { router: appRouter } = await import('../../../app/router');
const { ProductsPage } = await import('./catalogue-products');
const { BuyersPage } = await import('./catalogue-people');

const admin = { ...mockMe('admin'), module_capabilities: { retail: ['price_lists', 'customer_accounts'] } } as unknown as Me;
const hq = admin.branches?.[0]?.id ?? '';
const items: Product[] = [
  { id: 'p1', code: 'CB-1', description: 'Test cable 2.5mm', category: 'Test Cables', category_id: 'c1', unit: 'roll', qty: '4.000', sell_minor: 230000, active: true },
  { id: 'p2', code: 'LG-1', description: 'Test bulb 9W', category: 'Test Lighting', category_id: 'c2', unit: 'pc', qty: '0.000', sell_minor: 6000, active: true },
];
const customers: Customer[] = [
  { id: 'b1', name: 'Test Buyer 01', contact: '0700 000 017', balance_minor: 103500, version: 1 },
  { id: 'b2', name: 'Test Buyer 02', balance_minor: 0, version: 1 },
];

function show(page: ReactNode, path: string, me: Me = admin, branch = hq) {
  // The app's own address, which a screen writes its open record to.
  window.history.replaceState({}, '', path);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch }}>{page}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}
const showItems = (me?: Me, branch?: string, path = '/staff/retail/catalogue/products') => show(<ProductsPage />, path, me, branch);
const showBuyers = (me?: Me) => show(<BuyersPage />, '/staff/retail/catalogue/buyers', me);

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as Record<string, unknown>;
const chips = () => within(screen.getByRole('group', { name: 'Filters' })).getAllByRole('button').map((b) => `${b.getAttribute('aria-pressed') === 'true' ? '+' : ''}${b.textContent}`);
const chip = (name: RegExp) => within(screen.getByRole('group', { name: 'Filters' })).getByRole('button', { name });
const headings = () => [...document.querySelectorAll('.lh-heads .ps-headings > span')].map((h) => h.textContent);

beforeEach(() => {
  localStorage.clear();
  listCatalogue.mockResolvedValue({ items });
  listCustomerPage.mockResolvedValue({ items: customers });
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const f of [listCatalogue, listCustomerPage, createCustomer, updateCustomer]) f.mockReset();
});

describe('Items on a phone', () => {
  it('opens on the search, the categories as chips and the items, with nothing else before them', async () => {
    showItems();
    await screen.findByRole('button', { name: /Test cable 2\.5mm/ });
    await waitFor(() => expect(chips()).toEqual(['Test Cables 9', 'Test Lighting 4']));
    expect(headings()).toEqual(['Category', 'In stock', 'Selling price']);
    for (const gone of ['Count stock', 'Buy stock', 'Quick add', 'Add many items']) expect(screen.queryByRole('link', { name: gone })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('chooses a category by its chip, counts its lines and takes it off again', async () => {
    showItems();
    await waitFor(() => expect(chips()).toHaveLength(2));
    listCatalogue.mockResolvedValue({ items: items.slice(1) });
    fireEvent.click(chip(/^Test Lighting/));
    await waitFor(() => expect(last(listCatalogue).categoryId).toBe('c2'));
    await waitFor(() => expect(chips()).toEqual(['+Test Lighting 1', 'Test Cables 9']));
    fireEvent.click(chip(/^Test Lighting/));
    await waitFor(() => expect(last(listCatalogue).categoryId).toBe(''));
  });

  it('shows the deleted ones from the sheet, and says so on a chip', async () => {
    showItems();
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('radio', { name: 'Deleted only' }));
    await waitFor(() => expect(last(listCatalogue).active).toBe(false));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('button', { name: /^Show/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(chips()[0]).toBe('+Deleted only');
    fireEvent.click(chip(/^Deleted only/));
    await waitFor(() => expect(last(listCatalogue).active).toBe(true));
  });

  it('opens Add an item by the +, with every other way to add in one row over the form', async () => {
    showItems();
    fireEvent.click(await screen.findByRole('button', { name: 'Add an item' }));
    const others = await screen.findByRole('button', { name: 'Other ways to add items' });
    fireEvent.click(others);
    for (const way of ['Quick add', 'Add many items', 'Add an item with sizes and colours', 'Join items as sizes of one item']) expect(screen.getByRole('link', { name: way })).toBeTruthy();
    expect(document.querySelector('.lh-search')).toBeNull();
  });

  it('opens an item on its form, with Change price and its stock in each shop', async () => {
    showItems();
    fireEvent.click(await screen.findByRole('button', { name: /Test cable 2\.5mm/ }));
    expect(await screen.findByRole('button', { name: 'Change price' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the item' }).getAttribute('href')).toBe('/staff/retail/items/p1');
  });

  it('has no stock column with every shop chosen, and never calls an unread stock out of stock', async () => {
    listCatalogue.mockResolvedValue({ items: items.map(({ qty: _qty, ...p }) => p) });
    showItems(admin, ALL_BRANCHES);
    await screen.findByRole('button', { name: /Test cable 2\.5mm/ });
    expect(headings()).toEqual(['Category', 'Selling price']);
    expect(document.querySelector('.ps-list')?.textContent).not.toContain('Out of stock');
  });

  it('offers no + to someone who may not add, and tells them why', async () => {
    const seller = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.profit.read') } as Me;
    showItems(seller);
    await screen.findByRole('button', { name: /Test cable 2\.5mm/ });
    expect(screen.queryByRole('button', { name: 'Add an item' })).toBeNull();
    expect(screen.getByTestId('items-needs-cost')).toBeTruthy();
  });
});

describe('Customers who owe on a phone', () => {
  const sheet = (name: string) => screen.getByRole('dialog', { name });

  it('is a row a customer with what they owe, and no button on it', async () => {
    showBuyers();
    const row = await screen.findByRole('button', { name: /^Test Buyer 01/ });
    expect(row.textContent).toContain('0700 000 017');
    expect(row.textContent).toContain('UGX 103,500');
    expect(screen.getByRole('button', { name: /^Test Buyer 02/ }).textContent).toContain('Nothing');
    expect(within(screen.getByRole('list', { name: 'Customers' })).getAllByRole('button')).toHaveLength(2);
    expect(headings()).toEqual(['Customer', 'Owes, all your branches']);
    expect(document.querySelector('.lh-chips')).toBeNull();
  });

  it('opens a customer onto the calls, the prices, the account and Edit, and saves an edit there', async () => {
    updateCustomer.mockResolvedValue({ ...customers[0], name: 'Test Buyer 01 Ltd', version: 2 });
    showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    const open = sheet('Test Buyer 01');
    for (const link of ['Call Test Buyer 01', 'Text Test Buyer 01', 'WhatsApp Test Buyer 01', 'Open the account of Test Buyer 01']) expect(within(open).getByRole('link', { name: link })).toBeTruthy();
    expect(open.textContent).toContain('Owes UGX 103,500 on credit sales, all your branches.');
    expect(within(open).getByRole('button', { name: 'Change the prices of Test Buyer 01' })).toBeTruthy();
    fireEvent.click(within(open).getByRole('button', { name: 'Edit Test Buyer 01' }));
    fireEvent.change(within(open).getByLabelText('Name'), { target: { value: 'Test Buyer 01 Ltd' } });
    listCustomerPage.mockResolvedValue({ items: [{ ...customers[0], name: 'Test Buyer 01 Ltd', version: 2 }] });
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateCustomer).toHaveBeenCalledWith('b1', 1, { name: 'Test Buyer 01 Ltd' }));
    expect(await screen.findByRole('dialog', { name: 'Test Buyer 01 Ltd' })).toBeTruthy();
  });

  it('adds a customer by the + and opens them, so their account is one tap on', async () => {
    createCustomer.mockResolvedValue({ id: 'b3', name: 'Test Buyer 03', version: 1 });
    showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a customer' }));
    const add = sheet('Add a customer');
    fireEvent.change(within(add).getByLabelText('Name'), { target: { value: 'Test Buyer 03' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add customer' }));
    const opened = await screen.findByRole('dialog', { name: 'Test Buyer 03' });
    expect(within(opened).getByRole('link', { name: 'Open the account of Test Buyer 03' })).toBeTruthy();
    expect(opened.textContent).toContain('Owes nothing');
  });

  it('shows nothing of prices or accounts where they are off', async () => {
    showBuyers({ ...admin, module_capabilities: { retail: [] } } as unknown as Me);
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    expect(within(sheet('Test Buyer 01')).queryByTestId('buyer-pricing')).toBeNull();
    expect(within(sheet('Test Buyer 01')).queryByTestId('buyer-account')).toBeNull();
  });
});
