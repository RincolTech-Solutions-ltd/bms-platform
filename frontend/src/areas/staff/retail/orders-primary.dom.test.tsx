// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import type { CancellationsReport, FeesReport, Order, OrderBoard, OrderPage } from '../../../api/retail-orders';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { takeDays } from '../../../app/ui/days-kit';

// Issue #933, rule 3 of docs/ui/ux-rules.md. Orders (ticket 4): while a delivery is being recorded, New order is a plain button,
// so Save: delivered and paid is the one primary, and one delivery is recorded at a time. Delivery fees and cancellations
// (ticket 9): each empty list says to choose other days. Fabricated names and amounts only.

vi.setConfig({ testTimeout: 20000 });
configure({ asyncUtilTimeout: 10000 });

const ADMIN = mockMe('admin');
const BRANCH = ADMIN.default_branch_id ?? ADMIN.branches?.[0]?.id ?? '';
/** A fixture checked against the API type `T` (an object literal passed here gets the excess property check). */
const as = <T,>(value: T): T => value;

const order = (n: number): Order =>
  as<Order>({
    id: `00000000-0000-4000-8000-0000000c000${n}`, order_no: `OR00000${n}`, branch_id: BRANCH, ordered_on: '2026-11-10', source: 'phone',
    customer_name: `Test Customer 0${n}`, delivery_fee_minor: 2000, currency: 'UGX', items_total_minor: 10000, total_minor: 12000,
    status: 'out_for_delivery', created_at: '2026-11-10T08:00:00Z', created_by: ADMIN.user_id, version: 3,
    lines: [{ line_no: 1, product_id: 'p1', description: 'Test Romper', qty: '1', unit: 'piece', unit_price_minor: 10000, line_total_minor: 10000, base_qty: '1' }],
  });

let fees: FeesReport;
let cancelled: CancellationsReport;
/** The two reports do not answer any more. */
let waiting = false;
const deliver = vi.fn();

vi.mock('../../../api/retail-orders', async (original) => {
  const real = await original<typeof import('../../../api/retail-orders')>();
  return {
    ...real,
    retailOrders: {
      ...real.retailOrders,
      board: () => Promise.resolve(as<OrderBoard>({ ordered: 0, packed: 0, out_for_delivery: 2, due_today: 0, overdue: 0, delivered_today: 0 })),
      list: () => Promise.resolve(as<OrderPage>({ items: [order(1), order(2)] })),
      deliver: (...a: unknown[]) => deliver(...a),
      fees: () => (waiting ? new Promise(() => undefined) : Promise.resolve(fees)),
      cancellations: () => (waiting ? new Promise(() => undefined) : Promise.resolve(cancelled)),
    },
  };
});

const { OrdersPage } = await import('./orders');
const { OrdersReportPage } = await import('./orders-report');

function show(ui: ReactElement) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: ADMIN, branch: BRANCH }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const primaries = () => Array.from(document.querySelectorAll('.rt-primary')).map((b) => b.textContent?.replace(/ UGX .*/, '').trim());
const card = (n: number) => screen.getByTestId(`order-${order(n).id ?? ''}`);
const deliveredOn = (n: number) => within(card(n)).getByRole('button', { name: 'Delivered' });

beforeEach(() => {
  localStorage.clear();
  waiting = false;
  fees = as<FeesReport>({ orders: 0, items_minor: 0, fees_minor: 0, rows: [] });
  cancelled = as<CancellationsReport>({ orders: 0, items_minor: 0, by_source: [], items: [] });
});
afterEach(cleanup);

describe('Orders keeps its source filter in the address (issue #1075, review of 3b52dde)', () => {
  it('makes a source change a history step that Back undoes', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/retail/orders');
    show(<OrdersPage />);
    await screen.findByTestId(`order-${order(1).id ?? ''}`);
    const from = screen.getByLabelText('From') as HTMLSelectElement;
    const value = from.options[1]?.value ?? '';
    fireEvent.change(from, { target: { value } });
    expect(new URLSearchParams(window.location.search).get('source')).toBe(value);
    window.history.back();
    await waitFor(() => expect((screen.getByLabelText('From') as HTMLSelectElement).value).toBe(''));
    window.history.replaceState(null, '', '/');
  });
});

describe('Orders keeps one primary while a delivery is recorded (ticket 4)', () => {
  it('makes New order plain while Delivered is open, and the primary again once it closes', async () => {
    show(<OrdersPage />);
    await screen.findByTestId(`order-${order(1).id ?? ''}`);
    expect(primaries()).toEqual(['New order']);
    fireEvent.click(deliveredOn(1));
    expect(primaries()).toEqual(['Save: delivered and paid']);
    expect(screen.getByRole('button', { name: 'New order' }).className).not.toContain('rt-primary');
    fireEvent.click(deliveredOn(1));
    expect(primaries()).toEqual(['New order']);
  });

  it('has the amount taken now on the button that saves the delivery, items and delivery together (issue #1506)', async () => {
    deliver.mockImplementation(() => new Promise(() => undefined));
    show(<OrdersPage />);
    await screen.findByTestId(`order-${order(1).id ?? ''}`);
    fireEvent.click(deliveredOn(1));
    fireEvent.click(screen.getByRole('button', { name: 'Save: delivered and paid UGX 12,000' }));
    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    expect(deliver.mock.calls[0]?.[0]).toBe(order(1).id);
  });

  it('records one delivery at a time: opening a second closes the first', async () => {
    show(<OrdersPage />);
    await screen.findByTestId(`order-${order(2).id ?? ''}`);
    fireEvent.click(deliveredOn(1));
    fireEvent.click(deliveredOn(2));
    expect(within(card(1)).queryByRole('button', { name: /^Save: delivered and paid/ })).toBeNull();
    expect(within(card(2)).getByRole('button', { name: /^Save: delivered and paid/ })).toBeTruthy();
    expect(primaries()).toEqual(['Save: delivered and paid']);
    // Closing the second leaves the first closed too: it was closed, not only hidden.
    fireEvent.click(deliveredOn(2));
    expect(screen.queryByRole('button', { name: /^Save: delivered and paid/ })).toBeNull();
    expect(primaries()).toEqual(['New order']);
  });

  it('keeps the new order form Save plain while a delivery is open', async () => {
    show(<OrdersPage />);
    await screen.findByTestId(`order-${order(1).id ?? ''}`);
    fireEvent.click(screen.getByRole('button', { name: 'New order' }));
    expect(primaries()).toEqual(['Save the order']);
    fireEvent.click(deliveredOn(1));
    expect(primaries()).toEqual(['Save: delivered and paid']);
    expect(screen.getByRole('button', { name: /^Save the order/ })).toBeTruthy();
    expect(document.querySelectorAll('.action-bar')).toHaveLength(1);
    expect(document.documentElement.hasAttribute('data-one-bar')).toBe(true);
  });
});

describe('Delivery fees and cancellations says to choose other days when empty (ticket 9)', () => {
  it('on both lists', async () => {
    show(<OrdersReportPage />);
    expect(await screen.findByText('No orders delivered on these days. Choose other days above.')).toBeTruthy();
    expect(await screen.findByText('No orders cancelled on these days. Choose other days above.')).toBeTruthy();
    // The days to choose are above both lines.
    const picker = document.querySelector('[data-tour="orders-report-range"]') as HTMLElement;
    const line = screen.getByText(/No orders delivered/);
    expect(picker.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no empty line when there are orders', async () => {
    fees = as<FeesReport>({ orders: 1, items_minor: 10000, fees_minor: 2000, rows: [{ key: '2026-11-10', label: '2026-11-10', orders: 1, items_minor: 10000, fees_minor: 2000 }] });
    show(<OrdersReportPage />);
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.queryByText(/No orders delivered/)).toBeNull();
  });
});

describe('Delivery fees and cancellations under a new choice (issue #1731)', () => {
  const OFFLINE = 'You are offline. This report opens when you are back online.';
  const drawn = async () => {
    fees = as<FeesReport>({ orders: 7, items_minor: 10000, fees_minor: 2000, rows: [{ key: '2026-11-10', label: '2026-11-10', orders: 1, items_minor: 10000, fees_minor: 2000 }] });
    cancelled = as<CancellationsReport>({ orders: 3, items_minor: 45000, by_source: [], items: [] });
    show(<OrdersReportPage />);
    await screen.findByRole('table');
    await screen.findByText('UGX 45,000');
  };
  const bySource = () => fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'source' } });

  it('keeps the totals of the same orders under another way to group, never the old rows under the new heading', async () => {
    await drawn();
    waiting = true;
    bySource();
    expect(screen.queryByRole('table')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Delivery fees' })).getByText('Loading')).toBeTruthy();
    expect(screen.getByText('Orders delivered').parentElement?.textContent).toContain('7');
  });

  it('takes every figure of the last days away while others load', async () => {
    await drawn();
    waiting = true;
    takeDays('Today');
    await waitFor(() => expect(document.body.textContent).not.toMatch(/UGX/));
    expect(screen.getByText('Loading')).toBeTruthy();
  });

  it('says it needs the internet, with none', async () => {
    await drawn();
    onlineManager.setOnline(false);
    try {
      bySource();
      expect(screen.queryByRole('table')).toBeNull();
      expect(screen.getAllByText(OFFLINE)).toHaveLength(1);
      takeDays('Today');
      await waitFor(() => expect(document.body.textContent).not.toMatch(/UGX/));
      expect(screen.getAllByText(OFFLINE)).toHaveLength(1);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
