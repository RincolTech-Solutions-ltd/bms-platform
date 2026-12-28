// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, type PriceListItem, type Product, type RetailApi } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { afterEnding } from './price-list-state';

// Issue #1624 (ADR-243 decision 13): End on Price lists asks once and says what the item sells at afterwards, against the mock that follows
// the server's rules. Invented names and figures.

vi.setConfig({ testTimeout: 30000 });

let shop: RetailApi;
let online = true;
vi.mock('../../../offline/offline-context', async (original) => ({ ...(await original<typeof import('../../../offline/offline-context')>()), useOnline: () => online }));
vi.mock('../../../api/retail', async (original) => ({
  ...(await original<typeof import('../../../api/retail')>()),
  retail: new Proxy({}, { get: (_, name: keyof RetailApi) => (...a: never[]) => (shop[name] as (...x: never[]) => unknown)(...a) }),
}));

const { PriceLists } = await import('./price-lists');

const today = businessToday();
const day = (n: number) => daysBefore(today, -n);
const said = (d: string | undefined) => `<${d}>`;

describe('what is said before a price is ended', () => {
  const row = (id: string, minor: number, over: Partial<PriceListItem> = {}): PriceListItem => ({ id, unit_id: 'u', min_qty: '0.000', price_minor: minor, valid_from: day(-30), ...over });
  const later = row('b', 800, { valid_from: day(10) });
  const after = (item: PriceListItem, rows: PriceListItem[], strict = false) => afterEnding(item, [...rows, item], strict, today, said);

  it('the price before it goes on, when it ended only because of this one', () => {
    expect(after(later, [row('a', 900, { valid_to: day(9), ended_by_item_id: 'b' })])).toBe('The price of UGX 900 goes on, with no last day.');
  });

  it('from which day it sells at retail, when the last day was chosen or is from before', () => {
    expect(after(later, [row('a', 900, { valid_to: day(9) })])).toBe(`From <${day(10)}> it sells at its retail price.`);
    // A gap before the later price: retail from the day after the last day, not from the later price's first.
    expect(after(later, [row('a', 900, { valid_to: day(4) })])).toBe(`From <${day(5)}> it sells at its retail price.`);
    expect(after(later, [row('a', 900, { valid_to: day(4) }), row('x', 850, { valid_from: day(5), valid_to: day(9) })])).toBe(`From <${day(10)}> it sells at its retail price.`);
    expect(after(later, [])).toBe('From today it sells at its retail price.');
    // Another package of the item is another price.
    expect(after(later, [row('a', 900, { unit_id: 'roll', valid_to: day(9), ended_by_item_id: 'b' })])).toBe('From today it sells at its retail price.');
  });

  it('a price in force ends today, and one that started today stops now', () => {
    expect(after(row('a', 900), [])).toBe(`From <${day(1)}> it sells at its retail price.`);
    expect(after(row('a', 900, { valid_from: today }), [row('z', 950, { valid_to: day(-1), ended_by_item_id: 'a' })])).toBe('From today it sells at its retail price.');
  });

  it('a strict list and the prices from a larger or a smaller quantity have their own words', () => {
    const ten = row('t', 700, { min_qty: '10.000' });
    expect(after(row('a', 900), [], true)).toBe(`From <${day(1)}> it cannot be sold to customers of this list.`);
    expect(after(row('a', 900), [ten])).toBe(`From <${day(1)}> fewer than 10 sell at the retail price.`);
    expect(after(ten, [row('a', 900)])).toBe(`From <${day(1)}> the price for a smaller quantity counts: UGX 900.`);
  });

  it('a package goes by the single unit afterwards, and never above its own retail price (issue #1621)', () => {
    const pack = { unit_id: 'roll', unit: 'roll', factor: '100.000', active: true, purpose: 'both' } as NonNullable<Product['packs']>[number];
    const cable: Product = { id: 'p', unit_id: 'u', unit: 'metre', sell_minor: 6_000, packs: [pack] };
    const roll = row('r', 430_000, { unit_id: 'roll' });
    const of = (item: PriceListItem, rows: PriceListItem[], strict = false, product = cable) => afterEnding(item, [...rows, item], strict, today, said, product);
    const metre = row('m', 4_400);
    for (const strict of [false, true]) {
      expect(of(roll, [metre], strict)).toBe(`From <${day(1)}> it sells at UGX 440,000 (100 x UGX 4,400).`);
      expect(of(roll, [metre], strict, { ...cable, packs: [{ ...pack, sell_minor: 400_000 }] })).toBe(`From <${day(1)}> it sells at its retail price.`);
    }
    expect(of(roll, [metre, row('h', 4_000, { min_qty: '100.000' })])).toBe(`From <${day(1)}> it sells at UGX 400,000 (100 x UGX 4,000).`);
    expect(of(roll, [metre, row('t', 400_000, { unit_id: 'roll', min_qty: '10.000' })])).toBe(`From <${day(1)}> fewer than 10 sell at UGX 440,000 each (100 x UGX 4,400).`);
    expect(of(roll, [], true)).toBe(`From <${day(1)}> it cannot be sold to customers of this list.`);
    // Ending the single unit's price takes the package's with it, unless that has one of its own.
    expect(of(metre, [])).toBe(`From <${day(1)}> it sells at its retail price. A package with no price of its own follows it.`);
    expect(of(metre, [roll])).toBe(`From <${day(1)}> it sells at its retail price.`);
    // Nobody has set a selling price yet (0): the roll is not held at 0.
    for (const strict of [false, true]) expect(of(roll, [metre], strict, { ...cable, sell_minor: 0 })).toBe(`From <${day(1)}> it sells at UGX 440,000 (100 x UGX 4,400).`);
  });

  it('speaks of a package only when the end changes what that package sells at (issue #1621)', () => {
    const pack = (unit: string, factor: string, over = {}) => ({ unit_id: unit, unit, factor, active: true, purpose: 'both', ...over }) as NonNullable<Product['packs']>[number];
    const cable = (...packs: NonNullable<Product['packs']>): Product => ({ id: 'p', unit_id: 'u', unit: 'metre', sell_minor: 6_000, packs });
    const metre = row('m', 4_400);
    const hundred = row('h', 4_000, { min_qty: '100.000' });
    const of = (item: PriceListItem, rows: PriceListItem[], product: Product) => afterEnding(item, [...rows, item], false, today, said, product);
    const follows = ' A package with no price of its own follows it.';
    // The roll goes by the price from 100 before and after; the box goes by the one ended.
    expect(of(metre, [hundred], cable(pack('roll', '100.000')))).toBe(`From <${day(1)}> fewer than 100 sell at the retail price.`);
    expect(of(metre, [hundred], cable(pack('box', '12.000')))).toBe(`From <${day(1)}> fewer than 100 sell at the retail price.${follows}`);
    expect(of(metre, [hundred], cable(pack('roll', '100.000'), pack('box', '12.000')))).toBe(`From <${day(1)}> fewer than 100 sell at the retail price. The box with no price of its own follows it.`);
    expect(of(hundred, [metre], cable(pack('roll', '100.000')))).toBe(`From <${day(1)}> the price for a smaller quantity counts: UGX 4,400.${follows}`);
    expect(of(hundred, [metre], cable(pack('box', '12.000')))).toBe(`From <${day(1)}> the price for a smaller quantity counts: UGX 4,400.`);
    // Held at its own lower retail price before and after.
    expect(of(metre, [], cable(pack('roll', '100.000', { sell_minor: 300_000 })))).toBe(`From <${day(1)}> it sells at its retail price.`);
  });
});

describe('End on Price lists', () => {
  const base = mockMe('admin');
  const owner: Me = { ...base, branches: [base.branches![0]!], module_capabilities: { retail: ['price_lists'] } };
  let list = '';
  let add: (minor: number, from: number, to?: number) => Promise<PriceListItem>;

  beforeEach(async () => {
    online = true;
    shop = createMockRetail();
    await shop.changeCapabilities({ price_lists: true }, (await shop.capabilities()).version);
    const [bulb] = await shop.listProducts({ query: 'P003' });
    const unitId = (await shop.getProduct(bulb?.id ?? '')).unit_id ?? '';
    list = (await shop.openWholesaleList()).id ?? '';
    add = (minor, from, to) => shop.addPriceListItem(list, { product_id: bulb?.id ?? '', unit_id: unitId, price_minor: minor, valid_from: day(from), ...(to === undefined ? {} : { valid_to: day(to) }) });
  });
  afterEach(async () => {
    // A sheet that closed takes its history step back a moment later; it must not land in the next test.
    await new Promise((done) => setTimeout(done, 50));
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
  });

  const open = async () => {
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/price-lists'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <StaffContext.Provider value={{ me: owner, branch: '', chooseBranch: () => undefined }}><PriceLists /></StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Prices in Wholesale' }));
    fireEvent.click(await screen.findByRole('button', { name: /^End the price of/ }));
    return within(await screen.findByRole('dialog'));
  };
  const prices = async () => ((await shop.listPriceListItems(list, {})).items ?? []).map((i) => [i.price_minor, i.valid_to]);

  it('says that the price before goes on, and ends nothing until the person confirms', async () => {
    await add(900, 0);
    await add(800, 10);
    const sheet = await open();
    expect((await sheet.findByTestId('after-ending')).textContent).toBe('The price of UGX 900 goes on, with no last day.');
    fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await prices()).toEqual([[900, day(9)], [800, undefined]]);
    fireEvent.click(screen.getByRole('button', { name: /^End the price of/ }));
    const again = within(await screen.findByRole('dialog'));
    await again.findByTestId('after-ending');
    fireEvent.click(again.getByRole('button', { name: 'End price' }));
    await waitFor(async () => expect(await prices()).toEqual([[900, undefined]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says from which day it sells at retail when the owner chose the last day', async () => {
    await add(900, 0, 9);
    await add(800, 10);
    const sheet = await open();
    expect((await sheet.findByTestId('after-ending')).textContent).toMatch(/^From \d+ \w+ \d{4} it sells at its retail price\.$/);
    fireEvent.click(sheet.getByRole('button', { name: 'End price' }));
    await waitFor(async () => expect(await prices()).toEqual([[900, day(9)]]));
  });

  it('says so when someone else ended it first', async () => {
    const price = await add(900, 0);
    const sheet = await open();
    await sheet.findByTestId('after-ending');
    await shop.endPriceListItem(list, price.id ?? '', today);
    fireEvent.click(sheet.getByRole('button', { name: 'End price' }));
    expect(await sheet.findByText('This price already has an end date.')).toBeTruthy();
    // Read again by then, the sheet has nothing left to end.
    await waitFor(() => expect(sheet.queryByRole('button', { name: 'End price' })).toBeNull());
  });

  // Issue #1646: the page still shows the price that someone else ended or replaced meanwhile.
  it.each([
    ['ended it', async (id: string) => { await shop.endPriceListItem(list, id, today); }],
    ['stopped it on its first day', async (id: string) => { await shop.endPriceListItem(list, id, day(-1)); }],
    ['replaced it the same day', async () => { await add(850, 0); }],
    ['planned another after it', async () => { await add(850, 5); }],
  ])('says that the price was changed already when someone else %s, and offers no End', async (_, meanwhile) => {
    const price = await add(900, 0);
    const read = shop.listPriceListItems.bind(shop);
    vi.spyOn(shop, 'listPriceListItems').mockImplementation(async (id, params) => {
      // Between the list on the page and the sheet's own reading.
      if (params?.productId) {
        vi.mocked(shop.listPriceListItems).mockImplementation(read);
        await meanwhile(price.id ?? '');
      }
      return read(id, params);
    });
    const sheet = await open();
    expect((await sheet.findByTestId('changed-already')).textContent).toBe('This price was changed already, so there is nothing to end.');
    expect(sheet.queryByTestId('after-ending')).toBeNull();
    expect(sheet.queryByRole('button', { name: 'End price' })).toBeNull();
    // The list on the page is read again on the way out.
    vi.mocked(shop.listPriceListItems).mockClear();
    fireEvent.click(sheet.getByText('Close'));
    await waitFor(() => expect(shop.listPriceListItems).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says with no internet that ending a price needs it, and ends nothing', async () => {
    await add(900, 0);
    online = false;
    const sheet = await open();
    expect(await sheet.findByText('You are offline. Ending a price needs the internet.')).toBeTruthy();
    expect(sheet.queryByText('Loading')).toBeNull();
    expect((sheet.getByRole('button', { name: 'End price' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
