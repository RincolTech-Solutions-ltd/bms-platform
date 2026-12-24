// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1402 (ADR-216): Orders, Supplier payments and the wholesale lists on a phone, on the header of My stock: what each filter
// asks the server, what a line says and opens, and how one is added. Fabricated names, numbers and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const { asked, reads } = vi.hoisted(() => {
  const reads = ['listSupplierPayments', 'listDocuments', 'listQuotations', 'listPurchaseOrders', 'listGoodsReceipts', 'listSupplierBills', 'orders'] as const;
  return { reads, asked: Object.fromEntries(reads.map((name) => [name, vi.fn()])) as Record<string, ReturnType<typeof vi.fn>> };
});
const call = vi.hoisted(() => (name: string) => (q: unknown) => (asked[name] as unknown as (q: unknown) => unknown)(q));

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, documentSeries: () => Promise.resolve([]), listSaleDocuments: () => Promise.resolve([]), ...Object.fromEntries(reads.filter((r) => r !== 'orders').map((r) => [r, call(r)])) } };
});
vi.mock('../../../api/retail-orders', async (original) => {
  const real = await original<typeof import('../../../api/retail-orders')>();
  return { ...real, retailOrders: { ...real.retailOrders, list: call('orders'), board: () => Promise.resolve({ ordered: 4, packed: 3, out_for_delivery: 2, due_today: 1, overdue: 0, delivered_today: 5 }) } };
});

const { router: appRouter } = await import('../../../app/router');
const { DocumentsPage } = await import('./documents');
const { GoodsReceivedPage } = await import('./goods-received');
const { OrdersPage } = await import('./orders');
const { PurchaseOrdersPage } = await import('./purchase-orders');
const { QuotationsPage } = await import('./quotations');
const { SupplierBillsPage } = await import('./supplier-bills');
const { SupplierPaymentsPage } = await import('./supplier-payments');

const me = { ...mockMe('admin'), module_capabilities: { retail: ['documents', 'purchasing', 'delivery', 'orders', 'customer_accounts'] } } as unknown as Me;
const hq = me.branches?.[0]?.id ?? '';

function show(page: ReactNode, path: string, branch = hq) {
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

const last = (name: (typeof reads)[number]) => asked[name]?.mock.calls.at(-1)?.[0] as Record<string, unknown>;
const chip = (name: RegExp) => within(screen.getByRole('group', { name: 'Filters' })).getByRole('button', { name });
const chips = () => within(screen.getByRole('group', { name: 'Filters' })).getAllByRole('button').map((b) => `${b.getAttribute('aria-pressed') === 'true' ? '+' : ''}${b.textContent}`);

beforeEach(() => {
  localStorage.clear();
  for (const name of reads) asked[name]?.mockReset().mockResolvedValue({ items: [] });
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Orders on a phone', () => {
  const order = { id: 'o1', order_no: 'OR-000001', branch_id: hq, status: 'ordered', source: 'whatsapp', customer_name: 'Test Buyer 01', delivery_date: '2020-01-02', total_minor: 12000, items_total_minor: 12000, lines: [] };

  it('has the five counters as its chips, each a tap on and a tap off', async () => {
    show(<OrdersPage />, '/staff/retail/orders');
    await waitFor(() => expect(chips()).toEqual(['New 4', 'Packed 3', 'Out for delivery 2', 'To deliver today 1', 'Late 0']));
    fireEvent.click(chip(/^Packed/));
    await waitFor(() => expect(last('orders')).toMatchObject({ status: 'packed' }));
    fireEvent.click(chip(/^Packed/));
    await waitFor(() => expect(last('orders')).toMatchObject({ status: 'open' }));
  });

  it('keeps every other choice in the sheet, and says it on a chip', async () => {
    show(<OrdersPage />, '/staff/retail/orders');
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    const sheet = screen.getByRole('dialog', { name: 'Filter' });
    await waitFor(() => expect(sheet.textContent).toContain('Delivered today: 5'));
    fireEvent.change(within(sheet).getByLabelText('Show'), { target: { value: 'cancelled' } });
    fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: 'whatsapp' } });
    await waitFor(() => expect(last('orders')).toMatchObject({ status: 'cancelled', source: 'whatsapp' }));
    fireEvent.click(within(sheet).getByRole('button', { name: /^Show/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(chips().slice(0, 2)).toEqual(['+From WhatsApp', '+Cancelled']);
    // Closing the sheet leaves both in the address, so a reload keeps them.
    await waitFor(() => expect(window.location.search).toContain('step=cancelled'));
    expect(window.location.search).toContain('source=whatsapp');
  });

  it('draws an order as a line that opens it, a late one said in words, with no button on it', async () => {
    asked.orders?.mockResolvedValue({ items: [order] });
    show(<OrdersPage />, '/staff/retail/orders');
    const line = await screen.findByRole('link', { name: /Test Buyer 01/ });
    expect(line.getAttribute('href')).toBe('/staff/retail/orders/o1');
    expect(line.textContent).toContain('OR-000001');
    expect(line.textContent).toContain('UGX 12,000');
    expect(line.textContent).toContain('Late');
    expect(within(screen.getByRole('list', { name: 'Orders' })).queryByRole('button')).toBeNull();
  });

  it('takes an order from the bar at the foot, the form in place of the list', async () => {
    show(<OrdersPage />, '/staff/retail/orders');
    expect(await screen.findByText('No orders here. Take one with New order.')).toBeTruthy();
    const add = screen.getByRole('button', { name: 'New order' });
    expect(add.closest('.action-bar')).not.toBeNull();
    fireEvent.click(add);
    expect(await screen.findByLabelText('Phone number')).toBeTruthy();
    expect(document.querySelector('.lh-search')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close the form' }));
    expect(screen.getByRole('button', { name: 'New order' })).toBeTruthy();
  });
});

describe('the lists of money and goods on a phone', () => {
  const CASES = [
    { name: 'Supplier payments', page: <SupplierPaymentsPage />, path: '/staff/retail/supplier-payments', read: 'listSupplierPayments', row: { id: 'x1', payment_no: 'SP-000001', supplier_name: 'Test Supplier 01', branch_id: hq, paid_on: '2026-12-01', amount_minor: 5000, method: 'cash', status: 'reversed' }, says: ['SP-000001', 'UGX 5,000', 'Reversed'], chip: /^Reversed/, asks: { status: 'reversed' }, add: 'Pay a supplier', href: '/staff/retail/supplier-payments/x1', beside: 'What I owe suppliers' },
    { name: 'Purchase orders', page: <PurchaseOrdersPage />, path: '/staff/retail/purchase-orders', read: 'listPurchaseOrders', row: { id: 'x1', order_no: 'PO-000001', supplier_name: 'Test Supplier 01', ordered_on: '2026-12-01', total_minor: 5000, line_count: 1, status: 'sent' }, says: ['PO-000001', '1 item', 'Sent', 'UGX 5,000'], chip: /^Partly received/, asks: { status: 'partly_received' }, add: 'New purchase order', href: '/staff/retail/purchase-orders/x1', beside: 'Goods received' },
    { name: 'Goods received', page: <GoodsReceivedPage />, path: '/staff/retail/goods-received', read: 'listGoodsReceipts', row: { id: 'x1', receipt_no: 'GR-000001', supplier_name: 'Test Supplier 01', branch_id: hq, received_on: '2026-12-01', total_minor: 5000, status: 'posted', held_for_costing: true }, says: ['GR-000001', 'No order', 'Held, not costed'], chip: /^Voided/, asks: { status: 'voided' }, add: 'Receive goods without an order', href: '/staff/retail/goods-received/x1', beside: 'Purchase orders' },
    { name: 'Supplier invoices', page: <SupplierBillsPage />, path: '/staff/retail/supplier-bills', read: 'listSupplierBills', row: { id: 'x1', bill_no: 'SB-000001', supplier_ref: 'T 1', supplier_name: 'Test Supplier 01', due_date: '2026-12-01', total_minor: 5000, open_minor: 2000, status: 'posted' }, says: ['SB-000001', 'invoice T 1', 'Owed, UGX 2,000', 'UGX 5,000'], chip: /^Still owed/, asks: { openOnly: true }, add: 'New supplier invoice', href: '/staff/retail/supplier-bills/x1', beside: 'Supplier payments' },
  ] as const;

  it.each(CASES)('$name: a line opens the record, the chip asks for its kind, the main button adds one', async ({ page, path, read, row, says, chip: kind, asks, add, href, beside }) => {
    asked[read]?.mockResolvedValue({ items: [row] });
    show(page, path);
    const line = await screen.findByRole('link', { name: /Test Supplier 01/ });
    expect(line.getAttribute('href')).toBe(href);
    for (const words of says) expect(line.textContent).toContain(words);
    expect(screen.getByRole('link', { name: add }).closest('.action-bar')).not.toBeNull();
    // These pages never follow the chosen shop, and say so in the words of the bar (issue #1401).
    expect(document.querySelector('.lh-where')?.textContent).toBe('All shops');
    expect(screen.getByRole('link', { name: beside })).toBeTruthy();
    fireEvent.click(chip(kind));
    await waitFor(() => expect(last(read)).toMatchObject(asks));
    expect(chips().filter((c) => c.startsWith('+'))).toHaveLength(1);
  });

  it.each(CASES)('$name: offline and never loaded, it says so instead of loading without end', async ({ page, path }) => {
    onlineManager.setOnline(false);
    show(page, path);
    expect(await screen.findByText('This list is not on this phone yet. It shows when you are online.')).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('opens a document in a sheet with its PDF', async () => {
    asked.listDocuments?.mockResolvedValue({ items: [{ id: 'd1', number: 'INV-000001', type: 'invoice', buyer_name: 'Test Buyer 01', branch_id: hq, issue_date: '2026-12-01', total_minor: 5000, status: 'issued' }] });
    show(<DocumentsPage />, '/staff/retail/documents');
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer 01/ }));
    expect(within(screen.getByRole('dialog', { name: 'INV-000001' })).getByRole('button', { name: 'Open PDF of INV-000001' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(chip(/^Delivery note/));
    await waitFor(() => expect(last('listDocuments').type).toBe('delivery_note'));
  });

  it('never opens the sheet of a quotation again by itself once it left the list', async () => {
    const quote = { id: 'q1', number: 'QT-000001', status: 'open', expired: false, buyer_name: 'Test Buyer 01', branch_id: hq, quote_date: '2026-12-01', valid_until: '2026-12-31', total_minor: 0, lines: [] };
    asked.listQuotations?.mockResolvedValue({ items: [quote] });
    const { client } = show(<QuotationsPage />, '/staff/retail/quotations');
    const line = await screen.findByRole('button', { name: /Test Buyer 01/ });
    // Nothing is a total like any other.
    expect(line.textContent).toContain('Total, UGX 0');
    expect(line.textContent).not.toContain('No price yet');
    fireEvent.click(line);
    expect(screen.getByRole('dialog', { name: 'QT-000001' })).toBeTruthy();
    // Cancelled: the open ones no longer hold it.
    asked.listQuotations?.mockResolvedValue({ items: [] });
    await act(() => client.invalidateQueries({ queryKey: ['retail', 'quotations'] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    asked.listQuotations?.mockResolvedValue({ items: [{ ...quote, status: 'cancelled' }] });
    fireEvent.click(chip(/^Cancelled/));
    await screen.findByRole('button', { name: /Test Buyer 01/ });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a quotation in a sheet that makes it a sale, and makes one from the bar', async () => {
    asked.listQuotations?.mockResolvedValue({ items: [{ id: 'q1', number: 'QT-000001', status: 'open', expired: false, buyer_name: 'Test Buyer 01', branch_id: hq, quote_date: '2026-12-01', valid_until: '2026-12-31', total_minor: 5000, lines: [] }] });
    show(<QuotationsPage />, '/staff/retail/quotations');
    expect(chips()).toEqual(['+Open', 'Made into a sale', 'Cancelled']);
    fireEvent.click(await screen.findByRole('button', { name: /Test Buyer 01/ }));
    const sheet = screen.getByRole('dialog', { name: 'QT-000001' });
    for (const action of ['Make it a sale', 'Cancel', 'Open PDF of QT-000001']) expect(within(sheet).getByRole('button', { name: action })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(chip(/^Open/));
    await waitFor(() => expect(last('listQuotations').status).toBeUndefined());
    fireEvent.click(screen.getByRole('button', { name: 'New quotation' }));
    expect(await screen.findByRole('button', { name: /^Save quotation/ })).toBeTruthy();
  });
});
