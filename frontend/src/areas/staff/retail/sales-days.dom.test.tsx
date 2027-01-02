// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, type Sale, type SalesQuery, type SalesSummary, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { presetRange } from '../../../app/ui/PeriodPicker';
import { StaffContext } from '../context';
import { keep, readKept } from './remembered';
import { DEFAULT_CHAIN, chainUser, readChain, writeChain, type ChainLevel } from './sales-chain-state';
import { dayName, figureLabel, figureNote, usualDays } from './sales-days-state';

// All sales, day by day (issue #1509): this week first, the total the server summed as the one big amount, a chip for each way of
// paying with its count, today's sales as rows and the earlier days as rows that open. The levels stay one tap away in Group by, and
// what a person chose last is what the page opens on. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });
// A Thursday, so this week, this month and yesterday are different days whenever the test runs.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-22T09:00:00Z') });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
const listSales = vi.fn<(q: SalesQuery) => Promise<{ items: Sale[]; next_cursor?: string }>>();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { salesSummary: (q: SalesSummaryQuery) => summary(q), listSales: (q: SalesQuery) => listSales(q), getSale: async () => null, listProducts: async () => [] },
  };
});

const { AllSales } = await import('./sales');

const me = mockMe('admin');
const user = chainUser(me);
const shopA = me.branches?.[0]?.id ?? '';
const shopB = me.branches?.[1]?.id ?? '';
const today = businessToday();
const yesterday = daysBefore(today, 1);
const none = { count: 0, total_minor: 0 };
const methods = { cash: none, mobile_money: none, bank: none, credit: none };
const group = (key: string, count: number, total: number, over: Partial<SalesSummaryGroup> = {}): SalesSummaryGroup =>
  ({ key, label: key, sales_count: count, total_minor: total, profit_minor: total / 10, voided_count: 0, by_method: methods, ...over });

const LEVELS: Record<string, SalesSummaryGroup[]> = {
  method: [group('cash', 4, 60_000), group('mobile_money', 2, 30_000), group('bank', 0, 0), group('credit', 1, 10_000)],
  day: [group(today, 5, 70_000), group(yesterday, 2, 30_000)],
  seller: [group('u1', 5, 70_000, { label: 'Test Seller One' }), group('u2', 2, 30_000, { label: 'Test Seller Two' })],
  branch: [group(shopA, 4, 80_000, { label: 'Test Shop One' }), group(shopB, 3, 20_000, { label: 'Test Shop Two' })],
  year: [group('2026', 7, 100_000)],
};
const answer = async (q: SalesSummaryQuery): Promise<SalesSummary> => ({ group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] });
const sale = (n: number, over: Partial<Sale> = {}): Sale => ({
  id: `s${n}`, sale_no: `S-${n}`, branch_id: shopA, sale_date: today, created_at: `${today}T09:00:00Z`, payment_method: 'cash', status: 'completed', buyer_name: `Test Buyer ${n}`,
  seller_name: 'Test Seller One', total_minor: 1000 * n, profit_minor: 100 * n, paid_minor: 1000 * n, balance_minor: 0,
  lines: [{ id: `l${n}`, line_no: 1, product_id: 'p1', description: `Test Product ${n}`, qty: '1', unit_price_minor: 1000 * n, line_total_minor: 1000 * n }], ...over,
});

function show(branch: string = shopA, who = me) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: who, branch }}><AllSales /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const figure = () => waitFor(() => {
  const found = document.querySelector('.key-figure');
  if (!found) throw new Error('No big amount yet');
  return found as HTMLElement;
});
const asked = (level: string) => summary.mock.calls.map(([q]) => q).filter((q) => q.level === level);
const rowOf = (name: RegExp) => screen.findByRole('button', { name });

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  summary.mockImplementation(answer);
  listSales.mockImplementation(async () => ({ items: [1, 2, 3, 4, 5].map((n) => sale(n)) }));
});
afterEach(() => {
  cleanup();
  summary.mockReset();
  listSales.mockReset();
});

describe('All sales day by day (issue #1509)', () => {
  it('opens on this week with the total the server summed, today\'s sales, and yesterday as a row that opens', async () => {
    show();
    expect((await figure()).textContent).toContain('Sold this week');
    expect((await figure()).textContent).toContain('UGX 100,000');
    expect((await figure()).textContent).toContain('7 sales');
    expect(asked('method')[0]).toMatchObject({ from: presetRange('week', today).from, to: today, branchId: shopA });

    const first = await rowOf(/^Test Product 1 /);
    expect(first.textContent).toContain('for Test Buyer 1');
    expect(first.textContent).toContain('Test Seller One');
    expect(listSales).toHaveBeenCalledWith(expect.objectContaining({ from: today, to: today }));

    fireEvent.click(await rowOf(new RegExp(`^${dayName(yesterday, today)} `)));
    await waitFor(() => expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ from: yesterday, to: yesterday })));
    expect((await figure()).textContent).toContain('Sold yesterday');
    expect(new URLSearchParams(window.location.search).get('day')).toBe(yesterday);
    // Back is one step: the week again.
    window.history.back();
    await waitFor(async () => expect((await figure()).textContent).toContain('Sold this week'));
  });

  it('has a chip for each way of paying that has sales, with its count, and one narrows the total and the list', async () => {
    show();
    const chips = within(await screen.findByRole('radiogroup', { name: 'How it was paid' }));
    await waitFor(() => expect(chips.getAllByRole('radio').map((b) => b.textContent)).toEqual(['All 7', 'Cash 4', 'MoMo 2', 'Credit 1']));
    fireEvent.click(chips.getByRole('radio', { name: /^Cash/ }));
    await waitFor(async () => expect((await figure()).textContent).toContain('UGX 60,000'));
    expect((await figure()).textContent).toContain('Sold this week by cash');
    await waitFor(() => expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ paymentMethod: 'cash' })));
    // The other chips keep their own counts.
    expect(chips.getAllByRole('radio').map((b) => b.textContent)).toEqual(['All 7', 'Cash 4', 'MoMo 2', 'Credit 1']);
  });

  it('says under Cash what the Cash book line counts and this list does not (issue #1877)', async () => {
    show();
    const chips = within(await screen.findByRole('radiogroup', { name: 'How it was paid' }));
    expect(screen.queryByTestId('sales-cash-note')).toBeNull();
    fireEvent.click(await chips.findByRole('radio', { name: /^Cash/ }));
    expect((await screen.findByTestId('sales-cash-note')).textContent).toContain('Payments on credit sales and delivery fees taken in cash are not in this list');
  });

  it('shows a long day as its newest ten and a row that opens the rest, never a part read as the day\'s total', async () => {
    listSales.mockImplementation(async () => ({ items: Array.from({ length: 14 }, (_, i) => sale(i + 1)), next_cursor: 'more' }));
    summary.mockImplementation(async (q) => ({ ...(await answer(q)), items: q.level === 'day' ? [group(today, 40, 900_000), group(yesterday, 2, 30_000)] : (LEVELS[q.level] ?? []) }));
    show();
    await rowOf(/^Test Product 10 /);
    expect(screen.queryByRole('button', { name: /^Test Product 11 / })).toBeNull();
    fireEvent.click(await rowOf(/^See all 40 sales/));
    expect(await rowOf(/^Test Product 14 /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
  });

  it('puts how it was paid, who sold and which shop beside the list, and a shop there narrows the page', async () => {
    show(ALL_BRANCHES);
    const shops = await screen.findByRole('list', { name: 'Which shop' });
    expect(within(await screen.findByRole('list', { name: 'Who sold' })).getByText('Test Seller Two')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'How it was paid' })).getByText('Mobile money')).toBeTruthy();
    fireEvent.click(within(shops).getAllByRole('button')[0] as HTMLElement);
    await waitFor(() => expect(asked('method').at(-1)).toMatchObject({ branchId: shopA }));
    expect(await screen.findByText(/^Only: /)).toBeTruthy();
  });

  it('shows the profit in place of the amount under Profit, and offers it to nobody who may not see it', async () => {
    show();
    fireEvent.click(await screen.findByRole('radio', { name: 'Profit' }));
    await waitFor(async () => expect((await figure()).textContent).toContain('UGX 10,000'));
    expect((await rowOf(/^Test Product 5 /)).textContent).toContain('UGX 500');
    cleanup();
    window.history.replaceState(null, '', '/');
    summary.mockClear();
    const seller = mockMe('sales');
    show(seller.branches?.[0]?.id ?? '', seller);
    const row = await rowOf(/^Test Product 5 /);
    expect(screen.queryByRole('radio', { name: 'Profit' })).toBeNull();
    // Nor are the other sellers named, or asked for.
    expect(row.textContent).not.toContain('Test Seller One');
    expect(asked('seller')).toHaveLength(0);
    expect(screen.queryByText('Who sold')).toBeNull();
  });

  it('says so in plain words when there were no sales, and offers every day', async () => {
    summary.mockImplementation(async (q) => ({ ...(await answer(q)), items: [] }));
    show();
    expect(await screen.findByText('No sales in these days. A sale shows here once it is recorded with Sell.')).toBeTruthy();
    expect((await figure()).textContent).toContain('UGX 0');
    // Nothing to choose, to group or to see the profit of (review of #1524): only the days and the filter stay.
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Group by/ })).toBeNull());
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Profit' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Days: / })).toBeTruthy();
    // The steps count every day, so they stay one tap away on a morning before the first sale (review 2 of #1880).
    expect(screen.getByRole('button', { name: /^By (shop|year): / })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See every day' }));
    await waitFor(() => expect(asked('method').at(-1)?.from).toBeUndefined());
  });

  it('keeps the ways of paying when the one chosen is what found nothing', async () => {
    window.history.replaceState(null, '', '/?paid=bank');
    summary.mockImplementation(async (q) => ({ ...(await answer(q)), items: q.paymentMethod || q.level === 'day' ? [] : (LEVELS[q.level] ?? []) }));
    show();
    expect(await screen.findByText('No sales were paid this way in these days.')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /^All/ }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('paid')).toBeFalsy());
    expect(await screen.findByRole('button', { name: /^By (shop|year):/ })).toBeTruthy();
  });

  it('keeps what there is to choose while the other days load after days with nothing sold', async () => {
    summary.mockImplementation(async (q) => (q.from ? { ...(await answer(q)), items: [] } : new Promise<never>(() => {})));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'See every day' }));
    expect(await screen.findByRole('button', { name: /^By (shop|year):/ })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'How it was paid' })).toBeTruthy();
  });

  it('offers to take off the item or the search that found nothing', async () => {
    window.history.replaceState(null, '', '/?item=zzz&product=p9');
    summary.mockImplementation(async (q) => ({ ...(await answer(q)), items: q.productId || q.buyer ? [] : (LEVELS[q.level] ?? []) }));
    show();
    expect(await screen.findByText('No sales with this filter in these days.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filter' }));
    expect(await rowOf(/^Test Product 1 /)).toBeTruthy();
    cleanup();
    window.history.replaceState(null, '', '/?buyer=nobody');
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear search' }));
    expect(await rowOf(/^Test Product 1 /)).toBeTruthy();
  });

  it('says a failure and tries again, with no amount in the meantime', async () => {
    summary.mockRejectedValue(new Error('The server is busy.'));
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('The server is busy.');
    expect(document.querySelector('.key-figure')).toBeNull();
    summary.mockImplementation(answer);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await figure()).textContent).toContain('UGX 100,000');
  });
});

describe('a person who saved their own order of levels (issue #1614, ADR-228 amendment)', () => {
  const OWN: ChainLevel[] = ['branch', 'year', 'month', 'seller', 'day', 'category', 'item'];

  // Issue #1873: a saved order opens nothing by itself any more; everybody starts on the days until they tap By shop.
  it('opens on the day view though an order was saved, with By shop in the place of Day by day', async () => {
    writeChain(user, 'all', ['year', 'month', 'seller', 'day', 'category', 'item']);
    show();
    expect((await figure()).textContent).toContain('Sold this week');
    expect(await screen.findByRole('button', { name: /^By (shop|year):/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Group by/ })).toBeNull();
    expect(new URLSearchParams(window.location.search).get('by')).toBeNull();
  });

  it('opens a two-shop owner on All and the shops after one tap on By shop', async () => {
    writeChain(user, 'all', OWN);
    show(ALL_BRANCHES);
    await figure();
    fireEvent.click(screen.getByRole('button', { name: /^By shop:/ }));
    expect(await rowOf(/^Test Shop One /)).toBeTruthy();
    expect(asked('branch').find((q) => q.chain !== undefined)?.chain).toEqual(OWN);
  });

  it('keeps the day view for a person who last tapped By day, saved order or not', async () => {
    writeChain(user, 'all', OWN);
    keep(user, 'sales.by', 'days');
    show();
    expect((await figure()).textContent).toContain('Sold this week');
    expect(screen.getByRole('button', { name: /^By shop:/ })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('by')).toBeNull();
  });

  it('keeps the tap on By day made on the steps for the next visit', async () => {
    keep(user, 'sales.by', 'levels');
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^By day:/ }));
    expect((await figure()).textContent).toContain('Sold this week');
    expect(readKept(user, 'sales.by')).toBe('days');
    cleanup();
    window.history.replaceState(null, '', '/');
    show();
    expect((await figure()).textContent).toContain('Sold this week');
  });

  it('opens a person with no saved order on the day view, with the #1060 order behind Group by', async () => {
    expect(readChain(user, 'all')).toEqual(OWN);
    expect([...DEFAULT_CHAIN]).toEqual(OWN);
    show();
    expect((await figure()).textContent).toContain('Sold this week');
  });
});

describe('what All sales opens on (issue #1509)', () => {
  it('goes to the steps with one tap on By shop, on every day, and opens on them next time (issue #1873)', async () => {
    show();
    await figure();
    fireEvent.click(screen.getByRole('button', { name: /^By shop:/ }));
    expect(await screen.findByRole('button', { name: /^By day:/ })).toBeTruthy();
    // The steps are asked for over every day: no first day.
    await waitFor(() => expect(summary.mock.calls.some(([q]) => q.chain !== undefined && !q.from)).toBe(true));
    expect(readKept(user, 'sales.by')).toBe('levels');
    cleanup();
    window.history.replaceState(null, '', '/');
    show();
    // And back to the days with one tap in the same place.
    fireEvent.click(await screen.findByRole('button', { name: /^By day:/ }));
    expect((await figure()).textContent).toContain('Sold this week');
    expect(readKept(user, 'sales.by')).toBe('days');
  });

  it('opens on the choice of days taken last', async () => {
    keep(user, 'sales.days', 'This month');
    show();
    expect((await figure()).textContent).toContain('Sold this month');
    expect(asked('method')[0]).toMatchObject({ from: presetRange('month', today).from, to: today });
  });

  // Issues #1868 and #1873: the steps start on every day, their years and months the choice of days; none is kept on the phone.
  it('opens the steps on every day, whatever days the day view keeps', async () => {
    keep(user, 'sales.by', 'levels');
    keep(user, 'sales.days', 'This week');
    show();
    await screen.findByRole('button', { name: /^By day:/ });
    await waitFor(() => expect(summary).toHaveBeenCalled());
    expect(summary.mock.calls[0]?.[0]?.from).toBeFalsy();
    expect(screen.queryByRole('button', { name: /^Days: / })).toBeNull();
  });

  it('goes on to the new day in This week, tapped or remembered, when the page is left open overnight (second review of #1524)', async () => {
    const tomorrow = daysBefore(today, -1);
    const overnight = async () => {
      vi.setSystemTime(new Date('2026-10-23T09:00:00Z'));
      summary.mockClear();
      // Any choice draws the page again: the new day's sales are in it.
      fireEvent.click(await screen.findByRole('radio', { name: /^Cash/ }));
      await waitFor(() => expect(asked('day').at(-1) ?? asked('method').at(-1)).toMatchObject({ from: presetRange('week', today).from, to: tomorrow }));
      vi.setSystemTime(new Date('2026-10-22T09:00:00Z'));
    };
    try {
      keep(user, 'sales.days', 'This month');
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'Days: This month' }));
      fireEvent.click(await screen.findByRole('button', { name: /^This week/ }));
      await screen.findByRole('button', { name: 'Days: This week' });
      await overnight();
      cleanup();
      window.history.replaceState(null, '', '/');
      show();
      await figure();
      await overnight();
    } finally {
      vi.setSystemTime(new Date('2026-10-22T09:00:00Z'));
    }
  });

  it('counts a search in the opened day alone, as its list does (review of #1524)', async () => {
    window.history.replaceState(null, '', `/?day=${yesterday}&buyer=test`);
    show();
    await figure();
    const searched = () => summary.mock.calls.map(([q]) => q).filter((q) => q.buyer === 'test' && q.level !== 'branch');
    await waitFor(() => expect(searched().length).toBeGreaterThan(1));
    expect(searched().filter((q) => q.from !== yesterday || q.to !== yesterday)).toEqual([]);
  });

  it('opens a link into the levels on the level it names, and a link to a day on that day', async () => {
    window.history.replaceState(null, '', `/?drill=${encodeURIComponent(JSON.stringify([['year:2026', '2026']]))}`);
    show();
    expect(await screen.findByRole('navigation', { name: 'Where you are' })).toBeTruthy();
    expect(document.querySelector('.key-figure')).toBeNull();
    cleanup();
    window.history.replaceState(null, '', `/?day=${yesterday}`);
    show();
    expect((await figure()).textContent).toContain('Sold yesterday');
  });
});

// Issue #1630: on a Monday This week is today alone. The days button said the choice that was tapped and the big amount said Today.
describe('two choices that are the same days', () => {
  it.each([
    ['a Monday', '2026-10-19', 'This week'],
    ['the first day of a month', '2026-10-01', 'This month'],
  ])('says the one tapped in the big amount as in the days button, on %s', async (_, day, choice) => {
    vi.setSystemTime(new Date(`${day}T09:00:00Z`));
    try {
      window.history.replaceState(null, '', `/?days=${day}~`);
      show();
      expect((await figure()).textContent).toContain('Sold today');
      fireEvent.click(screen.getByRole('button', { name: 'Days: Today' }));
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${choice}`) }));
      await screen.findByRole('button', { name: `Days: ${choice}` });
      await waitFor(async () => expect((await figure()).textContent).toContain(`Sold ${choice.toLowerCase()}`));
    } finally {
      vi.setSystemTime(new Date('2026-10-22T09:00:00Z'));
    }
  });
});

describe('the words of a day and of the total', () => {
  it('names the days near today, and says no year in this one', () => {
    expect(dayName('2026-12-24', '2026-12-24')).toBe('Today, 24 Dec');
    expect(dayName('2026-12-23', '2026-12-24')).toBe('Yesterday, 23 Dec');
    expect(dayName('2026-12-22', '2026-12-24')).toBe('Tuesday 22 Dec');
  });

  // Issue #1832: with its year and the whole weekday a day of last year broke over two lines on a phone.
  it('says the year of a day of another one, with the short weekday, and none for yesterday', () => {
    expect(dayName('2026-12-30', '2027-01-02')).toBe('Wed 30 Dec 2026');
    expect(dayName('2026-12-31', '2027-01-01')).toBe('Yesterday, 31 Dec');
    expect(dayName('2027-01-01', '2027-01-03')).toBe('Friday 1 Jan');
  });

  it('says what the amount is, and of how many sales', () => {
    const week = { from: usualDays(today).from, to: today };
    expect(figureLabel({ ...week, day: '', method: 'mobile_money', profit: false })).toBe('Sold this week by mobile money');
    expect(figureLabel({ ...week, day: today, method: '', profit: true })).toBe('Profit today');
    expect(figureNote(1, '', today)).toMatch(/^1 sale, every day/i);
  });

  it('says the choice of days that was tapped where two are the same days, and Today without a tap (#1630)', () => {
    const label = (from: string, to: string, picked?: string) => figureLabel({ from, to, picked, day: '', method: '', profit: false });
    const on = (day: string, check: () => void) => {
      vi.setSystemTime(new Date(`${day}T09:00:00Z`));
      try { check(); } finally { vi.setSystemTime(new Date('2026-10-22T09:00:00Z')); }
    };
    on('2026-10-19', () => {
      const monday = '2026-10-19';
      expect(label(monday, monday)).toBe('Sold today');
      expect(label(monday, monday, 'Today')).toBe('Sold today');
      expect(label(monday, monday, 'This week')).toBe('Sold this week');
      // A choice tapped earlier that is not the days on screen now (Back) is not said.
      expect(label(monday, monday, 'This month')).toBe('Sold today');
      expect(label('2026-10-18', '2026-10-18', 'This week')).toBe('Sold yesterday');
    });
    on('2026-10-01', () => {
      const first = '2026-10-01';
      expect(label(first, first)).toBe('Sold today');
      expect(label(first, first, 'Today')).toBe('Sold today');
      expect(label(first, first, 'This month')).toBe('Sold this month');
    });
    // On a Sunday This week is the last 7 days.
    on('2026-10-25', () => {
      expect(label('2026-10-19', '2026-10-25', 'Last 7 days')).toBe('Sold in the last 7 days');
      expect(label('2026-10-19', '2026-10-25')).toBe('Sold this week');
    });
  });
});
