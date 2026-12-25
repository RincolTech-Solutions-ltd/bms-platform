// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Customer, Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// Issue #1402 (ADR-216): Items and Customers who owe on a phone, on the header of My stock. A line opens the item or the customer,
// where every action is; the button in the bar adds; the filters are chips and a sheet; and a session sees no more than it did. Fabricated names,
// numbers and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const listCatalogue = vi.fn();
const listCustomerPage = vi.fn();
const createCustomer = vi.fn();
const updateCustomer = vi.fn();
const setCustomerPricing = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCatalogue: (q: unknown) => listCatalogue(q),
      // Which items the server calls low and out (issue #1512).
      // A deleted one (p9) is among them only when those are asked for.
      listStock: (q: { level?: string; includeInactive?: boolean }) => Promise.resolve(q.level === 'out' ? [{ product_id: 'p2' }, ...(q.includeInactive ? [{ product_id: 'p9' }] : [])] : []),
      listCustomerPage: (q: unknown) => listCustomerPage(q),
      createCustomer: (b: unknown) => createCustomer(b),
      updateCustomer: (id: string, v: number, b: unknown) => updateCustomer(id, v, b),
      setCustomerPricing: (id: string, v: number, b: unknown) => setCustomerPricing(id, v, b),
      listCustomerGroups: () => Promise.resolve([{ id: 'g1', name: 'Test Traders Group', active: true, version: 1 }]),
      listPriceLists: () => Promise.resolve([{ id: 'l1', name: 'Test Trade List', active: true, version: 1 }]),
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
const { Route: QuickAddRoute } = await import('./quick-add');
const QuickAddPage = QuickAddRoute.options.component as () => ReactNode;
const { RetailError } = await import('../../../api/retail');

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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch }}>{page}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return { client };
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
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const f of [listCatalogue, listCustomerPage, createCustomer, updateCustomer, setCustomerPricing]) f.mockReset();
});

describe('Items on a phone', () => {
  it('opens on the search, the categories as chips and the items, with nothing else before them', async () => {
    showItems();
    await screen.findByRole('button', { name: /Test cable 2\.5mm/ });
    await waitFor(() => expect(chips()).toEqual(['Test Cables 9', 'Test Lighting 4']));
    expect(headings()).toEqual([]);
    for (const gone of ['Count stock', 'Buy stock', 'Add an item', 'Add many items']) expect(screen.queryByRole('link', { name: gone })).toBeNull();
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

  it('says Out of stock of a deleted item that is finished, not that the shop never had it', async () => {
    listCatalogue.mockResolvedValue({ items: [...items, { ...items[1], id: 'p9', code: 'LG-9', description: 'Test old bulb', active: false }] });
    showItems();
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('radio', { name: 'Deleted only' }));
    await waitFor(() => expect([...document.querySelectorAll('.stock-row')].find((r) => r.textContent?.includes('Test old bulb'))?.textContent).toContain('Out of stock'));
    expect(document.body.textContent).not.toContain('None yet');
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

  it('opens Quick add by its button in the bar, in one tap', async () => {
    showItems();
    expect((await screen.findByRole('link', { name: 'Quick add' })).getAttribute('href')).toBe('/staff/retail/quick-add');
    expect(screen.queryByRole('button', { name: 'Add an item' })).toBeNull();
  });

  it('leads from Quick add to Add an item, with every other way to add in one row over that form', async () => {
    // Quick add reads its address, so it is drawn as a route.
    const root = createRootRoute();
    const routeTree = root.addChildren([createRoute({ getParentRoute: () => root, path: '/staff/retail/quick-add', component: QuickAddPage })]);
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/quick-add'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: admin, branch: hq }}><RouterProvider router={router as never} /></StaffContext.Provider>
      </QueryClientProvider>,
    );
    const more = (await screen.findByRole('link', { name: 'Add an item with more details' })).getAttribute('href') ?? '';
    expect(more).toBe('/staff/retail/catalogue/products?item=new');
    cleanup();
    showItems(admin, hq, more);
    fireEvent.click(await screen.findByRole('button', { name: 'Other ways to add items' }));
    for (const way of ['Quick add', 'Add many items', 'Add an item with sizes and colours', 'Join items as sizes of one item']) expect(screen.getByRole('link', { name: way })).toBeTruthy();
    expect(document.querySelector('.lh-search')).toBeNull();
  });

  it('leaves the price out when none was sent, and says No price yet only when nobody set one', async () => {
    listCatalogue.mockResolvedValue({ items: items.map(({ sell_minor: _sell, ...p }) => p) });
    showItems();
    await screen.findByRole('button', { name: /Test cable 2\.5mm/ });
    expect(document.querySelector('.ps-list')?.textContent).not.toContain('price');
    cleanup();
    listCatalogue.mockResolvedValue({ items: [{ ...items[0], sell_minor: 0 }] });
    showItems();
    expect((await screen.findByRole('button', { name: /Test cable 2\.5mm/ })).textContent).toContain('No selling price yet');
  });

  it('does not call an item out of stock before its stock is read', async () => {
    listCatalogue.mockResolvedValue({ items: [items[1], (({ qty: _qty, ...p }) => p)(items[0] as Product)] });
    showItems();
    expect((await screen.findByRole('button', { name: /Test cable 2\.5mm/ })).textContent).toContain('Not known yet');
    expect(screen.getByRole('button', { name: /Test bulb 9W/ }).textContent).toContain('Out of stock');
  });

  it('says offline that a shop never loaded is not on this phone, also with a category remembered', async () => {
    localStorage.setItem('bms.findChip.items', 'c1');
    onlineManager.setOnline(false);
    showItems();
    expect(await screen.findByText('This list is not on this phone yet. It shows when you are online.')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('opens an item on its form, with the quantity, name and price one tap away, and its stock in each shop', async () => {
    showItems();
    fireEvent.click(await screen.findByRole('button', { name: /Test cable 2\.5mm/ }));
    expect(await screen.findByRole('button', { name: /^Change quantity, name or price/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the item' }).getAttribute('href')).toBe('/staff/retail/items/p1');
  });

  it('has no stock column with every shop chosen, and never calls an unread stock out of stock', async () => {
    listCatalogue.mockResolvedValue({ items: items.map(({ qty: _qty, ...p }) => p) });
    showItems(admin, ALL_BRANCHES);
    await screen.findByRole('button', { name: /Test cable 2\.5mm/ });
    expect(screen.getByRole('button', { name: /Test cable 2\.5mm/ }).textContent).toContain('UGX 230,000');
    expect(document.querySelector('.ps-list')?.textContent).not.toMatch(/Out of stock|None yet|Not known/);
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
    expect(headings()).toEqual(['Customer', 'Owes, all shops']);
    expect(document.querySelector('.lh-chips')).toBeNull();
  });

  it('opens a customer onto the calls, the prices, the account and Edit, and saves an edit there', async () => {
    updateCustomer.mockResolvedValue({ ...customers[0], name: 'Test Buyer 01 Ltd', version: 2 });
    showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    const open = sheet('Test Buyer 01');
    for (const link of ['Call Test Buyer 01', 'Text Test Buyer 01', 'WhatsApp Test Buyer 01', 'Open the account of Test Buyer 01']) expect(within(open).getByRole('link', { name: link })).toBeTruthy();
    expect(open.textContent).toContain('Owes UGX 103,500 on credit sales, all shops.');
    expect(within(open).getByRole('button', { name: 'Change the prices of Test Buyer 01' })).toBeTruthy();
    fireEvent.click(within(open).getByRole('button', { name: 'Edit Test Buyer 01' }));
    fireEvent.change(within(open).getByLabelText('Name'), { target: { value: 'Test Buyer 01 Ltd' } });
    listCustomerPage.mockResolvedValue({ items: [{ ...customers[0], name: 'Test Buyer 01 Ltd', version: 2 }] });
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateCustomer).toHaveBeenCalledWith('b1', 1, { name: 'Test Buyer 01 Ltd' }));
    expect(await screen.findByRole('dialog', { name: 'Test Buyer 01 Ltd' })).toBeTruthy();
  });

  it('adds a customer by the button in the bar and opens them, so their account is one tap on', async () => {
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

  /** One customer past the list's first page, just added: the list's answer never holds them. */
  const addUnlisted = async () => {
    createCustomer.mockResolvedValue({ id: 'b9', name: 'Test Wholesaler', version: 1 });
    showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a customer' }));
    fireEvent.change(within(sheet('Add a customer')).getByLabelText('Name'), { target: { value: 'Test Wholesaler' } });
    fireEvent.click(within(sheet('Add a customer')).getByRole('button', { name: 'Add customer' }));
    return screen.findByRole('dialog', { name: 'Test Wholesaler' });
  };
  const editContact = (open: HTMLElement, contact: string) => {
    fireEvent.click(within(open).getByRole('button', { name: /^Edit / }));
    fireEvent.change(within(open).getByLabelText('Phone or other contact'), { target: { value: contact } });
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
  };

  it('keeps a customer who is not in the list up to date through a price change and two edits', async () => {
    const open = await addUnlisted();
    setCustomerPricing.mockResolvedValue({ id: 'b9', name: 'Test Wholesaler', customer_group_id: 'g1', version: 2 });
    fireEvent.click(within(open).getByRole('button', { name: 'Change the prices of Test Wholesaler' }));
    await within(open).findByRole('option', { name: 'Test Traders Group' });
    fireEvent.change(within(open).getByLabelText('Customer group'), { target: { value: 'g1' } });
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(open.textContent).toContain('Group: Test Traders Group.'));
    expect(setCustomerPricing).toHaveBeenCalledWith('b9', 1, { customer_group_id: 'g1' });

    updateCustomer.mockResolvedValue({ id: 'b9', name: 'Test Wholesaler', contact: '0700 000 091', customer_group_id: 'g1', version: 3 });
    editContact(open, '0700 000 091');
    await waitFor(() => expect(updateCustomer).toHaveBeenLastCalledWith('b9', 2, { contact: '0700 000 091' }));
    await waitFor(() => expect(open.textContent).toContain('0700 000 091'));
    expect(open.textContent).toContain('Owes nothing');
    await within(open).findByRole('button', { name: /^Edit / });
    editContact(open, '0700 000 092');
    await waitFor(() => expect(updateCustomer).toHaveBeenLastCalledWith('b9', 3, { contact: '0700 000 092' }));
  });

  it('starts a refused edit again from the newest details, also under a new name on a later page, and says what was typed', async () => {
    const open = await addUnlisted();
    listCustomerPage.mockImplementation((q: { query?: string; cursor?: string }) => Promise.resolve(
      q.query ? { items: [] } : q.cursor ? { items: [{ id: 'b9', name: 'Test Wholesaler Two', contact: '0700 000 099', balance_minor: 5000, version: 4 }] } : { items: customers, next_cursor: 'next' }));
    updateCustomer.mockRejectedValue(new RetailError('Changed', 409, 'version_conflict'));
    editContact(open, '0700 000 091');
    const fresh = await screen.findByRole('dialog', { name: 'Test Wholesaler Two' });
    expect(await within(fresh).findByText('Someone else changed Test Wholesaler Two while this form was open, so nothing was saved.')).toBeTruthy();
    expect(within(fresh).getByText(/You had chosen: phone or other contact 0700 000 091\./)).toBeTruthy();
    expect((within(fresh).getByLabelText('Phone or other contact') as HTMLInputElement).value).toBe('0700 000 099');
    updateCustomer.mockResolvedValue({ id: 'b9', name: 'Test Wholesaler Three', contact: '0700 000 099', version: 5 });
    fireEvent.change(within(fresh).getByLabelText('Name'), { target: { value: 'Test Wholesaler Three' } });
    fireEvent.click(within(fresh).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateCustomer).toHaveBeenLastCalledWith('b9', 4, { name: 'Test Wholesaler Three' }));
    await waitFor(() => expect(within(fresh).queryByLabelText('Name')).toBeNull());
  });

  it('sends only what was typed, with the version the form opened on, when the list read a newer one meanwhile', async () => {
    const { client } = showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    const open = sheet('Test Buyer 01');
    fireEvent.click(within(open).getByRole('button', { name: /^Edit / }));
    // A colleague changes the phone number, and the list reads itself again.
    const theirs = { ...customers[0], contact: '0700 000 088', version: 2 };
    listCustomerPage.mockResolvedValue({ items: [theirs, customers[1]] });
    await act(() => client.invalidateQueries({ queryKey: ['retail'] }));
    await waitFor(() => expect(open.textContent).toContain('0700 000 088'));
    updateCustomer.mockRejectedValueOnce(new RetailError('Changed', 409, 'version_conflict'));
    fireEvent.change(within(open).getByLabelText('Name'), { target: { value: 'Test Buyer 01 Ltd' } });
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateCustomer).toHaveBeenLastCalledWith('b1', 1, { name: 'Test Buyer 01 Ltd' }));
    expect(await within(open).findByText(/You had chosen: name Test Buyer 01 Ltd\./)).toBeTruthy();
    expect((within(open).getByLabelText('Phone or other contact') as HTMLInputElement).value).toBe('0700 000 088');
  });

  it('never takes off a price list a colleague gave meanwhile: the refused form starts again from it', async () => {
    showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    const open = sheet('Test Buyer 01');
    fireEvent.click(within(open).getByRole('button', { name: 'Change the prices of Test Buyer 01' }));
    await within(open).findByRole('option', { name: 'Test Traders Group' });
    await within(open).findByRole('option', { name: 'Test Trade List' });
    fireEvent.change(within(open).getByLabelText('Customer group'), { target: { value: 'g1' } });
    listCustomerPage.mockResolvedValue({ items: [{ ...customers[0], price_list_id: 'l1', version: 2 }, customers[1]] });
    setCustomerPricing.mockRejectedValueOnce(new RetailError('Changed', 409, 'version_conflict'));
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    expect(await within(open).findByText(/You had chosen: customer group Test Traders Group\./)).toBeTruthy();
    expect(setCustomerPricing).toHaveBeenLastCalledWith('b1', 1, { customer_group_id: 'g1' });
    expect((within(open).getByLabelText(/^Own price list/) as HTMLSelectElement).value).toBe('l1');
    expect((within(open).getByLabelText('Customer group') as HTMLSelectElement).value).toBe('');
    setCustomerPricing.mockResolvedValue({ ...customers[0], customer_group_id: 'g1', price_list_id: 'l1', version: 3 });
    fireEvent.change(within(open).getByLabelText('Customer group'), { target: { value: 'g1' } });
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(setCustomerPricing).toHaveBeenLastCalledWith('b1', 2, { customer_group_id: 'g1', price_list_id: 'l1' }));
  });

  it('keeps the old version when the newest details could not be read, so the next save is refused too', async () => {
    showBuyers();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    const open = sheet('Test Buyer 01');
    listCustomerPage.mockRejectedValue(new Error('No internet'));
    updateCustomer.mockRejectedValue(new RetailError('Changed', 409, 'version_conflict'));
    editContact(open, '0700 000 091');
    expect(await within(open).findByText(/^What they saved could not be read/)).toBeTruthy();
    expect((within(open).getByLabelText('Phone or other contact') as HTMLInputElement).value).toBe('0700 000 091');
    fireEvent.click(within(open).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateCustomer).toHaveBeenCalledTimes(2));
    expect(updateCustomer).toHaveBeenLastCalledWith('b1', 1, { contact: '0700 000 091' });
  });

  it('shows nothing of prices or accounts where they are off', async () => {
    showBuyers({ ...admin, module_capabilities: { retail: [] } } as unknown as Me);
    fireEvent.click(await screen.findByRole('button', { name: /^Test Buyer 01/ }));
    expect(within(sheet('Test Buyer 01')).queryByTestId('buyer-pricing')).toBeNull();
    expect(within(sheet('Test Buyer 01')).queryByTestId('buyer-account')).toBeNull();
  });
});
