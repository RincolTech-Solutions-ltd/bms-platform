// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { creditByLevels, openFilters, pickShow, salesByLevels, stepsInOrder } from '../../../test-utils/sales-levels';
import type { Sale, SalesSummary, SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { OfflineProvider, type Offline } from '../../../offline/offline-context';
import { offlineEntry } from '../../../offline/entries';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';

// The grouped All sales and Credit sales lists must still take a payment (issues #326 and #328): the real PaySaleAction is
// under each sale of an opened day, and under each sale of the Still owing list. An owing live credit sale has Record payment;
// a paid sale has no button; an imported sale has a note and no button. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
const listSales = vi.fn();
const paySale = vi.fn();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { salesSummary: (q: SalesSummaryQuery) => summary(q), listSales: (q: unknown) => listSales(q), listProducts: async () => [], paySale: (...sent: unknown[]) => paySale(...sent) },
  };
});

// Issue #667: the clock is pinned to 22:00 UTC on 28 Oct 2026, when Kampala is already on 29 Oct, so a list that mixed the
// device's date with the business date would ask for backwards days here every run. It is pinned at module scope, before the
// imports below and the `today` they compute, so it must stay above them.
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-28T22:00:00Z'));
afterAll(() => vi.useRealTimers());

const { businessToday } = await import('../../../api/retail');
const { AllSales, CreditSales } = await import('./sales');

const me = mockMe('admin');
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
// The month's real last day: a month that ended on the 28th cut off the 29th to the 31st.
const monthEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
const none = { count: 0, total_minor: 0 };
const group = (period: string, from: string, to: string) => ({
  key: period, label: period, period, from, to, sales_count: 3, total_minor: 9000, voided_count: 0,
  by_method: { cash: none, mobile_money: none, bank: none, credit: { count: 3, total_minor: 9000 } },
});
const answer = (q: SalesSummaryQuery): SalesSummary => {
  const g = q.level === 'year' ? group(today.slice(0, 4), `${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`)
    : q.level === 'month' ? group(today.slice(0, 7), `${today.slice(0, 7)}-01`, monthEnd)
      : group(today, today, today);
  return { group_by: q.level, currency: 'UGX', has_more: false, items: [g] };
};

const sale = (id: string, buyer: string, over: Partial<Sale>): Sale => ({
  id, sale_no: `S-${id}`, branch_id: branch, sale_date: today, payment_method: 'credit', status: 'completed', buyer_name: buyer,
  total_minor: 3000, paid_minor: 0, balance_minor: 3000, due_date: today, historical: false, ...over,
});
const sales = [
  sale('owing', 'Test Buyer Owing', {}),
  sale('paid', 'Test Buyer Paid', { paid_minor: 3000, balance_minor: 0 }),
  sale('imported', 'Test Buyer Imported', { historical: true }),
];

function show(node: React.ReactElement, offline: Offline | null = null) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}>{node}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const card = (buyer: string) => screen.getByText(buyer).closest('li') as HTMLElement;

function expectActionsOnEachKindOfSale() {
  const owing = within(card('Test Buyer Owing'));
  expect(owing.getByRole('button', { name: 'Record payment' })).toBeTruthy();
  const paid = within(card('Test Buyer Paid'));
  expect(paid.queryByRole('button', { name: 'Record payment' })).toBeNull();
  expect(paid.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
  const imported = within(card('Test Buyer Imported'));
  expect(imported.queryByRole('button', { name: 'Record payment' })).toBeNull();
  expect(imported.getByTestId('imported-note')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Record payment' })).toHaveLength(1);
}

// These lists are grouped by the chain the person chose; this file uses year, month, day so a day's sales are the bottom (issue #341).
const YEAR_MONTH_DAY = ['year', 'month', 'day'] as const;

/** Taps down the list as a person would: the year, the month, then today. */
async function openToday() {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${today.slice(0, 4)} `) }));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^[A-Z][a-z]+ ${today.slice(0, 4)} `) }));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^[A-Z][a-z]+ ${Number(today.slice(8))} `) }));
}

beforeEach(() => {
  // The remembered drill-down place (issue #1019) is real localStorage: without this, a day already opened by an
  // earlier test in this file is found again here instead of the years this test means to open.
  localStorage.clear();
  salesByLevels(me);
  window.history.replaceState(null, '', '/');
  stepsInOrder(YEAR_MONTH_DAY);
  summary.mockImplementation(async (q) => answer(q));
  listSales.mockImplementation(async () => ({ items: sales }));
});
afterEach(() => {
  cleanup();
  summary.mockReset();
  listSales.mockReset();
});

describe('the grouped lists keep the payment buttons', () => {
  it('All sales: an opened day shows Record payment on an owing live credit sale only', async () => {
    show(<AllSales />);
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    await openToday();
    await screen.findByText('Test Buyer Owing');
    expectActionsOnEachKindOfSale();
    expect(listSales).toHaveBeenCalledWith(expect.objectContaining({ from: today, to: today }));
  });

  it('Credit sales: an opened day shows the same, and Still owing lists the debts together with the button', async () => {
    creditByLevels();
    show(<CreditSales />);
    await openToday();
    await screen.findByText('Test Buyer Owing');
    expectActionsOnEachKindOfSale();
    cleanup();

    window.history.replaceState(null, '', '/');
    show(<CreditSales />);
    pickShow('Who owes', 'Still owing');
    await screen.findByText('Test Buyer Owing');
    expectActionsOnEachKindOfSale();
    expect(screen.queryByRole('button', { name: /^2\d{3}/ })).toBeNull();
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ owing: 'owing', paymentMethod: 'credit', status: 'completed', from: undefined, to: undefined }));
  });

  it('a day that fails to load says so and can be tried again', async () => {
    listSales.mockRejectedValueOnce(new Error('The server is busy.'));
    show(<AllSales />);
    await openToday();
    expect((await screen.findByRole('alert')).textContent).toContain('The server is busy.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Test Buyer Owing');
    expect(screen.getAllByRole('button', { name: 'Record payment' })).toHaveLength(1);
  });

  it('the search box shows how many sales the groups hold', async () => {
    show(<AllSales />);
    await screen.findByRole('button', { name: new RegExp(`^${today.slice(0, 4)} `) });
    // On the steps the search box is behind Filter (issue #1861), and a row says no count of its own: a search says how many sales it found.
    await openFilters();
    const box = screen.getByLabelText('Buyer, phone or sale number');
    fireEvent.change(box, { target: { value: 'Test' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText(/^3 results/)).toBeTruthy();
  });
});

// Review of #1553: the rows did not know when their list was read, so a debt just paid was offered again until it was read again.
describe('a payment kept on the phone and since sent, on a row of a list', () => {
  it.each([
    ['Credit sales, Still owing', async (offline: Offline | null) => { window.history.replaceState(null, '', '/'); show(<CreditSales />, offline); pickShow('Who owes', 'Still owing'); }],
    ['All sales', async (offline: Offline | null) => { show(<AllSales />, offline); await openToday(); }],
  ] as const)('%s: comes off until the list is read again', async (_name, list) => {
    const offline = testOffline(me, { online: true, deps: { send: async () => ({ status: 201, body: { id: 'p1' } }) } });
    let owes = 3000;
    let slow: Promise<void> | null = null;
    listSales.mockImplementation(async () => { const items = [sale('owing', 'Test Buyer Owing', { balance_minor: owes })]; await slow; return { items }; });
    await offline?.engine.queue(offlineEntry({ kind: 'sale-payment', path: '/api/v1/retail/sales/owing/payments', body: { amount_minor: 1000 }, key: 'k-row', scope: offline.scope, branchId: branch, branchName: 'Test Shop A', amountMinor: 1000, now: new Date() }));
    await list(offline);
    await screen.findByText('Test Buyer Owing');
    expect(within(card('Test Buyer Owing')).getByTestId('sale-payment-waiting').textContent).toContain('1,000');
    let read: () => void = () => undefined;
    slow = new Promise((done) => { read = done; });
    owes = 2000;
    await act(async () => { await offline?.engine.syncNow(); });
    expect(within(card('Test Buyer Owing')).getByTestId('payment-sent').textContent).toContain('1,000');
    fireEvent.click(within(card('Test Buyer Owing')).getByRole('button', { name: 'Record payment' }));
    const box = () => document.getElementById('pay-owing-amount') as HTMLInputElement;
    expect(box().value).toBe('2,000');
    await act(async () => { vi.setSystemTime(new Date(Date.now() + 60_000)); read(); });
    await waitFor(() => expect(screen.queryByTestId('payment-sent')).toBeNull());
    expect(box().value).toBe('2,000');
    vi.setSystemTime(new Date('2026-10-28T22:00:00Z'));
  });
});

// Second review of #1534: the list read the day once and handed it to the payment form, so past midnight the form stood on yesterday.
describe('a payment form opened from a list and left open past midnight', () => {
  const opened = new Date('2026-10-28T22:00:00Z');
  const tomorrow = '2026-10-30';
  afterEach(() => {
    paySale.mockReset();
    vi.setSystemTime(opened);
  });

  const lists: [string, () => Promise<void>][] = [
    ['Credit sales, Still owing', async () => {
      window.history.replaceState(null, '', '/');
      show(<CreditSales />);
      pickShow('Who owes', 'Still owing');
      await screen.findByText('Test Buyer Owing');
    }],
    ['All sales', async () => {
      show(<AllSales />);
      await openToday();
      await screen.findByText('Test Buyer Owing');
    }],
  ];
  const openForm = async (list: () => Promise<void>, countedWhenPaid: boolean) => {
    listSales.mockImplementation(async () => ({ items: [sale('owing', 'Test Buyer Owing', { counted_when_paid: countedWhenPaid })] }));
    paySale.mockResolvedValue({ sale_balance_minor: 0 });
    await list();
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(day().parentElement?.textContent).toBe('Today');
    vi.setSystemTime(new Date('2026-10-29T21:00:30Z')); // half a minute into 30 Oct at the shop
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  const day = () => screen.getByLabelText<HTMLInputElement>('Date received');
  const saveIt = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save payment' }));
    await vi.waitFor(() => expect(paySale).toHaveBeenCalledTimes(1));
    return (paySale.mock.calls[0]?.[1] as { paid_on?: string }).paid_on;
  };

  it.each(lists)('%s: a sale counted when the buyer pays is paid today, the new day', async (_name, list) => {
    await openForm(list, true);
    expect([day().parentElement?.textContent, day().value, day().readOnly]).toEqual(['Today', tomorrow, true]);
    expect(await saveIt()).toBe(tomorrow);
  });

  // Issue #1551: nobody chose the day before, so the form does not stay on it.
  it.each(lists)('%s: any other credit sale follows to the new day too, when nobody chose one', async (_name, list) => {
    await openForm(list, false);
    expect([day().parentElement?.textContent, day().value, day().max, day().readOnly]).toEqual(['Today', tomorrow, tomorrow, false]);
    expect(screen.queryByText('The date cannot be in the future.')).toBeNull();
    expect(await saveIt()).toBe(tomorrow);
  });

  it.each(lists)('%s: any other credit sale can still be dated the day before', async (_name, list) => {
    await openForm(list, false);
    fireEvent.change(day(), { target: { value: today } });
    expect(day().parentElement?.textContent).toBe('Yesterday');
    expect(await saveIt()).toBe(today);
  });
});
