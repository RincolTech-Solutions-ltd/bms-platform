// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, type CreditBuyers, type CreditBuyersQuery, type CreditDebtor, type Sale, type SalesQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { creditBuyersOf } from '../../../api/retail-credit-buyers-mock';
import { pickShow } from '../../../test-utils/sales-levels';
import { StaffContext } from '../context';
import { customersWord, daysTo, dueWords, salesOf } from './credit-buyers-state';

// Credit sales, buyer by buyer (issue #1509): what customers owe as the one big amount, how much of it is late, the late buyers first,
// and every figure the server's own, so a list cut into pages never changes one. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });
// A Thursday, so this week, this month and yesterday are different days whenever the test runs.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-22T09:00:00Z') });

const buyers = vi.fn<(q: CreditBuyersQuery) => Promise<CreditBuyers>>();
const listSales = vi.fn<(q: SalesQuery) => Promise<{ items: Sale[]; next_cursor?: string }>>();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      creditBuyers: (q: CreditBuyersQuery) => buyers(q), listSales: (q: SalesQuery) => listSales(q), getSale: async () => null, listProducts: async () => [],
      salesSummary: async () => ({ items: [], has_more: false }),
    },
  };
});

const { CreditSales } = await import('./sales');

const me = mockMe('admin');
const today = businessToday();
const debtor = (key: string, name: string, days: number, owed: number, over: Partial<CreditDebtor> = {}): CreditDebtor => ({
  key, customer_id: key, name, contact: '+256700000009', sales_count: 2, owed_minor: owed, late_minor: days < 0 ? owed : 0, days_left: days, due_date: daysBefore(today, -days), ...over,
});
const LATE = debtor('c1', 'Test Buyer Late', -12, 60_000, { late_minor: 40_000 });
const SOON = debtor('c2', 'Test Buyer Soon', 4, 30_000);
const LATER = debtor('c3', 'Test Buyer Later', 30, 10_000, { sales_count: 1 });
/** Totals of more buyers than the page holds: what the screen must show, whatever rows it has. */
const answer = async (q: CreditBuyersQuery): Promise<CreditBuyers> => ({
  as_of: today, currency: 'UGX', soon_days: 7, all: { buyers: 80, sales: 120, owed_minor: 5_000_000 }, late: { buyers: 21, sales: 30, owed_minor: 1_400_000 },
  soon: { buyers: 9, sales: 10, owed_minor: 600_000 }, later: { buyers: 50, sales: 80, owed_minor: 3_000_000 }, late_minor: 1_300_000, soon_minor: 700_000, later_minor: 3_000_000,
  items: { late: [LATE], soon: [SOON], later: [LATER], all: [LATE, SOON, LATER] }[q.due ?? 'all'], has_more: !q.offset, ...(q.offset ? {} : { next_offset: 50 }),
});
const debt = (id: string, over: Partial<Sale> = {}): Sale => ({
  id, sale_no: `S-${id}`, branch_id: me.branches?.[0]?.id, sale_date: daysBefore(today, 30), payment_method: 'credit', status: 'completed', customer_id: 'c1', buyer_name: 'Test Buyer Late',
  total_minor: 50_000, paid_minor: 10_000, balance_minor: 40_000, due_date: daysBefore(today, 12), lines: [{ id: `l${id}`, line_no: 1, product_id: 'p1', description: `Test Product ${id}`, qty: '1', unit_price_minor: 50_000, line_total_minor: 50_000 }], ...over,
});

function show() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><CreditSales /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const row = (name: RegExp) => screen.findByRole('button', { name });

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  buyers.mockImplementation(answer);
  listSales.mockImplementation(async () => ({ items: [debt('one'), debt('two', { balance_minor: 20_000, due_date: today })] }));
});
afterEach(() => {
  cleanup();
  buyers.mockReset();
  listSales.mockReset();
});

describe('another choice while its answer loads (issue #1749)', () => {
  const never = () => new Promise<never>(() => undefined);
  const figure = () => document.querySelector('.key-figure');

  it('shows nothing the last shop is owed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const at = (branch: string) => <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch }}><CreditSales /></StaffContext.Provider></QueryClientProvider>;
    const { rerender } = render(at(me.branches![0]!.id!));
    await row(/^Test Buyer Late /);
    buyers.mockImplementation(never);
    rerender(at(me.branches![1]!.id!));
    await waitFor(() => expect(figure()).toBeNull());
    expect(document.body.textContent).not.toMatch(/UGX/);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('list', { name: 'When it is due' })).toBeNull();
    expect(screen.getByText('Loading')).toBeTruthy();
  });

  it('keeps the total under another chip, which it does not depend on, and not under another search', async () => {
    show();
    await row(/^Test Buyer Late /);
    buyers.mockImplementation(never);
    fireEvent.click(screen.getByRole('radio', { name: /^Due soon/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Test Buyer Late / })).toBeNull());
    expect(figure()?.textContent).toContain('UGX 5,000,000');
    const box = screen.getByLabelText('Buyer, phone or sale number');
    box.focus();
    fireEvent.change(box, { target: { value: 'Test' } });
    await waitFor(() => expect(figure()?.textContent).toBe('Customers owe youLoading'));
    expect(document.body.textContent).not.toMatch(/UGX/);
    expect(screen.getByRole('radio', { name: 'All' })).toBeTruthy();
    // The box keeps the keyboard.
    expect(document.activeElement).toBe(box);
  });
});

describe('what customers owe (issue #1509)', () => {
  it('opens on what is owed, how much is late and from how many, all from the server, never from the rows on screen', async () => {
    show();
    const late = await row(/^Test Buyer Late /);
    const figure = document.querySelector('.key-figure')?.textContent ?? '';
    expect(figure).toContain('Customers owe you');
    expect(figure).toContain('UGX 5,000,000');
    expect(figure).toContain('UGX 1,300,000 is late, from 21 customers');
    expect(late.textContent).toContain('12 days late');
    expect(late.textContent).toContain('UGX 60,000');
    expect(late.textContent).toContain('UGX 40,000 of it is late');
    expect((await row(/^Test Buyer Soon /)).textContent).toContain('In 4 days');
    // The late ones stand first, under their own heading.
    const names = [...document.querySelectorAll('.sales-list .list-row-title')].map((t) => t.textContent);
    expect(names).toEqual(['Test Buyer Late', 'Test Buyer Soon', 'Test Buyer Later']);
    // Each heading counts its customers. It says no sum: a row can owe more than the part of it that is late.
    const list = document.querySelector('.sales-list')?.textContent ?? '';
    expect(list).toContain('Late, 21 customers');
    expect(list).toContain('Not due yet, 59 customers');
    expect(list).not.toContain('UGX 1,400,000');
    expect(buyers.mock.calls[0]?.[0]).toMatchObject({ branchId: me.branches?.[0]?.id });
  });

  it('splits the money by due date beside the list: Late is the late amount above, and the three add up to the total (review of #1524)', async () => {
    show();
    await row(/^Test Buyer Late /);
    const card = await screen.findByRole('list', { name: 'When it is due' });
    expect([...card.querySelectorAll('.list-row-amount')].map((a) => a.textContent)).toEqual(['UGX 1,300,000', 'UGX 700,000', 'UGX 3,000,000']);
    // No second late amount anywhere on the page.
    expect(document.body.textContent).not.toContain('UGX 1,400,000');
  });

  it('opens a customer who owes only a delivery fee on the sale it is for, with the fee as its amount (review of #1524)', async () => {
    buyers.mockImplementation(async (q) => ({ ...(await answer(q)), items: [{ ...LATE, sales_count: 1, owed_minor: 5_000, late_minor: 5_000, delivery_fee_minor: 5_000 }], has_more: false }));
    // As the server: a sale whose goods are paid is open, and not owing.
    listSales.mockImplementation(async (q) => ({ items: q.owing === 'open' ? [debt('fee', { paid_minor: 50_000, balance_minor: 0, delivery_fee_owed_minor: 5_000 })] : [] }));
    show();
    fireEvent.click(await row(/^Test Buyer Late /));
    const list = within(await screen.findByRole('list', { name: 'Sales still owing' }));
    expect((await list.findByRole('button', { name: /^Test Product fee / })).textContent).toContain('UGX 5,000');
    expect(screen.getByText(/is a delivery fee, paid on its order/)).toBeTruthy();
  });

  it('exports the customers the chip on screen shows', async () => {
    const { exportsClient } = await import('../../../app/ui/ExportButton');
    const run = { id: 'run-1', export_key: 'retail.export.credit_sales', format: 'xlsx', status: 'queued', file_name: 'Credit sales.xlsx' };
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run);
    vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
    show();
    await row(/^Test Buyer Late /);
    fireEvent.click(screen.getByRole('radio', { name: /^Due soon/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Test Buyer Late / })).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(create.mock.calls[0])).toContain('"due":"soon"');
    vi.restoreAllMocks();
  });

  it('has a chip for when it is due with how many customers, asks the server for that part and goes on from its offset', async () => {
    show();
    await row(/^Test Buyer Late /);
    const chips = within(screen.getByRole('radiogroup', { name: 'When it is due' }));
    expect(chips.getAllByRole('radio').map((b) => b.textContent)).toEqual(['All 80', 'Late 21', 'Due soon 9', 'Later 50']);
    fireEvent.click(chips.getByRole('radio', { name: /^Due soon/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Test Buyer Late / })).toBeNull());
    expect(await row(/^Test Buyer Soon /)).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('due')).toBe('soon');
    fireEvent.click(screen.getByRole('button', { name: 'Show more customers' }));
    await waitFor(() => expect(buyers).toHaveBeenLastCalledWith(expect.objectContaining({ due: 'soon', offset: 50 })));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show more customers' })).toBeNull());
    expect(screen.getAllByRole('button', { name: /^Test Buyer Soon / })).toHaveLength(1);
  });

  it('opens a buyer on their sales still owing, the first due first, with a link to call them, and Back closes it', async () => {
    show();
    fireEvent.click(await row(/^Test Buyer Late /));
    const list = within(await screen.findByRole('list', { name: 'Sales still owing' }));
    expect(list.getAllByRole('button').map((b) => b.querySelector('.list-row-title')?.textContent)).toEqual(['Test Product one', 'Test Product two']);
    expect(list.getAllByRole('button')[0]?.textContent).toContain('UGX 40,000');
    expect(list.getAllByRole('button')[1]?.textContent).toContain('Due today');
    expect(document.querySelector('.key-figure')?.textContent).toContain('Test Buyer Late owes');
    expect(listSales).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', owing: 'open', status: 'completed', paymentMethod: 'credit' }));
    expect(document.querySelector('a[href^="tel:"]')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Customers owe you'));
  });

  it('keeps every sale, the paid ones and the levels one tap away in Show', async () => {
    show();
    await row(/^Test Buyer Late /);
    pickShow('Who owes', 'Paid');
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('show')).toBe('paid'));
    expect(await screen.findByRole('button', { name: 'Show: Paid' })).toBeTruthy();
  });

  it('names every sale still owing for a person whose total is only their own sales', async () => {
    buyers.mockImplementation(async (q) => ({ ...(await answer(q)), covers: { people: 'own' } as CreditBuyers['covers'] }));
    show();
    fireEvent.click(await row(/^Every sale still owing /));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('show')).toBe('owing'));
    expect((await screen.findAllByRole('button', { name: 'Record payment' })).length).toBeGreaterThan(0);
  });

  it('speaks of their own sales to a person who sees only those and has no debts there', async () => {
    const zero = { buyers: 0, sales: 0, owed_minor: 0 };
    buyers.mockImplementation(async () => ({ as_of: today, currency: 'UGX', soon_days: 7, all: zero, late: zero, soon: zero, later: zero, late_minor: 0, soon_minor: 0, later_minor: 0, items: [], has_more: false, covers: { people: 'own' } as CreditBuyers['covers'] }));
    show();
    expect(await screen.findByText(/^No customer owes on your own sales now\./)).toBeTruthy();
    expect(screen.queryByText(/^No customer owes you now/)).toBeNull();
    expect(screen.getByRole('button', { name: /^Every sale still owing / })).toBeTruthy();
  });

  it('says so in plain words when nobody owes, and when the server fails', async () => {
    const zero = { buyers: 0, sales: 0, owed_minor: 0 };
    buyers.mockImplementation(async () => ({ as_of: today, currency: 'UGX', soon_days: 7, all: zero, late: zero, soon: zero, later: zero, late_minor: 0, items: [], has_more: false }));
    show();
    expect(await screen.findByText('No customer owes you now. A sale paid by Credit shows here until it is paid.')).toBeTruthy();
    // Nobody to look for and nothing to choose (review of #1524); the other lists stay in Show.
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(document.querySelector('#credit-buyer')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show: Who owes' })).toBeTruthy();
    cleanup();
    // A choice or a search that is on stays, to be taken off.
    window.history.replaceState(null, '', '/?due=late&buyer=nobody');
    show();
    expect(await screen.findByText('No credit sales for "nobody".')).toBeTruthy();
    expect(document.querySelector('#credit-buyer')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'When it is due' })).toBeTruthy();
    window.history.replaceState(null, '', '/');
    cleanup();
    buyers.mockRejectedValue(new Error('The server is busy.'));
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('The server is busy.');
    expect(document.querySelector('.key-figure')).toBeNull();
    buyers.mockImplementation(answer);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await row(/^Test Buyer Late /)).toBeTruthy();
  });
});

describe('a search that found nobody (review of #1524)', () => {
  it('keeps its box, and the keyboard in it, while the full list loads after it is emptied', async () => {
    window.history.replaceState(null, '', '/?buyer=nobody');
    const zero = { buyers: 0, sales: 0, owed_minor: 0 };
    let land = () => {};
    const held = new Promise<void>((done) => { land = done; });
    buyers.mockImplementation(async (q) => {
      if (q.buyer) return { ...(await answer(q)), all: zero, late: zero, soon: zero, later: zero, late_minor: 0, items: [], has_more: false };
      await held;
      return answer(q);
    });
    show();
    expect(await screen.findByText('No credit sales for "nobody".')).toBeTruthy();
    const box = document.querySelector('#credit-buyer') as HTMLInputElement;
    box.focus();
    fireEvent.change(box, { target: { value: '' } });
    await waitFor(() => expect(buyers.mock.calls.at(-1)?.[0].buyer).toBeUndefined());
    expect(document.querySelector('#credit-buyer')).toBe(box);
    expect(document.activeElement).toBe(box);
    land();
    expect(await row(/^Test Buyer Late /)).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });
});

describe('the words of a debt', () => {
  it('says how late or how soon in days', () => {
    expect([-12, -1, 0, 1, 4, undefined].map((d) => dueWords(d).tag)).toEqual(['12 days late', '1 day late', 'Due today', 'Tomorrow', 'In 4 days', 'No due date']);
    expect(dueWords(-1).act).toBe(true);
    expect(dueWords(0).act).toBe(false);
    expect(daysTo('2026-12-24', '2026-12-31')).toBe(-7);
    expect(customersWord(1)).toBe('1 customer');
  });

  it('keeps a buyer with a record apart from a typed name that is the same', () => {
    const known = debt('a');
    const typed = debt('b', { customer_id: undefined, buyer_name: ' test buyer late ' });
    expect(salesOf(LATE, [known, typed]).map((s) => s.id)).toEqual(['a']);
    expect(salesOf({ key: 'n:test buyer late', name: 'Test Buyer Late' }, [known, typed]).map((s) => s.id)).toEqual(['b']);
  });

  it('counts a buyer once, by their first due debt, in the mock as on the server', () => {
    const got = creditBuyersOf([debt('a'), debt('b', { due_date: daysBefore(today, -20), balance_minor: 5_000 }), debt('c', { customer_id: undefined, buyer_name: 'Test Typed', due_date: undefined })], () => true, { offset: 0, today });
    expect(got.all).toMatchObject({ buyers: 2, sales: 3, owed_minor: 85_000 });
    expect(got.late).toMatchObject({ buyers: 1, owed_minor: 45_000 });
    expect(got.late_minor).toBe(40_000);
    expect(got.later?.buyers).toBe(1);
    expect([got.late_minor, got.soon_minor, got.later_minor]).toEqual([40_000, 0, 45_000]);
  });

  it('shows a customer found by one sale with everything they owe, in the mock as on the server (review of #1524)', () => {
    const debts = [debt('a'), debt('b', { due_date: daysBefore(today, -20), balance_minor: 5_000 }), debt('c', { customer_id: undefined, buyer_name: 'Test Typed' })];
    const got = creditBuyersOf(debts, (s) => s.sale_no === 'S-b', { offset: 0, today });
    expect(got.items).toHaveLength(1);
    expect(got.items?.[0]).toMatchObject({ sales_count: 2, owed_minor: 45_000, late_minor: 40_000 });
    expect(got.all).toMatchObject({ buyers: 1, sales: 2, owed_minor: 45_000 });
  });
});
