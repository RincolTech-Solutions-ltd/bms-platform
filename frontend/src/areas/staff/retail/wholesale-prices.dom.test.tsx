// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Product, RetailApi } from '../../../api/retail';
import { createMockRetail, mockMe, setMockEntryNorms } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { chooseCategory } from '../../../test-utils/category-picker';
import { pickData, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';

// Wholesale prices filled in where an item is added (Quick add) or restocked (Buy stock), Wholesale on Price lists from the start, and the
// choice on Sell once there is a price (issue #1613, ADR-243), against the mock that follows the server's rules. Invented names and figures.

vi.setConfig({ testTimeout: 30000 });

let shop: RetailApi;
vi.mock('../../../api/retail', async (original) => ({
  ...(await original<typeof import('../../../api/retail')>()),
  retail: new Proxy({}, { get: (_, name: keyof RetailApi) => (...a: never[]) => (shop[name] as (...x: never[]) => unknown)(...a) }),
}));

const { QuickAddForm } = await import('./quick-add');
const { RestockPage, RestockSaved } = await import('./restock');
const { PriceLists } = await import('./price-lists');
const { PriceListChoice } = await import('./sale-price-list');

const base = mockMe('admin');
const owner: Me = { ...base, branches: [base.branches![0]!], module_capabilities: { retail: ['price_lists', 'units'] } };
const branch = owner.branches?.[0]?.id ?? '';
const without = (permission: string): Me => {
  const scopes = { ...(owner.permission_scopes ?? {}) };
  delete scopes[permission];
  return { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== permission), permission_scopes: scopes };
};

function open(node: ReactNode, me: Me = owner, at = '/staff/retail/restock') {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [at] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return client;
}

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const box = (unit: string) => screen.getByLabelText(new RegExp(`^Wholesale price for one ${unit}`)) as HTMLInputElement;
const openRow = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^Wholesale prices/ }));
  await screen.findByText(/^Sell takes these prices|switched off\. Switch one on/);
};
const listed = async (productId: string) => Promise.all((await shop.listPriceLists()).map(async (l) => [l.name, ((await shop.listPriceListItems(l.id ?? '', { productId })).items ?? []).map((i) => [i.unit, i.price_minor])]));
let bulb: Product;

beforeEach(async () => {
  shop = createMockRetail();
  await shop.changeCapabilities({ price_lists: true, units: true }, (await shop.capabilities()).version);
  const [found] = await shop.listProducts({ query: 'P003' });
  bulb = await shop.getProduct(found?.id ?? '');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

/** Fills Quick add with an item it had before; what is typed for wholesale is up to the test. */
function item(name: string) {
  type(/^Name/, name);
  type(/^Buying price per/, '700');
  type(/^Selling price per/, '1000');
  fireEvent.click(screen.getByRole('radio', { name: 'Stock I had before using the app' }));
  type(/^How many/, '5');
}
const add = async () => {
  await settle();
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  await screen.findByTestId('qa-done');
};

describe('Quick add', () => {
  it('saves the first wholesale price with the item, in a list Wholesale nobody had to make', async () => {
    open(<QuickAddForm />);
    await openRow();
    item('Test Cable 01');
    fireEvent.change(box('.*'), { target: { value: '900' } });
    await add();
    expect(screen.getByTestId('wholesale-saved').textContent).toContain('UGX 900 for one');
    const [made] = await shop.listProducts({ query: 'Test Cable 01' });
    expect(await listed(made?.id ?? '')).toEqual([['Wholesale', [[made?.unit, 900]]]]);
  });

  it('says what an empty package sells at, with the prices on the form', async () => {
    await shop.createUnit('Test Roll');
    open(<QuickAddForm />);
    item('Test Cable 03');
    fireEvent.click(await screen.findByRole('radio', { name: 'Yes' }));
    const row = await screen.findByTestId('package-row');
    const roll = await within(row).findByRole('option', { name: 'Test Roll' });
    fireEvent.change(roll.closest('select') as HTMLSelectElement, { target: { value: (roll as HTMLOptionElement).value } });
    fireEvent.change(row.querySelector('input') as HTMLInputElement, { target: { value: '100' } });
    await openRow();
    fireEvent.change(box('piece'), { target: { value: '900' } });
    expect(await screen.findByText('Left empty, one test roll sells at UGX 90,000 (100 x UGX 900).')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Wholesale prices/ }).textContent).toContain('UGX 900 for one piece, test roll at UGX 90,000');
  });

  it('stays one closed row, and sends nothing of it when it is left alone', async () => {
    const send = vi.spyOn(shop, 'quickAdd');
    open(<QuickAddForm />);
    const row = await screen.findByRole('button', { name: /^Wholesale prices None/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    item('Test Cable 02');
    await add();
    expect(Object.keys(send.mock.calls[0]?.[0] ?? {}).filter((k) => k.startsWith('wholesale'))).toEqual([]);
    expect(await shop.listPriceLists()).toEqual([]);
  });

  it('warns whoever may see profit of a price below the cost, not of the cost itself, and still saves it', async () => {
    open(<QuickAddForm />);
    await openRow();
    item('Test Cable 03');
    fireEvent.change(box('.*'), { target: { value: '700' } });
    expect(screen.getByTestId('qa-wholesale').textContent).not.toMatch(/buying price|Too low/);
    fireEvent.change(box('.*'), { target: { value: '699' } });
    expect(screen.getByTestId('qa-wholesale').textContent).toContain('This is below the buying price, UGX 700.');
    await add();
  });

  it('says a price that is too low while it is typed, by the cost and not by the minimum profit (issues #1625 and #1787)', async () => {
    const category = (await shop.createCategory('Test Cables')).id ?? '';
    await shop.changeProfitBands((await shop.profitBands()).version ?? 1, {
      bands: [{ from_cost_minor: 0, min_profit_minor: 50 }], sets: [{ name: 'Test set', bands: [{ from_cost_minor: 0, min_profit_minor: 250 }], category_ids: [category], price_list_ids: [] }],
    });
    const check = vi.spyOn(shop, 'checkWholesalePrices');
    open(<QuickAddForm />);
    await openRow();
    item('Test Cable 06');
    fireEvent.change(box('.*'), { target: { value: '690' } });
    expect(await screen.findByText('Too low to sell at: the lowest price allowed is UGX 700.')).toBeTruthy();
    await chooseCategory(screen.getByRole('combobox', { name: /^Category/ }), 'Test Cables');
    fireEvent.change(box('.*'), { target: { value: '700' } });
    await waitFor(() => expect(check.mock.calls.at(-1)?.[0]).toMatchObject({ category_id: category, cost_minor: 700, prices: [{ price_minor: 700 }] }));
    await settle();
    expect(screen.queryByText(/^Too low/)).toBeNull();
    expect(await screen.findByText('Staff cannot sell below these prices.')).toBeTruthy();
    await add();
  });

  it('is not there for someone who may not change price lists, nor where the business has none', async () => {
    open(<QuickAddForm />, without('retail.pricelist.manage'));
    await settle();
    expect(screen.queryByText('Wholesale prices')).toBeNull();
    cleanup();
    open(<QuickAddForm />, { ...owner, module_capabilities: { retail: ['units'] } });
    await settle();
    expect(screen.queryByText('Wholesale prices')).toBeNull();
  });

  it('with several lists and none named Wholesale asks which, and takes a price only then', async () => {
    await shop.createPriceList({ name: 'Hotels' });
    const schools = await shop.createPriceList({ name: 'Schools' });
    const send = vi.spyOn(shop, 'quickAdd');
    open(<QuickAddForm />);
    fireEvent.click(await screen.findByRole('button', { name: /^Wholesale prices Choose the list/ }));
    expect(screen.queryByLabelText(/^Wholesale price for one/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Schools' }));
    expect(screen.getByTestId('qa-wholesale-list').textContent).toContain('Schools');
    item('Test Cable 04');
    fireEvent.change(box('.*'), { target: { value: '900' } });
    await add();
    expect(send.mock.calls[0]?.[0]).toMatchObject({ wholesale_list_id: schools.id });
  });

  it('says so when every list is switched off, and makes no new one', async () => {
    const l = await shop.createPriceList({ name: 'Hotels' });
    await shop.updatePriceList(l.id ?? '', l.version ?? 1, { active: false });
    open(<QuickAddForm />);
    await openRow();
    expect(await screen.findByText('Your price lists are switched off. Switch one on in Price lists first.')).toBeTruthy();
    expect(screen.queryByLabelText(/^Wholesale price for one/)).toBeNull();
  });
});

describe('who can use the list (issue #1808)', () => {
  it('is said on Quick add, and nowhere on Buy stock', async () => {
    await shop.openWholesaleList();
    open(<QuickAddForm />);
    await openRow();
    expect((await screen.findByTestId('qa-wholesale-staff')).textContent).toContain('Everyone who sells can use Wholesale prices.');
    expect(screen.queryByRole('switch')).toBeNull();
    cleanup();
    open(<RestockPage />);
    await pickItem(bulb.description ?? '');
    await openRow();
    await waitFor(() => expect(screen.getByLabelText(/^Wholesale price for one/)).toBeTruthy());
    expect(screen.queryByText(/can use Wholesale prices/)).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('a price typed for a list that is not there any more', () => {
  it('waits on Quick add until the person says where it goes', async () => {
    const l = await shop.openWholesaleList();
    const send = vi.spyOn(shop, 'quickAdd');
    const client = open(<QuickAddForm />);
    await openRow();
    item('Test Cable 05');
    fireEvent.change(box('.*'), { target: { value: '900' } });
    await shop.updatePriceList(l.id ?? '', l.version ?? 1, { active: false });
    const staff = await shop.createPriceList({ name: 'Staff' });
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'price-lists'] }); });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
    expect(screen.getByTestId('qa-wholesale-hold').textContent).toContain('These prices were typed for Wholesale.');
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save them in Staff' }));
    expect(box('.*').value).toBe('900');
    await add();
    expect(send.mock.calls[0]?.[0]).toMatchObject({ wholesale_list_id: staff.id, wholesale_prices: [{ price_minor: 900 }] });
  });
});

describe('Buy stock', () => {
  const line = async () => {
    await pickItem(bulb.description ?? '');
    await openRow();
  };
  const save = async () => {
    type(/^Buying price each/, '700');
    fireEvent.change(document.querySelector('input[id^="q-0-"]') as HTMLInputElement, { target: { value: '5' } });
    await pickData('Supplier', (await shop.listSuppliers())[0]?.name ?? '');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await screen.findByText(/^Purchase saved/, { selector: 'h2' });
  };

  it('shows the price as it is now, sends only what was changed, and says what was saved', async () => {
    const l = await shop.openWholesaleList();
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 4_400, min_qty: '0' });
    const send = vi.spyOn(shop, 'createPurchase');
    open(<RestockPage />);
    await line();
    await waitFor(() => expect(box('.*').value).toBe('4,400'));
    fireEvent.change(box('.*'), { target: { value: '4300' } });
    await save();
    expect(send.mock.calls[0]?.[0]).toMatchObject({ wholesale_list_id: l.id, lines: [{ wholesale_prices: [{ price_minor: 4_300 }] }] });
    expect(screen.getByTestId('wholesale-saved').textContent).toContain('UGX 4,300');
    expect(await listed(bulb.id ?? '')).toEqual([['Wholesale', [[bulb.unit, 4_300]]]]);
  });

  it('never says that no price changed beside a wholesale price that did (issue #1625)', async () => {
    const saved = { id: 'd', purchased_on: '2026-12-01', lines: [], total_minor: 0 };
    const price = { product_id: 'p', description: 'Test Cable', unit_id: 'u', unit: 'Piece', price_minor: 900 };
    const context = { before: {}, supplierName: 'Test Supplier' } as never;
    open(<RestockSaved purchase={{ ...saved, wholesale: { price_list: 'Wholesale', prices: [price] } } as never} context={context} />);
    expect(screen.getByTestId('wholesale-saved').textContent).toContain('UGX 900');
    expect(screen.queryByText('No price changed.')).toBeNull();
    cleanup();
    for (const wholesale of [undefined, { price_list: 'Wholesale', prices: [{ ...price, newer_kept: true }] }]) {
      open(<RestockSaved purchase={{ ...saved, wholesale } as never} context={context} />);
      expect(screen.getByText('No price changed.')).toBeTruthy();
      cleanup();
    }
  });

  it('says nothing of a price too low when the server does not judge the buying price of this person', async () => {
    const check = vi.spyOn(shop, 'checkWholesalePrices').mockResolvedValue({ prices: [] });
    open(<RestockPage />, without('retail.profit.read'));
    await line();
    type(/^Buying price each/, '4000');
    fireEvent.change(box('.*'), { target: { value: '100' } });
    await waitFor(() => expect(check.mock.lastCall?.[0]).toMatchObject({ cost_minor: 4_000, prices: [{ price_minor: 100 }] }));
    await settle();
    expect(screen.queryByText(/^Too low|below the buying price/)).toBeNull();
  });

  it('says a price below the buying price of this delivery while it is typed (issue #1625)', async () => {
    await shop.changeProfitBands((await shop.profitBands()).version ?? 1, { bands: [{ from_cost_minor: 0, min_profit_minor: 500 }] });
    open(<RestockPage />);
    await line();
    type(/^Buying price each/, '4000');
    fireEvent.change(box('.*'), { target: { value: '3900' } });
    expect(await screen.findByText('Too low to sell at: the lowest price allowed is UGX 4,000.')).toBeTruthy();
    type(/^Buying price each/, '3900');
    await waitFor(() => expect(screen.queryByText(/^Too low/)).toBeNull());
  });

  it('keeps the delivery back while the lists of the prices typed are not read, and lets them be taken off', async () => {
    const send = vi.spyOn(shop, 'createPurchase');
    open(<RestockPage />);
    await line();
    fireEvent.change(box('.*'), { target: { value: '4300' } });
    await settle();
    cleanup();
    // The page opened again on a weak line, with its kept draft.
    vi.spyOn(shop, 'listPriceLists').mockImplementation(() => new Promise(() => undefined));
    open(<RestockPage />);
    await screen.findByLabelText(/^Buying price each/);
    type(/^Buying price each/, '700');
    fireEvent.change(document.querySelector('input[id^="q-0-"]') as HTMLInputElement, { target: { value: '5' } });
    await pickData('Supplier', (await shop.listSuppliers())[0]?.name ?? '');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByTestId('line-0-wholesale-hold').textContent).toContain('Wait until the price lists are read, or take the wholesale prices off.');
    fireEvent.click(screen.getByRole('button', { name: 'Take them off' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await screen.findByText(/^Purchase saved/, { selector: 'h2' });
    expect(JSON.stringify(send.mock.calls[0]?.[0])).not.toContain('wholesale');
  });

  it('takes a price off when its box is emptied, and says so first', async () => {
    const l = await shop.openWholesaleList();
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 4_400, min_qty: '0' });
    open(<RestockPage />);
    await line();
    await waitFor(() => expect(box('.*').value).toBe('4,400'));
    fireEvent.change(box('.*'), { target: { value: '' } });
    expect(screen.getByText('This price is taken off when you save.')).toBeTruthy();
    await save();
    expect(await listed(bulb.id ?? '')).toEqual([['Wholesale', []]]);
  });

  it('says what an empty package sells at, under its field and on the closed row', async () => {
    const roll = (await shop.createUnit('Test Roll')).id ?? '';
    await shop.addPack(bulb.id ?? '', { unit_id: roll, holds_unit_id: bulb.unit_id, holds_qty: 100, purpose: 'both' });
    open(<RestockPage />);
    await line();
    fireEvent.change(box('piece'), { target: { value: '4400' } });
    // At the selling price typed on this delivery.
    type(/^Selling price each/, '6500');
    expect(await screen.findByText('Left empty, one Test Roll sells at UGX 440,000 (100 x UGX 4,400).')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Wholesale prices/ }).textContent).toContain('UGX 4,400 for one piece, Test Roll at UGX 440,000');
    fireEvent.change(box('Test Roll'), { target: { value: '430000' } });
    expect(screen.queryByText(/^Left empty/)).toBeNull();
    expect(screen.getByRole('button', { name: /^Wholesale prices/ }).textContent).not.toContain('retail');
  });

  it('says when a package is cheaper at its own selling price, and that a list with a price for everything refuses what has none', async () => {
    const roll = (await shop.createUnit('Test Roll')).id ?? '';
    await shop.addPack(bulb.id ?? '', { unit_id: roll, holds_unit_id: bulb.unit_id, holds_qty: 100, purpose: 'both', sell_minor: 400_000 });
    open(<RestockPage />);
    await line();
    expect(screen.getByText('Sell takes these prices when Wholesale is chosen. A package left empty follows the price for one piece.')).toBeTruthy();
    fireEvent.change(box('piece'), { target: { value: '4400' } });
    expect(await screen.findByText('Left empty, one Test Roll sells at its own retail price, UGX 400,000, which is lower.')).toBeTruthy();
    cleanup();
    sessionStorage.clear();
    await shop.createPriceList({ name: 'Wholesale', strict: true });
    open(<RestockPage />);
    await line();
    expect(screen.getByText('Sell takes these prices when Wholesale is chosen. A package left empty follows the price for one piece.')).toBeTruthy();
    // Such a list sells the package too, now that it has a price to follow, and still refuses what has none (issue #1621).
    fireEvent.change(box('piece'), { target: { value: '3900' } });
    expect(await screen.findByText('Left empty, one Test Roll sells at UGX 390,000 (100 x UGX 3,900).')).toBeTruthy();
    fireEvent.change(box('piece'), { target: { value: '' } });
    fireEvent.change(box('Test Roll'), { target: { value: '390000' } });
    expect(await screen.findByText(/^Left empty, one piece cannot be sold at Wholesale\.$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Wholesale prices/ }).textContent).toContain('no price for piece');
  });

  it('asks about a rare buying unit (ADR-241) beside the wholesale prices, and one Confirm saves both', async () => {
    const carton = (await shop.createUnit('Test Carton')).id ?? '';
    await shop.addPack(bulb.id ?? '', { unit_id: carton, holds_unit_id: bulb.unit_id, holds_qty: 10, purpose: 'both' });
    setMockEntryNorms(bulb.id ?? '', { buy: { lines_read: 12, median_qty: '10', usual_unit_id: carton, usual_unit: 'carton', units: [{ unit_id: carton, lines: 12, median_qty: '10' }] } });
    const send = vi.spyOn(shop, 'createPurchase');
    open(<RestockPage />);
    await line();
    fireEvent.change(box('piece'), { target: { value: '4300' } });
    type(/^Buying price each/, '700');
    fireEvent.change(document.querySelector('input[id^="q-0-"]') as HTMLInputElement, { target: { value: '5' } });
    await pickData('Supplier', (await shop.listSuppliers())[0]?.name ?? '');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    const asked = await screen.findByTestId('entry-warning-unit');
    expect(asked.textContent).toContain('You usually buy this in cartons');
    expect(send).not.toHaveBeenCalled();
    expect(box('piece').value.replace(',', '')).toBe('4300');
    fireEvent.click(within(asked).getByRole('button', { name: /^Confirm/ }));
    await screen.findByText(/^Purchase saved/, { selector: 'h2' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ lines: [{ wholesale_prices: [{ price_minor: 4_300 }] }] });
    setMockEntryNorms(bulb.id ?? '', null);
  });

  it('leaves a price with days of its own to Price lists', async () => {
    const l = await shop.openWholesaleList();
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 4_400, min_qty: '0', valid_to: '2099-12-31' });
    open(<RestockPage />);
    await line();
    expect(await screen.findByText('This price has dates. Change it on Price lists.')).toBeTruthy();
    expect(box('.*').disabled).toBe(true);
  });
});

describe('Price lists and Sell', () => {
  it('Price lists opens Wholesale from the start, and makes it once', async () => {
    const make = vi.spyOn(shop, 'openWholesaleList');
    open(<PriceLists />, owner, '/staff/retail/price-lists');
    fireEvent.click(await screen.findByRole('button', { name: 'Prices in Wholesale' }));
    await waitFor(() => expect(make).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect((await shop.listPriceLists()).map((l) => l.name)).toEqual(['Wholesale']));
    expect((await shop.listPriceLists()).length).toBe(1);
  });

  it('a wrong price set today is put right today, or ended at once', async () => {
    const l = await shop.openWholesaleList();
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 44_000, min_qty: '0' });
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 4_400, min_qty: '0' });
    expect(await listed(bulb.id ?? '')).toEqual([['Wholesale', [[bulb.unit, 4_400]]]]);
    open(<PriceLists />, owner, '/staff/retail/price-lists');
    fireEvent.click(await screen.findByRole('button', { name: 'Prices in Wholesale' }));
    fireEvent.click(await screen.findByRole('button', { name: /^End the price of/ }));
    // Issue #1624: what follows is said first.
    expect((await screen.findByTestId('after-ending')).textContent).toBe('From today it sells at its retail price.');
    fireEvent.click(screen.getByRole('button', { name: 'End price' }));
    await waitFor(async () => expect(await listed(bulb.id ?? '')).toEqual([['Wholesale', []]]));
    fireEvent.click(screen.getByLabelText('Show ended prices'));
    expect((await screen.findAllByText('Changed by its first day'))).toHaveLength(2);
  });

  it('Sell shows no choice until a list has a price that counts today', async () => {
    const l = await shop.openWholesaleList();
    const choice = <PriceListChoice value={undefined} onChange={() => undefined} customer={undefined} answer={undefined} />;
    open(choice);
    await settle();
    await settle();
    expect(screen.queryByText('Prices for this sale')).toBeNull();
    cleanup();
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 4_400, min_qty: '0', valid_from: '2099-01-01' });
    open(choice);
    await settle();
    await settle();
    expect(screen.queryByText('Prices for this sale')).toBeNull();
    cleanup();
    await shop.addPriceListItem(l.id ?? '', { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: 4_400, min_qty: '5' });
    open(choice);
    expect(await screen.findByRole('radio', { name: 'Wholesale' })).toBeTruthy();
  });
});
