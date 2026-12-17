// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Converted, Product, PurchaseOrder, Quotation, RetailDocument } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// The wholesale walkthrough findings of #1224 (issues #1215, #1217, #1218, #1220, #1221): one word for the customer on Sell's
// credit section, a quotation made into a sale that stays with its sale and invoice, counts with their unit in the plural, "Not
// overdue" in the ageing, and an order line that says nothing is wrong before anything was typed. Every name and amount is fabricated.

const convertQuotation = vi.fn<(id: string) => Promise<Converted>>();
const listQuotations = vi.fn();
const openPdf = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCustomers: () => Promise.resolve([]),
      listProducts: () => Promise.resolve([]),
      listQuotations: (...a: unknown[]) => listQuotations(...a),
      convertQuotation: (id: string) => convertQuotation(id),
      listSaleDocuments: () => Promise.resolve([]),
    },
  };
});
vi.mock('./documents-ui', async (original) => {
  const real = await original<typeof import('./documents-ui')>();
  return { ...real, openDocumentPdf: (d: RetailDocument) => openPdf(d) };
});

const { QuotationsPage } = await import('./quotations');
const { OrderFormView } = await import('./purchase-order-form');
const { PurchaseOrderView } = await import('./purchase-order');
const { orderLineFor, blankOrder } = await import('./purchasing-state');
const { oldestLateWords } = await import('./account-state');
const { addReceipt, blankLanded } = await import('./landed-state');

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  convertQuotation.mockReset();
  listQuotations.mockReset();
  openPdf.mockReset();
});

function draw(node: ReactElement, me: Me = mockMe('admin')) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('a quotation made into a sale (#1217)', () => {
  it('stays in the Open list, marked Made into sale with its sale and its invoice', async () => {
    const me = { ...mockMe('admin'), module_capabilities: { retail: ['documents'] } } as Me;
    const branch = me.branches?.[0]?.id ?? '';
    const q: Quotation = {
      id: 'q1', number: 'QT-T-000001', branch_id: branch, buyer_name: 'Test Kiosk 01', quote_date: '2026-12-17', valid_until: '2099-01-16',
      total_minor: 50000, status: 'open', expired: false, lines: [{ line_no: 1, description: 'Test Soda 300ml', qty: '5', unit: 'carton', unit_price_minor: 10000, line_total_minor: 50000 }],
    };
    let open = [q];
    listQuotations.mockImplementation(() => Promise.resolve({ items: open }));
    const invoice: RetailDocument = { id: 'd9', type: 'invoice', number: 'INV-T-000007', status: 'issued' };
    convertQuotation.mockImplementation(() => {
      open = [];
      return Promise.resolve({ quotation_id: 'q1', sale_id: 's7', sale_no: 'S-T-000007', invoice });
    });
    draw(<QuotationsPage />, me);
    const card = await screen.findByTestId('quotation-q1');
    fireEvent.click(within(card).getByRole('button', { name: 'Make it a sale' }));
    fireEvent.click(await within(card).findByRole('button', { name: /Make the sale/ }));
    await waitFor(() => expect(convertQuotation).toHaveBeenCalledTimes(1));
    // The list was read again (Show: Open no longer holds it), and the card is still there with where it went.
    await waitFor(() => expect(listQuotations.mock.calls.length).toBeGreaterThanOrEqual(2));
    const made = await screen.findByTestId('made-into-sale');
    expect(made.textContent).toContain('Made into sale S-T-000007');
    expect(within(screen.getByTestId('quotation-q1')).getByText('Made into a sale')).toBeTruthy();
    expect(screen.queryByText(/No quotations here/)).toBeNull();
    fireEvent.click(within(made).getByRole('button', { name: 'Open invoice INV-T-000007' }));
    expect(openPdf).toHaveBeenCalledWith(invoice);
  });
});

describe('a new purchase order line (#1221)', () => {
  const soap: Product = {
    id: 'p1', code: 'T-SOAP', description: 'Test Bar soap 800g', unit: 'piece', unit_id: 'u-piece', cost_minor: 4000, active: true,
    packs: [{ unit_id: 'u-carton', unit: 'carton', factor: '25', active: true, purpose: 'both' }],
  } as Product;

  function OrderForm({ onSubmit = () => undefined }: { onSubmit?: () => void }) {
    const form = { ...blankOrder(''), supplierId: 'sup1', lines: [orderLineFor(soap, true)] };
    return <OrderFormView form={form} suppliers={[{ id: 'sup1', name: 'Test Supplier 01' }]} branches={[]} picker={null} onChange={() => undefined} onSubmit={onSubmit} />;
  }

  it('shows no error until the quantity is left or Save draft order is pressed', async () => {
    const sent = vi.fn();
    draw(<OrderForm onSubmit={sent} />);
    const qty = screen.getByLabelText(/^How many Test Bar soap 800g/);
    expect(screen.queryByText(/Enter how many/)).toBeNull();
    expect(screen.queryByText(/Check the quantity and cost/)).toBeNull();
    expect(qty.getAttribute('aria-invalid')).toBe('false');
    // The pack choice reads as on Sell: "carton (25 pieces)", never "carton (25 each)".
    expect([...(screen.getByLabelText('Ordered by') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['piece', 'carton (25 pieces)']);

    fireEvent.blur(qty);
    expect(await screen.findByText(/Enter how many, as a number above zero/)).toBeTruthy();
    expect(qty.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText(/Check the quantity and cost/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save draft order' }));
    expect(await screen.findByText('Check the quantity and cost of each item.')).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it('says it on Save draft order alone, with nothing left before', async () => {
    draw(<OrderForm />);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft order' }));
    expect(await screen.findByText(/Enter how many, as a number above zero/)).toBeTruthy();
    expect(document.activeElement?.id).toBe('qty-0');
  });
});

describe('counts with their unit (#1218)', () => {
  it('reads "10 cartons" and "0 cartons" on a purchase order', () => {
    const order = {
      id: 'po1', order_no: 'PO-T-000001', status: 'sent', supplier_name: 'Test Supplier 01', total_minor: 400000,
      lines: [{ id: 'l1', product_id: 'p1', description: 'Test Bar soap 800g', qty: '250', unit_qty: '10', unit: 'carton', unit_id: 'u-carton', unit_factor: '25', received_qty: '0', unit_cost_minor: 40000, line_total_minor: 400000 }],
    } as unknown as PurchaseOrder;
    draw(<PurchaseOrderView order={order} nameOf={() => 'Test Branch'} />);
    const row = screen.getByText('Test Bar soap 800g').closest('tr') as HTMLElement;
    const cells = [...row.querySelectorAll('td')].map((c) => c.textContent);
    expect(cells).toContain('10 cartons');
    expect(cells).toContain('0 cartons');
  });

  it('says a landed cost line was received as it was entered, "20 cartons"', () => {
    const form = addReceipt(blankLanded('2026-12-17'), {
      id: 'r1', receipt_no: 'GR-T-000001',
      lines: [{ id: 'rl1', description: 'Test Sugar 1kg packet', qty: '400', unit_qty: '20', unit: 'carton', unit_factor: '20', line_total_minor: 1760000 }],
    });
    expect(form.lines[0]?.received).toBe('20 cartons');
    expect(form.lines[0]?.qty).toBe('400');
  });
});

describe('the oldest late column of the ageing (#1220)', () => {
  it('says Not overdue when nothing is late, and the days otherwise', () => {
    expect(oldestLateWords(0)).toBe('Not overdue');
    expect(oldestLateWords(1)).toBe('1 day');
    expect(oldestLateWords(45)).toBe('45 days');
    expect(oldestLateWords(undefined)).toBe('');
  });
});
