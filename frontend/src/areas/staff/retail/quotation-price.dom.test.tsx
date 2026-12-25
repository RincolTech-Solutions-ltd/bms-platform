// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, type Customer, type Product, type QuotationRequest, type ResolveRequest } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1216: a new quotation for a customer on a wholesale list shows, while it is drafted, exactly the prices and the total
// it is saved at, for a carton and for pieces, and reprices its lines when the customer changes. The fake server below prices
// the saved quotation by the same rule as its price check (the customer's list for the item and unit, else the item's own
// price for that unit), as the real one does through one pricing path. Every name and amount is fabricated.

const OIL: Product = {
  id: 'p-oil', code: 'T-OIL', description: 'Test Oil 1 litre', unit: 'piece', unit_id: 'u-piece', sell_minor: 8_000, cost_minor: 5_000, active: true,
  packs: [{ unit_id: 'u-carton', unit: 'carton', factor: '12', active: true, purpose: 'both' }],
} as Product;
const SUGAR: Product = { id: 'p-sugar', code: 'T-SUGAR', description: 'Test Sugar 1kg', unit: 'piece', unit_id: 'u-piece', sell_minor: 4_000, cost_minor: 3_000, active: true };
const PRODUCTS = [OIL, SUGAR];
const SHOP: Customer = { id: 'c-shop', name: 'Test Shop 01', version: 1 } as Customer;
const OTHER: Customer = { id: 'c-other', name: 'Test Shop 02', version: 1 } as Customer;

/** The lists: a price per item and unit (empty unit is the item's own unit). */
const LISTS: Record<string, { name: string; prices: Record<string, number> }> = {
  'c-shop': { name: 'Test Wholesale', prices: { 'p-oil|u-carton': 86_000, 'p-sugar|': 3_500 } },
  'c-other': { name: 'Test Trade', prices: { 'p-oil|u-carton': 90_000, 'p-sugar|': 3_800 } },
};

function serverPrice(customerId: string | undefined, productId: string, unitId: string | undefined): number {
  const listed = LISTS[customerId ?? '']?.prices[`${productId}|${unitId ?? ''}`];
  if (listed !== undefined) return listed;
  const p = PRODUCTS.find((x) => x.id === productId);
  const pack = p?.packs?.find((k) => k.unit_id === unitId);
  return pack ? (p?.sell_minor ?? 0) * Number(pack.factor) : (p?.sell_minor ?? 0);
}

const resolvePrices = vi.fn((body: ResolveRequest) => {
  const list = LISTS[body.customer_id ?? ''];
  return Promise.resolve({
    ...(list ? { price_list_id: `l-${body.customer_id}`, price_list: list.name, origin: 'customer_group' } : {}),
    lines: body.lines.map((l) => {
      const price = serverPrice(body.customer_id, l.product_id, l.unit_id);
      return { product_id: l.product_id, unit_id: l.unit_id, qty: l.qty, unit_price_minor: price, line_total_minor: price * Number(l.qty), price_source: list ? 'list' : 'retail' };
    }),
  });
});
const createQuotation = vi.fn((body: QuotationRequest) => {
  const lines = body.lines.map((l, n) => {
    const price = l.unit_price_minor ?? serverPrice(body.customer_id, l.product_id, l.unit_id);
    return { line_no: n + 1, product_id: l.product_id, unit_price_minor: price, line_total_minor: price * Number(l.qty) };
  });
  return Promise.resolve({ id: 'q1', number: 'QT-T-000001', total_minor: lines.reduce((s, l) => s + l.line_total_minor, 0), lines });
});

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCustomers: () => Promise.resolve([SHOP, OTHER]),
      listProducts: () => Promise.resolve([]),
      resolvePrices: (b: ResolveRequest) => resolvePrices(b),
      createQuotation: (b: QuotationRequest) => createQuotation(b),
    },
  };
});

const { QuotationForm } = await import('./quotations');
const { blankQuotation } = await import('./documents-state');
const { newLine, withUnit } = await import('./sale-state');
const { money } = await import('./ui');

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  resolvePrices.mockClear();
  createQuotation.mockClear();
});

function wholesaler(drop: string[] = [], over: Partial<Me> = {}): Me {
  const me = mockMe('admin');
  return {
    ...me,
    ...over,
    permissions: (me.permissions ?? []).filter((p) => !drop.includes(p)),
    module_capabilities: { ...me.module_capabilities, retail: [...(me.module_capabilities?.retail ?? []), 'price_lists', 'units', 'documents'] },
  };
}

/** A draft kept in this tab (#77): 5 cartons of oil and 4 pieces of sugar, with the customer given. */
function draw(me: Me, customerId: string) {
  const branchId = me.branches?.[0]?.id ?? '';
  const lines = [{ ...withUnit(newLine(OIL), 'u-carton'), qty: '5' }, { ...newLine(SUGAR), qty: '4' }];
  sessionStorage.setItem(`retail-draft:quotation:${me.user_id ?? ''}:${branchId}`, JSON.stringify({ key: 'k-1216', draft: { ...blankQuotation(branchId, businessToday()), customerId, lines } }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: branchId }}>
        <QuotationForm branchId={branchId} onSaved={() => undefined} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const lineTotals = () => [...document.querySelectorAll('[data-testid^="line-total-"]')].map((n) => n.textContent ?? '');

async function saved() {
  // The amount on the button is the total of what is sent (issue #1506).
  const total = (screen.getByTestId('quote-total').textContent ?? '').replace('Total ', '');
  expect(total).toMatch(/^UGX [1-9]/);
  fireEvent.click(screen.getByRole('button', { name: `Save quotation ${total}` }));
  await waitFor(() => expect(createQuotation).toHaveBeenCalledTimes(1));
  return createQuotation.mock.results[0]?.value as ReturnType<typeof createQuotation>;
}

describe('a new quotation for a customer on a wholesale list (#1216)', () => {
  it('shows the list prices for cartons and pieces and saves exactly them', async () => {
    draw(wholesaler(), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale \(the customer group\)/);
    // 5 cartons at 86,000 and 4 pieces at 3,500: never the item's own 96,000 a carton and 4,000 a piece.
    expect(screen.getByTestId('quote-total').textContent).toBe(`Total ${money(5 * 86_000 + 4 * 3_500)}`);
    expect(lineTotals()[0]).toContain(`Line total ${money(5 * 86_000)}`);
    expect(lineTotals()[1]).toContain(`Line total ${money(4 * 3_500)}`);
    const shownTotal = screen.getByTestId('quote-total').textContent;

    const q = await saved();
    expect(`Total ${money(q.total_minor)}`).toBe(shownTotal);
    expect(q.lines.map((l) => `Line total ${money(l.line_total_minor)}`)).toEqual(lineTotals());
    // The pack goes with the line, and no price is sent for a line nobody typed: the server's list prices it.
    expect(createQuotation.mock.calls[0]?.[0].lines).toEqual([
      { product_id: 'p-oil', qty: '5.000', unit_id: 'u-carton' },
      { product_id: 'p-sugar', qty: '4.000' },
    ]);
  });

  it('shows no figure and saves nothing while the prices could not be read, and asks again on a tap (#1502)', async () => {
    const real = resolvePrices.getMockImplementation();
    resolvePrices.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    draw(wholesaler(), 'c-shop');
    await screen.findByText('The prices could not be read. Check the connection.');
    expect(screen.getByTestId('quote-total').textContent).toBe('The total is not known yet');
    expect(lineTotals()).toEqual(['Price not known', 'Price not known']);
    expect(document.querySelector('.line-cards')?.textContent).not.toMatch(/UGX/);
    fireEvent.click(screen.getByRole('button', { name: /^Save quotation/ }));
    expect(createQuotation).not.toHaveBeenCalled();
    if (real) resolvePrices.mockImplementation(real);
    fireEvent.click(screen.getByRole('button', { name: 'Check the prices again' }));
    await waitFor(() => expect(screen.getByTestId('quote-total').textContent).toBe(`Total ${money(5 * 86_000 + 4 * 3_500)}`));
    const q = await saved();
    expect(q.total_minor).toBe(5 * 86_000 + 4 * 3_500);
  });

  it('reprices the lines when the customer changes, and saves the new prices', async () => {
    draw(wholesaler(), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale/);
    fireEvent.change(screen.getByLabelText(/^Customer from the list/), { target: { value: 'c-other' } });
    expect(screen.getByTestId('quote-total').textContent).toBe('Checking the prices');
    await screen.findByText(/Priced from the list Test Trade/);
    expect(screen.getByTestId('quote-total').textContent).toBe(`Total ${money(5 * 90_000 + 4 * 3_800)}`);
    const q = await saved();
    expect(q.total_minor).toBe(5 * 90_000 + 4 * 3_800);
  });

  it('without a customer shows and saves the item prices for the unit chosen', async () => {
    draw(wholesaler(), '');
    fireEvent.change(await screen.findByLabelText(/^Buyer name/), { target: { value: 'Test Walk In 03' } });
    expect(screen.getByTestId('quote-total').textContent).toBe(`Total ${money(5 * 96_000 + 4 * 4_000)}`);
    const q = await saved();
    expect(q.total_minor).toBe(5 * 96_000 + 4 * 4_000);
    expect(resolvePrices).not.toHaveBeenCalled();
  });
});

describe('who may see the list prices on a new quotation (review of #1225)', () => {
  it('a person who may quote but not sell is shown the list prices it saves', async () => {
    draw(wholesaler(['retail.sale.create']), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale/);
    expect(screen.getByTestId('quote-total').textContent).toBe(`Total ${money(5 * 86_000 + 4 * 3_500)}`);
    const q = await saved();
    expect(q.total_minor).toBe(5 * 86_000 + 4 * 3_500);
  });

  it('with neither selling nor quoting at the branch, shows no figure the server would not save', async () => {
    draw(wholesaler(['retail.sale.create', 'retail.document.issue']), 'c-shop');
    await screen.findByText('Priced from the customer\'s list when saved', { selector: '[data-testid="quote-total"]' });
    expect(lineTotals()).toEqual(["Priced from the customer's list when saved", "Priced from the customer's list when saved"]);
    expect(screen.queryByText(/Line total/)).toBeNull();
    expect(screen.queryByLabelText(/^Selling price/)).toBeNull();
    expect(resolvePrices).not.toHaveBeenCalled();
  });
});

describe('a price typed on a new quotation (review of #1225)', () => {
  it('differs from the list, is sent with its reason, and is saved at the typed price', async () => {
    draw(wholesaler([], { require_change_reasons: true } as Partial<Me>), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale/);
    const sugar = screen.getAllByLabelText(/^Selling price/)[1] as HTMLInputElement;
    expect(sugar.readOnly).toBe(false);
    fireEvent.change(sugar, { target: { value: '3,300' } });
    await screen.findByText(/Changed from/);
    fireEvent.change(screen.getByLabelText(/Why is the price changed/), { target: { value: 'Agreed for a big order' } });
    await waitFor(() => expect(screen.getByTestId('quote-total').textContent).toBe(`Total ${money(5 * 86_000 + 4 * 3_300)}`));
    const q = await saved();
    expect(createQuotation.mock.calls[0]?.[0].lines[1]).toEqual({ product_id: 'p-sugar', qty: '4.000', unit_price_minor: 3_300, price_override_reason: 'Agreed for a big order' });
    expect(q.total_minor).toBe(5 * 86_000 + 4 * 3_300);
  });

  it('asks a reason of at least 5 characters only while the owner asks for change reasons, as the server does', async () => {
    draw(wholesaler([], { require_change_reasons: true } as Partial<Me>), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale/);
    fireEvent.change(screen.getAllByLabelText(/^Selling price/)[1] as HTMLInputElement, { target: { value: '3,300' } });
    fireEvent.change(await screen.findByLabelText(/Why is the price changed\? \(at least 5 characters\)/), { target: { value: ' abcd ' } });
    expect(await screen.findByText('Give a reason for each changed price.')).toBeTruthy();
    cleanup();
    sessionStorage.clear();
    createQuotation.mockClear();

    // Reasons off: no reason is needed, and the server keeps its own words for the changed price.
    draw(wholesaler([], { require_change_reasons: false } as Partial<Me>), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale/);
    fireEvent.change(screen.getAllByLabelText(/^Selling price/)[1] as HTMLInputElement, { target: { value: '3,300' } });
    await screen.findByText(/Changed from/, { selector: '.line-note *' });
    expect(screen.queryByText('Give a reason for each changed price.')).toBeNull();
    const q = await saved();
    expect(createQuotation.mock.calls[0]?.[0].lines[1]).toEqual({ product_id: 'p-sugar', qty: '4.000', unit_price_minor: 3_300 });
    expect(q.total_minor).toBe(5 * 86_000 + 4 * 3_300);
  });

  it('cannot be typed by someone who may not change prices: the list price stands, as the server would refuse another', async () => {
    draw(wholesaler(['retail.price.override']), 'c-shop');
    await screen.findByText(/Priced from the list Test Wholesale/);
    const prices = screen.getAllByLabelText(/^Selling price/) as HTMLInputElement[];
    expect(prices.every((p) => p.readOnly)).toBe(true);
    expect(screen.getAllByText('The price comes from the price list. You do not have permission to change it.')).toHaveLength(2);
    const q = await saved();
    expect(createQuotation.mock.calls[0]?.[0].lines.every((l) => l.unit_price_minor === undefined)).toBe(true);
    expect(q.total_minor).toBe(5 * 86_000 + 4 * 3_500);
  });
});
