// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, type Customer, type Product, type ResolveRequest, type ResolvedLine } from '../../../api/retail';
import type { ItemsRequest, Order, OrderRequest } from '../../../api/retail-orders';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1621: a customer order for somebody with a price list shows, while it is typed or changed, the prices it is saved at, for single units
// and for packages. The fake server prices a saved line as it answers the price check, as the real one does. Every name and amount is invented.

const CABLE: Product = {
  id: 'p-cable', code: 'T-CABLE', description: 'Test cable', unit: 'metre', unit_id: 'u-metre', sell_minor: 6_000, cost_minor: 1_000, active: true,
  packs: [{ unit_id: 'u-roll', unit: 'roll', factor: '100', active: true, purpose: 'both' }],
} as Product;
const BUYER = { id: 'c-1', name: 'Test Buyer 01', version: 1 } as Customer;
const BRANCH = mockMe('admin').branches?.[0]?.id ?? '';

let strictEmpty = false;
const priceOf = (customerId: string | undefined, unitId: string | undefined): number => (customerId ? 4_400 : 6_000) * (unitId ? 100 : 1);
const resolvePrices = vi.fn((b: ResolveRequest) => Promise.resolve({
  price_list_id: 'l1', price_list: 'Wholesale', origin: 'customer',
  lines: b.lines.map((l): ResolvedLine => ({
    product_id: l.product_id, ...(l.unit_id ? { unit_id: l.unit_id, piece_price_minor: 4_400, pieces: '100.000' } : {}), qty: l.qty, unit_price_minor: priceOf(b.customer_id, l.unit_id),
    line_total_minor: priceOf(b.customer_id, l.unit_id) * Number(l.qty), price_source: 'list', break_min_qty: '0.000', ...(strictEmpty ? { problem: 'no_price_in_list' } : {}),
  })),
}));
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
      ...real.retail, listCustomers: () => Promise.resolve([BUYER]), listProducts: () => Promise.resolve([]), getProduct: () => Promise.resolve(CABLE),
      resolvePrices: (b: ResolveRequest) => resolvePrices(b),
    },
  };
});
vi.mock('../../../api/retail-orders', async (original) => {
  const real = await original<typeof import('../../../api/retail-orders')>();
  return {
    ...real,
    retailOrders: { ...real.retailOrders, create: (b: OrderRequest) => create(b), changeItems: (...a: [string, number, ItemsRequest, string]) => changeItems(...a) },
  };
});

const { OrderForm } = await import('./orders');
const { OrderPage } = await import('./order');
const { blankOrder } = await import('./orders-state');
const { newLine, withUnit } = await import('./sale-state');

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  strictEmpty = false;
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
    expect(changeItems.mock.calls[0]?.[2].lines).toEqual([{ product_id: 'p-cable', unit_id: 'u-roll', qty: '3.000' }]);
  });
});
