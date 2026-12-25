// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, type Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// FR-RET-106, ADR-148 (issue #1042, review of 799e4e8): a new order and a new quotation at a typed price. Neither form has a
// reason box or a reason rule of its own: with the Owner's require_change_reasons off or on, the form shows no "Why is the
// price changed?" box, never says "Give a reason", and sends the typed price with no reason. The server is the one gate
// (RetailCustomerOrdersIT and RetailDocumentsIT prove both settings there). Every name and amount is fabricated.

const createOrder = vi.fn();
const createQuotation = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { ...real.retail, listCustomers: () => Promise.resolve([]), listProducts: () => Promise.resolve([]), createQuotation: (...a: unknown[]) => createQuotation(...a) },
  };
});
vi.mock('../../../api/retail-orders', async (original) => {
  const real = await original<typeof import('../../../api/retail-orders')>();
  return { ...real, retailOrders: { ...real.retailOrders, create: (...a: unknown[]) => createOrder(...a) } };
});

const { OrderForm } = await import('./orders');
const { QuotationForm } = await import('./quotations');
const { blankOrder } = await import('./orders-state');
const { blankQuotation } = await import('./documents-state');
const { newLine } = await import('./sale-state');

const rice: Product = { id: 'p1', code: 'T-RICE', description: 'Test Rice', unit: 'kg', sell_minor: 4000, cost_minor: 3000, active: true };
/** A line whose price the seller typed: 3500 where the item sells for 4000. */
const typed = { ...newLine(rice), price: '3500', typed: true };

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  createOrder.mockReset();
  createQuotation.mockReset();
});

function seed(name: string, draft: unknown) {
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key: 'k-1042', draft }));
}

function draw(me: Me, node: ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const owner = (asked: boolean): Me => ({ ...mockMe('admin'), require_change_reasons: asked });

describe.each([
  ['with reasons off (the default)', false],
  ['with reasons on', true],
])('a typed price on a new order or quotation, %s', (_when, asked) => {
  it('the order form shows no reason box, asks for none and sends the typed price', async () => {
    const me = owner(asked);
    const branchId = me.branches?.[0]?.id ?? '';
    createOrder.mockResolvedValue({ id: 'o1', order_no: 'OR000001' });
    seed(`order:${me.user_id ?? ''}:${branchId}`, { ...blankOrder(branchId, businessToday()), name: 'Test Customer 07', lines: [typed] });
    draw(me, <OrderForm branchId={branchId} onSaved={() => undefined} />);
    expect(screen.queryByLabelText(/Why is the price changed/)).toBeNull();
    expect(screen.queryByText(/Give a reason/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save the order/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1));
    const line = (createOrder.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] }).lines[0];
    expect(line).toMatchObject({ unit_price_minor: 3500 });
    expect(line).not.toHaveProperty('price_override_reason');
  });

  it('the quotation form shows no reason box, asks for none and sends the typed price', async () => {
    const me = owner(asked);
    const branchId = me.branches?.[0]?.id ?? '';
    createQuotation.mockResolvedValue({ id: 'q1', quotation_no: 'QT000001' });
    seed(`quotation:${me.user_id ?? ''}:${branchId}`, { ...blankQuotation(branchId, businessToday()), buyerName: 'Test Customer 08', lines: [typed] });
    draw(me, <QuotationForm branchId={branchId} onSaved={() => undefined} />);
    expect(screen.queryByLabelText(/Why is the price changed/)).toBeNull();
    expect(screen.queryByText(/Give a reason/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save quotation/ }));
    await waitFor(() => expect(createQuotation).toHaveBeenCalledTimes(1));
    const line = (createQuotation.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] }).lines[0];
    expect(line).toMatchObject({ unit_price_minor: 3500 });
    expect(line).not.toHaveProperty('price_override_reason');
  });
});
