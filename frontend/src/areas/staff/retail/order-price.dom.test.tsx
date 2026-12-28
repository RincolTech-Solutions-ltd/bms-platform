// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, type Customer, type Product, type ResolveRequest, type ResolvedLine } from '../../../api/retail';
import type { CustomerLookup, ItemsRequest, Order, OrderRequest } from '../../../api/retail-orders';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1654: a customer order for somebody with a price list shows, while it is typed or changed, the prices it is saved at, for single units
// and for packages. The fake server prices a saved line as it answers the price check, as the real one does. Every name and amount is invented.

const CABLE: Product = {
  id: 'p-cable', code: 'T-CABLE', description: 'Test cable', unit: 'metre', unit_id: 'u-metre', sell_minor: 6_000, cost_minor: 1_000, active: true,
  packs: [{ unit_id: 'u-roll', unit: 'roll', factor: '100', active: true, purpose: 'both' }],
} as Product;
const SHIRT: Product = { id: 'p-shirt', code: 'T-SHIRT', description: 'Test shirt', unit: 'piece', unit_id: 'u-piece', sell_minor: 9_000, active: true };
const BUYER = { id: 'c-1', name: 'Test Buyer 01', version: 1 } as Customer;
const OTHER = { id: 'c-2', name: 'Test Buyer 02', version: 1 } as Customer;
const BRANCH = mockMe('admin').branches?.[0]?.id ?? '';

let looked: CustomerLookup = { found: false, orders: 0 };
let strictEmpty = false;
let listPrice = 4_400;
const priceOf = (customerId: string | undefined, unitId: string | undefined): number => (customerId ? listPrice : 6_000) * (unitId ? 100 : 1);
/** What the shop sells now, so a test can switch something off after the order was taken. */
let found: Product[] = [];
let now: Record<string, Product> = {};
const PLAIN = { 'p-cable': CABLE, 'p-shirt': SHIRT };
const unsold = (b: ResolveRequest) => b.lines.some((l) => now[l.product_id]?.active === false || (l.unit_id && !now[l.product_id]?.packs?.some((k) => k.unit_id === l.unit_id && k.active && k.purpose !== 'buy')));
// As the real one, one line that cannot be sold refuses the whole question.
const resolvePrices = vi.fn((b: ResolveRequest) => (unsold(b) ? Promise.reject(new RetailError('Refused.', 422, 'validation_failed', {})) : Promise.resolve({
  price_list_id: 'l1', price_list: 'Wholesale', origin: 'customer',
  lines: b.lines.map((l): ResolvedLine => ({
    product_id: l.product_id, ...(l.unit_id ? { unit_id: l.unit_id, piece_price_minor: listPrice, pieces: '100.000' } : {}), qty: l.qty, unit_price_minor: priceOf(b.customer_id, l.unit_id),
    line_total_minor: priceOf(b.customer_id, l.unit_id) * Number(l.qty), price_source: 'list', break_min_qty: '0.000', ...(strictEmpty ? { problem: 'no_price_in_list' } : {}),
  })),
})));
const create = vi.fn((_: OrderRequest) => Promise.resolve({ id: 'o1', order_no: 'OR000001' }));
const changeItems = vi.fn((..._: [string, number, ItemsRequest, string]) => Promise.resolve({ id: 'o1', version: 2 }));

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()), Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>,
}));
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail, listCustomers: () => Promise.resolve([BUYER, OTHER]), listProducts: () => Promise.resolve(found), getProduct: (id: string) => Promise.resolve(now[id]),
      resolvePrices: (b: ResolveRequest) => resolvePrices(b),
    },
  };
});
vi.mock('../../../api/retail-orders', async (original) => {
  const real = await original<typeof import('../../../api/retail-orders')>();
  return {
    ...real,
    retailOrders: { ...real.retailOrders, lookup: () => Promise.resolve(looked), create: (b: OrderRequest) => create(b), changeItems: (...a: [string, number, ItemsRequest, string]) => changeItems(...a) },
  };
});

const { RetailError } = await import('../../../api/retail');
const { OrderForm } = await import('./orders');
const { OrderPage } = await import('./order');
const { blankOrder } = await import('./orders-state');
const { newLine, withUnit } = await import('./sale-state');

beforeEach(() => { now = { ...PLAIN }; });
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  strictEmpty = false;
  listPrice = 4_400;
  found = [];
  onlineManager.setOnline(true);
  for (const f of [resolvePrices, create, changeItems]) f.mockClear();
});

function seller(drop: string[] = []): Me {
  const me = mockMe('admin');
  return {
    ...me, permissions: (me.permissions ?? []).filter((p) => !drop.includes(p)),
    module_capabilities: { ...me.module_capabilities, retail: [...(me.module_capabilities?.retail ?? []), 'price_lists', 'units'] },
  };
}

function draw(me: Me, node: ReactElement, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: BRANCH }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** A draft kept in this tab: two rolls and three metres. */
function form(me: Me, customerId: string) {
  const lines = [{ ...withUnit(newLine(CABLE), 'u-roll'), qty: '2' }, { ...newLine(CABLE), qty: '3' }];
  sessionStorage.setItem(`retail-draft:order:${me.user_id ?? ''}:${BRANCH}`, JSON.stringify({ key: 'k-1', draft: { ...blankOrder(BRANCH, businessToday()), name: 'Test Buyer 01', customerId, lines } }));
  draw(me, <OrderForm branchId={BRANCH} onSaved={() => undefined} />);
}
const lineTotal = (i: number) => screen.getByTestId(`line-total-${i}`).textContent;
const sent = () => (create.mock.calls[0]?.[0]?.lines ?? []) as Record<string, unknown>[];

describe('a new order', () => {
  it("shows the prices of the customer's list, says how the roll is made, and sends no price", async () => {
    form(seller(), 'c-1');
    expect(lineTotal(0)).toBe('...');
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 880,000'));
    expect(lineTotal(1)).toContain('UGX 13,200');
    expect(screen.getByTestId('price-from-0').textContent).toBe('Wholesale: 100 x UGX 4,400');
    fireEvent.click(screen.getByRole('button', { name: 'Save the order UGX 893,200' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    for (const l of sent()) expect(l).not.toHaveProperty('unit_price_minor');
  });

  it('sends a price that was typed, with its reason', async () => {
    form(seller(), 'c-1');
    await waitFor(() => expect(lineTotal(1)).toContain('UGX 13,200'));
    fireEvent.change(document.getElementById('price-1') as HTMLInputElement, { target: { value: '4000' } });
    const why = document.getElementById('reason-1') as HTMLInputElement | null;
    if (why) fireEvent.change(why, { target: { value: 'Test regular buyer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the order UGX 892,000' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(sent()[0]).not.toHaveProperty('unit_price_minor');
    expect(sent()[1]).toMatchObject({ unit_price_minor: 4_000 });
  });

  const choose = async (name: string) => {
    const option = await screen.findByRole('option', { name: new RegExp(name) });
    fireEvent.change(document.getElementById('order-buyer') as HTMLSelectElement, { target: { value: (option as HTMLOptionElement).value } });
  };
  const type = (i: number, value: string) => {
    fireEvent.click(screen.getAllByRole('button', { name: /edit price/ })[i] as HTMLElement);
    fireEvent.change(document.getElementById(`price-${i}`) as HTMLInputElement, { target: { value } });
  };

  it('keeps a typed price when the customer is chosen, with price lists off', async () => {
    const me = seller();
    form({ ...me, module_capabilities: { ...me.module_capabilities, retail: ['units'] } }, '');
    type(1, '5000');
    await choose('Test Buyer 01');
    expect(lineTotal(0)).toContain('UGX 1,200,000');
    expect(lineTotal(1)).toContain('UGX 15,000');
    expect(resolvePrices).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save the order UGX 1,215,000' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ customer_id: 'c-1' });
    expect(sent()[0]).not.toHaveProperty('unit_price_minor');
    expect(sent()[1]).toMatchObject({ unit_price_minor: 5_000 });
  });

  it('keeps a typed price and asks the others again when the customer is chosen and changed, with price lists on', async () => {
    form(seller(), '');
    type(1, '5000');
    await choose('Test Buyer 01');
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 880,000'));
    expect(lineTotal(1)).toContain('UGX 15,000');
    listPrice = 4_000;
    await choose('Test Buyer 02');
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 800,000'));
    expect(lineTotal(1)).toContain('UGX 15,000');
    expect(resolvePrices.mock.calls.at(-1)?.[0].customer_id).toBe('c-2');
    // It is not silent either: the line says what the list has, and the way back to it.
    expect(document.body.textContent).toContain('Changed from UGX 4,000.');
    fireEvent.click(screen.getByRole('button', { name: 'Use the list price' }));
    expect(lineTotal(1)).toContain('UGX 12,000');
  });

  it('says so when a price was typed that this person may not change, and goes on with the list price', async () => {
    form(seller(['retail.price.override']), '');
    type(1, '5000');
    await choose('Test Buyer 01');
    const why = 'Tap Use the list price on the items marked above: you may not change these prices.';
    expect(await screen.findByText(why)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use the list price' }));
    expect(screen.queryByText(why)).toBeNull();
    expect(lineTotal(1)).toContain('UGX 13,200');
  });

  it('shows and sends a typed price to someone who may not ask for the prices of the list', async () => {
    form(seller(['retail.sale.create', 'retail.document.issue']), '');
    type(1, '5000');
    await choose('Test Buyer 01');
    expect(lineTotal(0)).toBe("Priced from the customer's list when saved");
    expect(lineTotal(1)).toContain('UGX 15,000');
    const why = document.getElementById('reason-1') as HTMLInputElement | null;
    if (why) fireEvent.change(why, { target: { value: 'Test regular buyer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the order' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(sent()[0]).not.toHaveProperty('unit_price_minor');
    expect(sent()[1]).toMatchObject({ unit_price_minor: 5_000 });
  });

  it('says that the prices could not be read with no network, and asks again on a tap', async () => {
    onlineManager.setOnline(false);
    resolvePrices.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    form(seller(), 'c-1');
    expect(await screen.findByText('The prices could not be read. Check the connection.')).toBeTruthy();
    expect(lineTotal(0)).toBe('Price not known');
    onlineManager.setOnline(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check the prices again' }));
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 880,000'));
  });

  // Issue #1658: a customer of the list who never ordered is not one who "ordered before (0 orders)".
  it.each([
    [{ orders: 0 }, 'Test Buyer 01 is on your list.'],
    [{ orders: 1 }, 'Test Buyer 01 ordered before (1 order).'],
    [{ orders: 2, delivery_place: 'Test Place' }, 'Test Buyer 01 ordered before (2 orders), delivered to Test Place.'],
  ])('says who the phone number belongs to, with %o, and fills in the details', async (known, words) => {
    looked = { found: true, customer_id: 'c-1', customer_name: 'Test Buyer 01', ...known };
    form(seller(), '');
    fireEvent.change(document.getElementById('order-phone') as HTMLInputElement, { target: { value: '0700000001' } });
    expect((await screen.findByTestId('order-found')).querySelector('p')?.textContent).toBe(words);
    fireEvent.click(screen.getByRole('button', { name: 'Use these details' }));
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 880,000'));
  });

  it('asks nothing and shows the retail prices without a customer from the list', () => {
    form(seller(), '');
    expect(lineTotal(0)).toContain('UGX 1,200,000');
    expect(screen.getByRole('button', { name: 'Save the order UGX 1,218,000' })).toBeTruthy();
    expect(resolvePrices).not.toHaveBeenCalled();
  });

  it('does not save what a strict list has no price for, and shows no figure to someone who may not ask', async () => {
    strictEmpty = true;
    form(seller(), 'c-1');
    expect(await screen.findByText('A price list has no price for an item marked above.')).toBeTruthy();
    expect(lineTotal(0)).toBe('No price in the list');
    cleanup();
    sessionStorage.clear();
    form(seller(['retail.sale.create', 'retail.document.issue']), 'c-1');
    expect(lineTotal(0)).toBe("Priced from the customer's list when saved");
    expect(screen.queryByText(/UGX 1,2/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save the order' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    for (const l of sent()) expect(l).not.toHaveProperty('unit_price_minor');
  });
});

describe('changing the items of an order', () => {
  const order = {
    id: 'o1', order_no: 'OR000002', branch_id: BRANCH, customer_id: 'c-1', ordered_on: '2026-10-21', source: 'whatsapp', customer_name: 'Test Buyer 01', delivery_fee_minor: 0,
    currency: 'UGX', items_total_minor: 1_000_000, total_minor: 1_000_000, status: 'ordered', created_at: '2026-10-21T08:00:00Z', created_by: 'x', version: 1, history: [],
    lines: [{ line_no: 1, product_id: 'p-cable', description: 'Test cable', qty: '2', unit: 'roll', unit_id: 'u-roll', unit_price_minor: 500_000, line_total_minor: 1_000_000, base_qty: '200' }],
  } as unknown as Order;

  const shirts = { line_no: 2, product_id: 'p-shirt', description: 'Test shirt', qty: '1', unit: 'piece', unit_price_minor: 8_000, line_total_minor: 8_000, base_qty: '1' };
  const open = async (o: Order, drop: string[] = []) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['retail', 'order', 'o1'], o);
    draw(seller(drop), <OrderPage orderId="o1" />, client);
    fireEvent.click(screen.getByRole('button', { name: 'Change the items' }));
    await screen.findByTestId('line-total-0');
  };
  const both = { ...order, lines: [...(order.lines ?? []), shirts] } as unknown as Order;
  const quantity = (i: number, value: string) => fireEvent.change(document.getElementById(`qty-${i}`) as HTMLInputElement, { target: { value } });
  const savedLines = async () => {
    fireEvent.click(screen.getByRole('button', { name: /Save the new items/ }));
    await waitFor(() => expect(changeItems).toHaveBeenCalledTimes(1));
    return changeItems.mock.calls[0]?.[2].lines;
  };
  const roll = CABLE.packs?.[0];
  const AGREED_ROLLS = { line_no: 1, product_id: 'p-cable', unit_id: 'u-roll', qty: '2.000', unit_price_minor: 500_000 };

  it.each([
    ['switched off since', [{ ...roll, active: false }]],
    ['for buying only since', [{ ...roll, purpose: 'buy' }]],
    ['gone because pack sizes were turned off', []],
  ])('keeps an agreed roll as rolls when the roll is %s, and another item still changes', async (_, packs) => {
    now = { ...PLAIN, 'p-cable': { ...CABLE, packs } as Product };
    await open(both);
    expect(lineTotal(0)).toContain('UGX 1,000,000');
    expect(screen.getAllByLabelText(/Quantity \(rolls\)/)).toHaveLength(1);
    quantity(1, '2');
    await waitFor(() => expect(lineTotal(1)).toContain('UGX 8,800'));
    expect(await savedLines()).toEqual([AGREED_ROLLS, { line_no: 2, product_id: 'p-shirt', qty: '2.000' }]);
  });

  it('says why a roll not sold any more cannot change, and is free again once it is put back', async () => {
    now = { ...PLAIN, 'p-cable': { ...CABLE, packs: [{ ...roll, active: false }] } as Product };
    await open(order);
    quantity(0, '3');
    const why = 'Test cable is not sold by the roll any more: put it back or take it off.';
    expect(await screen.findByText(why)).toBeTruthy();
    expect(lineTotal(0)).toBe('Not sold like this');
    quantity(0, '2');
    expect(screen.queryByText(why)).toBeNull();
    expect(await savedLines()).toEqual([AGREED_ROLLS]);
  });

  it('changes another item when one on the order was switched off, and asks nothing for that one', async () => {
    now = { ...PLAIN, 'p-shirt': { ...SHIRT, active: false } };
    await open(both);
    quantity(0, '3');
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 1,320,000'));
    expect(lineTotal(1)).toContain('UGX 8,000');
    expect(screen.queryByText('The prices could not be checked. Try again.')).toBeNull();
    for (const [b] of resolvePrices.mock.calls) expect(b.lines.map((l) => l.product_id)).not.toContain('p-shirt');
    expect(await savedLines()).toEqual([{ line_no: 1, product_id: 'p-cable', unit_id: 'u-roll', qty: '3.000' }, { line_no: 2, product_id: 'p-shirt', qty: '1.000', unit_price_minor: 8_000 }]);
  });

  it('puts each answer at its own line when a kept line stands before it', async () => {
    await open(both);
    quantity(1, '2');
    await waitFor(() => expect(lineTotal(1)).toContain('UGX 8,800'));
    expect(lineTotal(0)).toContain('UGX 1,000,000');
  });

  it('puts a roll not sold any more back as it was ordered, also after it was changed to metres', async () => {
    now = { ...PLAIN, 'p-cable': { ...CABLE, packs: [{ ...roll, active: false }, { unit_id: 'u-box', unit: 'box', factor: '10', active: true, purpose: 'both' }] } as Product };
    await open(order);
    expect(screen.queryByRole('button', { name: 'Put it back as it was ordered' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /By the metre/ }));
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 8,800'));
    fireEvent.click(screen.getByRole('button', { name: 'Put it back as it was ordered' }));
    expect(lineTotal(0)).toContain('UGX 1,000,000');
    expect(await savedLines()).toEqual([AGREED_ROLLS]);
  });

  it('gives a new roll the price of the list beside one roll at the price agreed', async () => {
    const one = { ...order, lines: [{ ...order.lines?.[0], qty: '1', line_total_minor: 500_000, base_qty: '100' }] } as unknown as Order;
    found = [CABLE];
    await open(one);
    const box = document.getElementById('order-items-search') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'cable' } });
    fireEvent.click(await screen.findByRole('option', { name: /Test cable/ }));
    fireEvent.click(await waitFor(() => screen.getAllByRole('radio', { name: /By the roll/ })[1] as HTMLElement));
    await waitFor(() => expect(lineTotal(1)).toContain('UGX 440,000'));
    expect(lineTotal(0)).toContain('UGX 500,000');
    expect(await savedLines()).toEqual([{ ...AGREED_ROLLS, qty: '1.000' }, { line_no: 0, product_id: 'p-cable', unit_id: 'u-roll', qty: '1.000' }]);
  });

  // Issue #1657: 1 at 9,000 and 2 at 8,500 of one item; the first is made 2, and the server must not take it for the second.
  it.each([
    ['who sees the prices of the list', [], 'UGX 8,800'],
    ['who may not ask for them', ['retail.sale.create', 'retail.document.issue'], "Priced from the customer's list when saved"],
  ])('keeps two lines of one item at their own agreed prices, for somebody %s', async (_, drop, first) => {
    const two = { ...order, lines: [
      { ...shirts, line_no: 1, unit_price_minor: 9_000, line_total_minor: 9_000 },
      { ...shirts, qty: '2', unit_price_minor: 8_500, line_total_minor: 17_000, base_qty: '2' },
    ] } as unknown as Order;
    await open(two, drop);
    expect(lineTotal(0)).toContain('UGX 9,000');
    expect(lineTotal(1)).toContain('UGX 17,000');
    quantity(0, '2');
    await waitFor(() => expect(lineTotal(0)).toContain(first));
    expect(lineTotal(1)).toContain('UGX 17,000');
    expect(await savedLines()).toEqual([{ line_no: 1, product_id: 'p-shirt', qty: '2.000' }, { line_no: 2, product_id: 'p-shirt', qty: '2.000', unit_price_minor: 8_500 }]);
  });

  it('says of a line at the price agreed that it is that price, to someone who may not change it', async () => {
    await open(order, ['retail.price.override']);
    fireEvent.click(screen.getByRole('button', { name: /see price/ }));
    expect(document.body.textContent).toContain('This is the price agreed on the order, and you may not change it.');
    expect(document.body.textContent).not.toContain('The price comes from the price list.');
  });

  it('shows no price of another unit to someone who may not ask, and keeps the agreed one in sight', async () => {
    await open(order, ['retail.sale.create', 'retail.document.issue']);
    expect(lineTotal(0)).toContain('UGX 1,000,000');
    expect(document.body.textContent).not.toContain('UGX 6,000');
    quantity(0, '3');
    expect(lineTotal(0)).toBe("Priced from the customer's list when saved");
    expect(await savedLines()).toEqual([{ line_no: 1, product_id: 'p-cable', unit_id: 'u-roll', qty: '3.000' }]);
  });

  it('names the price a typed one goes back to: the agreed one at the quantity ordered, else the one of the list', async () => {
    await open(order);
    fireEvent.click(screen.getByRole('button', { name: /edit price/ }));
    fireEvent.change(document.getElementById('price-0') as HTMLInputElement, { target: { value: '490000' } });
    expect(screen.queryByRole('button', { name: 'Use the list price' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Use the price agreed' }));
    expect(lineTotal(0)).toContain('UGX 1,000,000');
    quantity(0, '3');
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 1,320,000'));
    fireEvent.change(document.getElementById('price-0') as HTMLInputElement, { target: { value: '430000' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use the list price' }));
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 1,320,000'));
  });

  it("keeps the price agreed on a line left as it is, and shows the list's price once the quantity changes", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['retail', 'order', 'o1'], order);
    draw(seller(), <OrderPage orderId="o1" />, client);
    fireEvent.click(screen.getByRole('button', { name: 'Change the items' }));
    const qty = await screen.findByLabelText(/Quantity/);
    await waitFor(() => expect(resolvePrices).toHaveBeenCalled());
    expect(lineTotal(0)).toContain('UGX 1,000,000');
    fireEvent.change(qty, { target: { value: '3' } });
    expect(lineTotal(0)).toBe('...');
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 1,320,000'));
    fireEvent.change(qty, { target: { value: '2' } });
    expect(lineTotal(0)).toContain('UGX 1,000,000');
    fireEvent.change(qty, { target: { value: '3' } });
    await waitFor(() => expect(lineTotal(0)).toContain('UGX 1,320,000'));
    fireEvent.click(screen.getByRole('button', { name: /Save the new items/ }));
    await waitFor(() => expect(changeItems).toHaveBeenCalledTimes(1));
    expect(changeItems.mock.calls[0]?.[2].lines).toEqual([{ line_no: 1, product_id: 'p-cable', unit_id: 'u-roll', qty: '3.000' }]);
  });
});
