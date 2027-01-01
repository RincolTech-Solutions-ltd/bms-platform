// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Product, RetailApi } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { watchPageWork } from '../../../app/page-work';
import { router as appRouter } from '../../../app/router';
import { OfflineProvider, type Offline } from '../../../offline/offline-context';
import { StaffContext } from '../context';

// The wholesale prices of an item changed on its own page (issue #1628, ADR-243), against the mock that follows the server's rules: the
// same row as Buy stock, one Save, and the selling price and the wholesale prices never touch each other. Invented names and figures.

vi.setConfig({ testTimeout: 30000 });

let shop: RetailApi;
let bulb: Product;
let client: QueryClient;
let router: ReturnType<typeof createRouter>;
vi.mock('../../../api/retail', async (original) => ({
  ...(await original<typeof import('../../../api/retail')>()),
  retail: new Proxy({}, { get: (_, name: keyof RetailApi) => (...a: never[]) => (shop[name] as (...x: never[]) => unknown)(...a) }),
}));
vi.mock('../../../api/item-page', () => ({ itemPageApi: { item: () => Promise.resolve({ product_id: bulb.id, shops: [] }), movements: vi.fn() } }));

const { ChangeItem, mayChange } = await import('./change-item');
const { PriceForm } = await import('./catalogue-products');
const { AddManyForm, WHOLESALE_LATER } = await import('./add-many');
const { RetailError } = await import('../../../api/retail');
const { DoneToast } = await import('./toast');

const base = mockMe('admin');
const owner: Me = { ...base, require_change_reasons: false, branches: [base.branches![0]!], module_capabilities: { retail: ['price_lists', 'units'] } } as Me;
const branch = owner.branches?.[0]?.id ?? '';
const only = (...kept: string[]): Me => ({ ...owner, permissions: (owner.permissions ?? []).filter((p) => kept.includes(p)), permission_scopes: Object.fromEntries(Object.entries(owner.permission_scopes ?? {}).filter(([p]) => kept.includes(p))) });
const without = (gone: string): Me => only(...(owner.permissions ?? []).filter((p) => p !== gone));

function show(node: ReactNode, me: Me = owner, offline: Offline | null = null) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/stock'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}><OfflineProvider value={offline}>{node}<DoneToast /></OfflineProvider></StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
async function open(me: Me = owner, offline: Offline | null = null) {
  show(<ChangeItem productId={bulb.id ?? ''} name="the item" branchId={branch} />, me, offline);
  fireEvent.click(screen.getByRole('button', { name: 'Change: the item' }));
  const sheet = await screen.findByRole('dialog');
  await waitFor(() => expect(sheet.querySelector('form')).not.toBeNull());
  return within(sheet);
}
type Sheet = Awaited<ReturnType<typeof open>>;
const openRow = async (s: Sheet) => {
  await waitFor(() => expect(s.getByRole('button', { name: /^Wholesale prices/ })).toBeTruthy());
  fireEvent.click(s.getByRole('button', { name: /^Wholesale prices/ }));
  await waitFor(() => expect(s.queryByText(/Reading the price lists/)).toBeNull());
};
const box = (s: Sheet, unit = '.*') => s.getByLabelText(new RegExp(`^Wholesale price for one ${unit}`)) as HTMLInputElement;
const sell = (s: Sheet) => s.getByLabelText(/^Selling price/) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const save = (s: Sheet) => fireEvent.click(s.getByRole('button', { name: 'Save' }));
const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const listed = async () => Promise.all((await shop.listPriceLists()).map(async (l) => [l.name, ((await shop.listPriceListItems(l.id ?? '', { productId: bulb.id })).items ?? []).map((i) => i.price_minor)]));
const priced = async (minor: number, list?: string, more: object = {}) => {
  const id = list ?? (await shop.openWholesaleList()).id ?? '';
  await shop.addPriceListItem(id, { product_id: bulb.id ?? '', unit_id: bulb.unit_id ?? '', price_minor: minor, min_qty: '0', ...more });
  return id;
};

beforeEach(async () => {
  shop = createMockRetail();
  await shop.changeCapabilities({ price_lists: true, units: true }, (await shop.capabilities()).version);
  const [found] = await shop.listProducts({ query: 'P003' });
  bulb = await shop.getProduct(found?.id ?? '');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

describe('the wholesale prices on the page of an item', () => {
  it('shows what is set, saves only that, and leaves the selling price alone', async () => {
    const id = await priced(4_400);
    const prices = vi.spyOn(shop, 'editPrices');
    const send = vi.spyOn(shop, 'setWholesalePrices');
    const s = await open();
    await waitFor(() => expect(s.getByRole('button', { name: /^Wholesale prices/ }).textContent).toContain('UGX 4,400 for one'));
    await openRow(s);
    expect(box(s).value).toBe('4,400');
    type(box(s), '4300');
    save(s);
    await gone();
    expect(send).toHaveBeenCalledWith(bulb.id, { wholesale_list_id: id, wholesale_prices: [{ price_minor: 4_300 }] }, expect.any(String));
    expect(prices).not.toHaveBeenCalled();
    expect(await screen.findByText(/^Saved\. Wholesale price, UGX 4,300 for one /)).toBeTruthy();
    expect(await listed()).toEqual([['Wholesale', [4_300]]]);
    expect((await shop.getProduct(bulb.id ?? '')).sell_minor).toBe(bulb.sell_minor);
  });

  it('says who can use the list, with no switch, and the way to Price lists asks before it drops what was typed (issue #1808)', async () => {
    const id = await priced(4_400);
    const stop = watchPageWork();
    const at = () => router.history.location.pathname;
    const s = await open();
    await openRow(s);
    expect((await s.findByTestId(/-wholesale-staff$/)).textContent).toContain('Everyone who sells can use Wholesale prices.');
    expect(s.queryByRole('switch')).toBeNull();
    type(box(s), '4300');
    fireEvent.click(s.getByRole('link', { name: 'Change in Price lists' }));
    expect(s.getByText('What you typed here is not saved yet. If you leave, it is lost.')).toBeTruthy();
    expect(at()).toBe('/staff/retail/stock');
    fireEvent.click(s.getByRole('button', { name: 'Stay here' }));
    expect(s.queryByText(/^What you typed here/)).toBeNull();
    expect(box(s).value).toBe('4,300');
    fireEvent.click(s.getByRole('link', { name: 'Change in Price lists' }));
    fireEvent.click(s.getByRole('link', { name: 'Leave without saving' }));
    await waitFor(() => expect(at()).toBe('/staff/retail/price-lists'));
    stop();
    cleanup();

    await shop.updatePriceList(id, (await shop.listPriceLists())[0]?.version ?? 1, { staff_may_use: false });
    const again = await open();
    await openRow(again);
    expect((await again.findByTestId(/-wholesale-staff$/)).textContent).toContain('Only administrators can use Wholesale prices.');
    // Nothing is typed, so nothing is asked.
    fireEvent.click(again.getByRole('link', { name: 'Change in Price lists' }));
    await waitFor(() => expect(at()).toBe('/staff/retail/price-lists'));
  });

  it('a new selling price sends no wholesale price, and the one there stays', async () => {
    await priced(4_400);
    const send = vi.spyOn(shop, 'setWholesalePrices');
    const s = await open();
    type(sell(s), '7000');
    save(s);
    await gone();
    expect(send).not.toHaveBeenCalled();
    expect((await shop.getProduct(bulb.id ?? '')).sell_minor).toBe(7_000);
    expect(await listed()).toEqual([['Wholesale', [4_400]]]);
  });

  it('makes Wholesale with the first price where the business has no list, beside a new selling price in one Save', async () => {
    const s = await open();
    await openRow(s);
    expect(s.getByRole('button', { name: /^Wholesale prices None/ })).toBeTruthy();
    type(sell(s), '7000');
    type(box(s), '4300');
    save(s);
    await gone();
    expect(await listed()).toEqual([['Wholesale', [4_300]]]);
    expect((await shop.getProduct(bulb.id ?? '')).sell_minor).toBe(7_000);
  });

  it('takes a price off when its box is emptied', async () => {
    await priced(4_400);
    const s = await open();
    await openRow(s);
    await waitFor(() => expect(box(s).value).toBe('4,400'));
    type(box(s), '');
    expect(s.getByText('This price is taken off when you save.')).toBeTruthy();
    save(s);
    await gone();
    expect(await listed()).toEqual([['Wholesale', []]]);
  });

  it('with several lists waits until one is chosen, and saves in that one', async () => {
    await shop.createPriceList({ name: 'Hotels' });
    const schools = await shop.createPriceList({ name: 'Schools' });
    const s = await open();
    await waitFor(() => expect(s.getByRole('button', { name: /^Wholesale prices Choose the list/ })).toBeTruthy());
    await openRow(s);
    expect(s.queryByLabelText(/^Wholesale price for one/)).toBeNull();
    fireEvent.click(s.getByRole('radio', { name: 'Schools' }));
    type(box(s), '4300');
    save(s);
    await gone();
    expect(await listed()).toEqual([['Hotels', []], ['Schools', [4_300]]]);
    expect(schools.name).toBe('Schools');
  });

  it('says what a strict list does with a unit left empty, a package that follows it, and one priced from a larger quantity', async () => {
    const roll = (await shop.createUnit('Test Roll')).id ?? '';
    await shop.addPack(bulb.id ?? '', { unit_id: roll, holds_unit_id: bulb.unit_id, holds_qty: 100, purpose: 'both' });
    bulb = await shop.getProduct(bulb.id ?? '');
    const strict = (await shop.createPriceList({ name: 'Wholesale', strict: true })).id ?? '';
    await priced(4_000, strict, { min_qty: '10' });
    const s = await open();
    await openRow(s);
    expect(s.getByText('Sell takes these prices when Wholesale is chosen. A package left empty follows the price for one ' + `${bulb.unit ?? ''}.`)).toBeTruthy();
    expect(await s.findByText(/^Under 10 .* cannot be sold at Wholesale; from 10 they have a price\.$/)).toBeTruthy();
    expect(s.getByText('Left empty, one Test Roll sells at UGX 400,000 (100 x UGX 4,000).')).toBeTruthy();
  });

  // Issue #1641: "None" on an item that has wholesale prices reads as if they were gone.
  it.each([
    ['the price lists are still being read', 'listPriceLists', () => new Promise<never>(() => undefined)],
    ['the prices of the item are still being read', 'listPriceListItems', () => new Promise<never>(() => undefined)],
    ['the price lists could not be read', 'listPriceLists', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the prices of the item could not be read', 'listPriceListItems', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('says "Not read yet", never "None", while %s', async (_, call, answer) => {
    await priced(4_400);
    vi.spyOn(shop, call).mockImplementation(answer);
    const s = await open();
    await settle();
    expect(s.getByRole('button', { name: /^Wholesale prices Not read yet/ })).toBeTruthy();
    expect(s.queryByRole('button', { name: /^Wholesale prices None/ })).toBeNull();
  });

  it('shows a price typed while the one there now is not read', async () => {
    await priced(4_400);
    vi.spyOn(shop, 'listPriceListItems').mockImplementation(() => new Promise(() => undefined));
    const s = await open();
    await openRow(s);
    type(box(s), '4300');
    const row = s.getByRole('button', { name: /^Wholesale prices/ });
    expect(row.textContent).toContain('UGX 4,300 for one');
    expect(row.textContent).not.toContain('Not read yet');
  });

  it('says "None" for an item that really has none in the list', async () => {
    await shop.openWholesaleList();
    const s = await open();
    expect(await s.findByRole('button', { name: /^Wholesale prices None/ })).toBeTruthy();
  });

  it('leaves a price with dates to Price lists, and says when every list is switched off', async () => {
    const id = await priced(4_400, undefined, { valid_to: '2099-12-31' });
    let s = await open();
    await openRow(s);
    expect(await s.findByText('This price has dates. Change it on Price lists.')).toBeTruthy();
    expect(box(s).disabled).toBe(true);
    cleanup();
    await shop.updatePriceList(id, (await shop.listPriceLists())[0]?.version ?? 1, { active: false });
    s = await open();
    expect(await s.findByRole('button', { name: /^Wholesale prices Switched off/ })).toBeTruthy();
    await openRow(s);
    expect(s.getByText('Your price lists are switched off. Switch one on in Price lists first.')).toBeTruthy();
  });

  it('says a price that is too low while it is typed, with the lowest price only for whoever may see profit', async () => {
    await shop.changeProfitBands((await shop.profitBands()).version ?? 1, { bands: [{ from_cost_minor: 0, min_profit_minor: 500 }] });
    const send = vi.spyOn(shop, 'setWholesalePrices');
    const s = await open();
    await openRow(s);
    // The minimum profit of 500 does not count for a price in a list (issue #1787); the buying price does.
    type(box(s), String((bulb.cost_minor ?? 0) - 100));
    expect(await s.findByText(`Too low to sell at: the lowest price allowed is UGX ${(bulb.cost_minor ?? 0).toLocaleString('en-US')}.`)).toBeTruthy();
    type(box(s), String(bulb.cost_minor ?? 0));
    await waitFor(() => expect(s.queryByText(/^Too low|^This is below/)).toBeNull());
    // Whoever may not see profit is told without the figure.
    vi.spyOn(shop, 'checkWholesalePrices').mockResolvedValue({ prices: [{ ok: false, rule: 'minimum_profit' }] });
    type(box(s), String((bulb.cost_minor ?? 0) + 200));
    expect(await s.findByText('Too low to sell at: it is under the minimum profit.')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it('says that staff cannot sell below these prices, but not of a list with a minimum profit of its own (issue #1787)', async () => {
    const id = await priced(4_400);
    const s = await open();
    await openRow(s);
    expect(await s.findByText('Staff cannot sell below these prices.')).toBeTruthy();
    expect(s.queryByRole('checkbox')).toBeNull();
    cleanup();
    await shop.changeProfitBands((await shop.profitBands()).version ?? 1, { bands: [], sets: [{ name: 'Test set', bands: [{ from_cost_minor: 0, min_profit_minor: 100 }], category_ids: [], price_list_ids: [id] }] });
    const again = await open();
    await openRow(again);
    await waitFor(() => expect(again.queryByText('Staff cannot sell below these prices.')).toBeNull());
    // Such a list is judged by its own amounts, as before.
    type(box(again), String((bulb.cost_minor ?? 0) + 50));
    expect(await again.findByText(`Too low to sell at: the lowest price allowed is UGX ${((bulb.cost_minor ?? 0) + 100).toLocaleString('en-US')}.`)).toBeTruthy();
  });

  it('says it too of a list whose set asks for no profit at all (issue #1789)', async () => {
    const id = await priced(4_400);
    await shop.changeProfitBands((await shop.profitBands()).version ?? 1, { bands: [], sets: [{ name: 'Test set', bands: [{ from_cost_minor: 0, min_profit_minor: 0 }], category_ids: [], price_list_ids: [id] }] });
    const s = await open();
    await openRow(s);
    expect(await s.findByText('Staff cannot sell below these prices.')).toBeTruthy();
  });

  it('speaks of the lowest price of all lists when several are on (issue #1787)', async () => {
    await priced(4_400);
    await shop.createPriceList({ name: 'Hotels' });
    const s = await open();
    await openRow(s);
    expect(await s.findByText('Staff cannot type less than the lowest price your lists have.')).toBeTruthy();
    expect(s.queryByText('Staff cannot sell below these prices.')).toBeNull();
  });

  it('does not say it before it is known whether the list has a minimum profit of its own (issue #1787)', async () => {
    await priced(4_400);
    vi.spyOn(shop, 'profitBands').mockRejectedValue(new Error('no answer'));
    const s = await open();
    await openRow(s);
    await waitFor(() => expect(shop.profitBands).toHaveBeenCalled());
    expect(s.queryByText('Staff cannot sell below these prices.')).toBeNull();
  });

  it('waits when the list a price was typed for is switched off meanwhile, until the person says where it goes', async () => {
    const id = await priced(4_400);
    const send = vi.spyOn(shop, 'setWholesalePrices');
    const s = await open();
    await openRow(s);
    type(box(s), '4300');
    await shop.updatePriceList(id, (await shop.listPriceLists())[0]?.version ?? 1, { active: false });
    const staff = await shop.createPriceList({ name: 'Staff' });
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'price-lists'] }); });
    await settle();
    save(s);
    expect(s.getByTestId(`change-${bulb.id}-wholesale-hold`).textContent).toContain('These prices were typed for Wholesale.');
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(s.getByRole('button', { name: 'Save them in Staff' }));
    await settle();
    save(s);
    await gone();
    expect(send.mock.calls[0]?.[1]).toEqual({ wholesale_list_id: staff.id, wholesale_prices: [{ price_minor: 4_300 }] });
  });

  it('keeps what was typed when it is refused, and sends the very same request again when its answer was lost', async () => {
    const real = shop.setWholesalePrices;
    const send = vi.spyOn(shop, 'setWholesalePrices').mockRejectedValueOnce(new RetailError('Choose a price list that is switched on.', 422, 'validation_failed'));
    const s = await open();
    await openRow(s);
    type(sell(s), '7000');
    type(box(s), '4300');
    save(s);
    const parts = await s.findByTestId('change-parts');
    expect(parts.textContent).toContain('Saved: Selling price, UGX 7,000.');
    expect(parts.textContent).toContain('Wholesale prices: Choose a price list that is switched on.');
    expect(box(s).value).toBe('4,300');
    send.mockReset();
    send.mockImplementationOnce(async (...a) => { await real(...a); throw new TypeError('Failed to fetch'); }).mockImplementation(real);
    await settle();
    save(s);
    await gone();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(await listed()).toEqual([['Wholesale', [4_300]]]);
  });

  it('says the wholesale price is saved when only the selling price is refused, and sends only that one again', async () => {
    const send = vi.spyOn(shop, 'setWholesalePrices');
    const prices = vi.spyOn(shop, 'editPrices').mockRejectedValueOnce(new RetailError('This price needs a reason.', 422, 'validation_failed'));
    const s = await open();
    await openRow(s);
    type(sell(s), '7000');
    type(box(s), '4300');
    save(s);
    const parts = await s.findByTestId('change-parts');
    expect(parts.textContent).toContain('Saved: Wholesale price, UGX 4,300 for one ');
    expect(parts.textContent).toContain('This price needs a reason.');
    expect(sell(s).value).toBe('7,000');
    await settle();
    save(s);
    await gone();
    expect([send.mock.calls.length, prices.mock.calls.length]).toEqual([1, 2]);
    expect(await listed()).toEqual([['Wholesale', [4_300]]]);
    expect((await shop.getProduct(bulb.id ?? '')).sell_minor).toBe(7_000);
  });

  it('is not there for whoever may not change price lists or where the business has none, and alone for whoever may do only that', async () => {
    let s = await open(without('retail.pricelist.manage'));
    await settle();
    expect(s.queryByText('Wholesale prices')).toBeNull();
    cleanup();
    s = await open({ ...owner, module_capabilities: { retail: ['units'] } });
    await settle();
    expect(s.queryByText('Wholesale prices')).toBeNull();
    cleanup();
    const lists = only('retail.pricelist.manage', 'retail.stock.read', 'retail.catalogue.read');
    expect(mayChange(lists, branch)).toBe(true);
    s = await open(lists);
    await openRow(s);
    expect(s.queryByLabelText(/^Selling price/)).toBeNull();
    expect(box(s)).toBeTruthy();
  });

  it('with no internet says that wholesale prices are not kept, and shows no box for them', async () => {
    const snapshot = { items: [], syncing: false, needsSignIn: false };
    const offline = { manager: false, othersWaiting: 0, catalogue: { products: { [branch]: [{ ...bulb, version: 1 }] } }, connectivity: { online: () => false, subscribe: () => () => undefined }, engine: { subscribe: () => () => undefined, snapshot: () => snapshot } } as unknown as Offline;
    const s = await open(owner, offline);
    expect(s.getByTestId('change-offline').textContent).toBe('You are offline. A new selling or buying price is kept on this phone and sent when it is back online. The quantity, the name and wholesale prices need the internet.');
    expect(s.queryByRole('button', { name: /^Wholesale prices/ })).toBeNull();
  });
});

describe('where wholesale prices are not typed', () => {
  it('the list of several items and the price form say where they are, only to whoever may set them', async () => {
    show(<AddManyForm />);
    expect(await screen.findByText(WHOLESALE_LATER)).toBeTruthy();
    cleanup();
    show(<PriceForm product={bulb} onSaved={() => undefined} onCancel={() => undefined} />);
    expect((await screen.findByTestId('price-wholesale')).textContent).toContain('Wholesale prices stay as they are');
    cleanup();
    const seller = without('retail.pricelist.manage');
    show(<AddManyForm />, seller);
    show(<PriceForm product={bulb} onSaved={() => undefined} onCancel={() => undefined} />, seller);
    await settle();
    expect(screen.queryByText(WHOLESALE_LATER)).toBeNull();
    expect(screen.queryByTestId('price-wholesale')).toBeNull();
  });
});
