// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, type Sale, type SalesQuery, type SalesSummary, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { presetRange } from '../../../app/ui/PeriodPicker';
import { StaffContext } from '../context';
import { readKept } from './remembered';
import { chainUser } from './sales-chain-state';
import { openFilters, shutFilters } from '../../../test-utils/sales-levels';

// All sales, All items (issue #1616): one row per item across every sale of the days chosen, with its quantity, amount and profit,
// under the same shop, days, way of paying and salesperson as the day by day view. The big amount is the one the day by day view
// shows for the same filters, and the rows the server sent add up to it. The choice is in the address and never kept, so what the
// page opens on (ADR-228, and the saved order of levels of #1614) is not changed by it. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });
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
const none = { count: 0, total_minor: 0 };
const methods = { cash: none, mobile_money: none, bank: none, credit: none };
const group = (key: string, count: number, total: number, profit: number | undefined, over: Partial<SalesSummaryGroup> = {}): SalesSummaryGroup =>
  ({ key, label: key, sales_count: count, total_minor: total, profit_minor: profit, voided_count: 0, by_method: methods, ...over });

// Seven sales: 100,000 taken, 10,000 profit. The three items' lines make the same 100,000 and 10,000.
const LEVELS: Record<string, SalesSummaryGroup[]> = {
  method: [group('cash', 4, 60_000, 6_000), group('mobile_money', 2, 30_000, 3_000), group('bank', 0, 0, 0), group('credit', 1, 10_000, 1_000)],
  day: [group(today, 5, 70_000, 7_000), group(daysBefore(today, 1), 2, 30_000, 3_000)],
  seller: [group('u1', 5, 70_000, 7_000, { label: 'Test Seller One' }), group('u2', 2, 30_000, 3_000, { label: 'Test Seller Two' })],
  branch: [group(shopA, 4, 80_000, 8_000, { label: 'Test Shop One' }), group(shopB, 3, 20_000, 2_000, { label: 'Test Shop Two' })],
  year: [group('2026', 7, 100_000, 10_000)],
  item: [
    group('p1', 5, 55_000, 6_500, { label: 'Test Item One', quantity: '11.000' }),
    group('p2', 3, 35_000, 2_500, { label: 'Test Item Two', quantity: '7.000' }),
    group('p3', 2, 10_000, 1_000, { label: 'Test Item Three', quantity: '2.500' }),
  ],
};
const answer = async (q: SalesSummaryQuery): Promise<SalesSummary> => ({ group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] });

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
const rows = async () => within(await screen.findByRole('list', { name: 'All items' })).getAllByRole('listitem');
/** The amounts on the right of the item rows, as numbers. */
const rowAmounts = async () => (await rows()).map((r) => Number((r.querySelector('.list-row-amount')?.textContent ?? '').replace(/[^0-9]/g, '')));
const figureAmount = async () => Number(((await figure()).querySelector('.key-figure-value')?.textContent ?? '').replace(/[^0-9]/g, ''));
/** All items, behind Filter with the other ways to group (issue #1873). */
const pickAllItems = async () => {
  await openFilters();
  fireEvent.click(await screen.findByRole('button', { name: /^Group by: / }));
  fireEvent.click(await screen.findByRole('button', { name: 'All items' }));
  const done = screen.queryByRole('button', { name: 'Show the sales' });
  if (done) fireEvent.click(done);
};

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  summary.mockImplementation(answer);
  listSales.mockImplementation(async () => ({ items: [] }));
});
afterEach(() => {
  cleanup();
  summary.mockReset();
  listSales.mockReset();
});

describe('All items on All sales (issue #1616)', () => {
  it('is a choice of Group by: one row per item with its quantity, amount and profit, for the same days and shop', async () => {
    show();
    const dayTotal = await figureAmount();
    await pickAllItems();
    expect(await screen.findByRole('list', { name: 'All items' })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('by')).toBe('items');
    const list = await rows();
    expect(list.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Test Item One'), expect.stringContaining('Test Item Two'), expect.stringContaining('Test Item Three'),
    ]);
    expect(list[0]?.textContent).toContain('11 sold, profit UGX 6,500');
    expect(list[0]?.textContent).toContain('UGX 55,000');
    expect(list[2]?.textContent).toContain('2.5 sold');
    // The items are asked for alone (no chain, no level), on the days and shop the day view had, with no item chosen.
    expect(asked('item').at(-1)).toMatchObject({ level: 'item', from: presetRange('week', today).from, to: today, branchId: shopA });
    expect(asked('item').at(-1)?.chain).toBeUndefined();
    // Issue #1873: the button where Day by day stood brings the days back.
    expect(screen.getByRole('button', { name: /^By day:/ })).toBeTruthy();
    // The same big amount as day by day, and the rows add up to it.
    expect(await figureAmount()).toBe(dayTotal);
    expect((await figure()).textContent).toContain('Sold this week');
    expect((await rowAmounts()).reduce((a, b) => a + b, 0)).toBe(dayTotal);
  });

  // Issue #1638, as day by day since #1630: on a Monday This week is today alone, and the big amount says the choice that was tapped.
  it('says the choice of days that was tapped, where two are the same days', async () => {
    vi.setSystemTime(new Date('2026-10-19T09:00:00Z'));
    try {
      window.history.replaceState(null, '', '/?days=2026-10-19~');
      show();
      await pickAllItems();
      await rows();
      expect((await figure()).textContent).toContain('Sold today');
      fireEvent.click(screen.getByRole('button', { name: 'Days: Today' }));
      fireEvent.click(await screen.findByRole('button', { name: /^This week/ }));
      await screen.findByRole('button', { name: 'Days: This week' });
      await waitFor(async () => expect((await figure()).textContent).toContain('Sold this week'));
      await rows();
    } finally {
      vi.setSystemTime(new Date('2026-10-22T09:00:00Z'));
    }
  });

  it('adds up to the profit too, in the Profit view', async () => {
    window.history.replaceState(null, '', '/?by=items&view=profit');
    show();
    await screen.findByRole('list', { name: 'All items' });
    await waitFor(async () => expect((await figure()).textContent).toContain('Profit this week'));
    expect(await figureAmount()).toBe(10_000);
    expect((await rowAmounts()).reduce((a, b) => a + b, 0)).toBe(10_000);
    expect((await rows())[0]?.textContent).toContain('11 sold for UGX 55,000');
  });

  it('honours the salesperson and the way of paying, in the items and in the total alike', async () => {
    window.history.replaceState(null, '', '/?by=items&seller=u2&paid=cash');
    show();
    await screen.findByRole('list', { name: 'All items' });
    expect(asked('item').at(-1)).toMatchObject({ sellerId: 'u2', paymentMethod: 'cash' });
    expect(asked('method').at(-1)).toMatchObject({ sellerId: 'u2', paymentMethod: 'cash' });
    expect(await screen.findByText(/^Showing: .*Sold by Test Seller Two/)).toBeTruthy();
  });

  it('offers who sold in Filters, and the day by day view reads the same salesperson', async () => {
    show();
    await pickAllItems();
    await screen.findByRole('list', { name: 'All items' });
    await openFilters();
    fireEvent.click(await screen.findByRole('button', { name: 'Salesperson: Anyone' }));
    const people = await screen.findByRole('dialog', { name: 'Salesperson' });
    await waitFor(() => expect([...people.querySelectorAll('.pick-row')].map((b) => b.textContent)).toEqual(['Anyone', 'Test Seller One', 'Test Seller Two']));
    expect(within(people).getByRole('button', { name: 'Anyone' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(people).getByRole('button', { name: 'Test Seller One' }));
    await waitFor(() => expect(asked('item').at(-1)).toMatchObject({ sellerId: 'u1' }));
    expect(new URLSearchParams(window.location.search).get('seller')).toBe('u1');
    await shutFilters();
    fireEvent.click(await screen.findByRole('button', { name: /^By day:/ }));
    await waitFor(() => expect(asked('day').at(-1)).toMatchObject({ sellerId: 'u1' }));
    await waitFor(() => expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ sellerId: 'u1' })));
  });

  it('takes no item filter: every item is a row, so the rows and the big amount stay one sum (review of #1617)', async () => {
    window.history.replaceState(null, '', '/?by=items&product=p2');
    show();
    await screen.findByRole('list', { name: 'All items' });
    expect(asked('item').at(-1)?.productId).toBeFalsy();
    expect(asked('method').at(-1)?.productId).toBeFalsy();
    expect(screen.queryByText(/^Showing: /)).toBeNull();
    await openFilters();
    expect(document.getElementById('sales-item-search')).toBeNull();
    await shutFilters();
    // Day by day takes the item chosen again: it is still in the address.
    fireEvent.click(await screen.findByRole('button', { name: /^By day:/ }));
    await waitFor(() => expect(asked('day').at(-1)).toMatchObject({ productId: 'p2' }));
  });

  it('ignores a salesperson in a link opened by someone who sees only their own sales (review of #1617)', async () => {
    window.history.replaceState(null, '', '/?by=items&seller=u2');
    show(shopA, mockMe('sales'));
    await screen.findByRole('list', { name: 'All items' });
    expect(asked('item').at(-1)?.sellerId).toBeUndefined();
    expect(asked('method').at(-1)?.sellerId).toBeUndefined();
    expect(asked('seller')).toEqual([]);
    expect(screen.queryByText(/Sold by/)).toBeNull();
    await openFilters();
    expect(screen.queryByRole('button', { name: /^Salesperson: / })).toBeNull();
  });

  it('narrows the levels to the salesperson chosen, at every level (review of #1617)', async () => {
    window.history.replaceState(null, '', '/?by=levels&seller=u1');
    show();
    await waitFor(() => expect(asked('year').at(-1)).toMatchObject({ sellerId: 'u1' }));
    expect(await screen.findByText(/^Showing: Sold by Test Seller One/)).toBeTruthy();
  });

  it('narrows to one shop from Which shop, with All branches at the top', async () => {
    window.history.replaceState(null, '', '/?by=items');
    show(ALL_BRANCHES);
    const shops = await screen.findByRole('list', { name: 'Which shop' });
    fireEvent.click(within(shops).getAllByRole('button')[1] as HTMLElement);
    await waitFor(() => expect(asked('item').at(-1)).toMatchObject({ branchId: shopB }));
    await waitFor(() => expect(asked('method').at(-1)).toMatchObject({ branchId: shopB }));
    expect(await screen.findByText(/^Showing: /)).toBeTruthy();
  });

  it('shows the next items on request, never a total of the rows loaded so far', async () => {
    summary.mockImplementation(async (q) => (q.level === 'item' && !q.offset ? { ...(await answer(q)), has_more: true, next_offset: 50 } : q.level === 'item' ? { ...(await answer(q)), items: [group('p4', 1, 1_000, 100, { label: 'Test Item Four', quantity: '1' })] } : answer(q)));
    window.history.replaceState(null, '', '/?by=items');
    show();
    await screen.findByRole('list', { name: 'All items' });
    fireEvent.click(await screen.findByRole('button', { name: 'Show more items' }));
    expect(await screen.findByText('Test Item Four')).toBeTruthy();
    expect(asked('item').at(-1)).toMatchObject({ offset: 50 });
    expect(await figureAmount()).toBe(100_000);
  });

  // Issue #1817: two of the seven sales had something at the price list; the lines make the same 100,000 and 10,000.
  describe('sold at retail and at a price list (issue #1817)', () => {
    const LIST = '00000000-0000-4000-8000-0000000000aa';
    const split = [group('retail', 6, 65_000, 8_000, { label: 'Retail' }), group(LIST, 2, 35_000, 2_000, { label: 'Wholesale' })];
    const withLists = (soldAs = split) => summary.mockImplementation(async (q) => ({
      ...(await answer(q)), available_levels: ['branch', 'day', 'method', 'sold_as', 'item'],
      items: q.level === 'sold_as' ? soldAs : q.soldAs === LIST ? (LEVELS[q.level] ?? []).slice(0, 1) : (LEVELS[q.level] ?? []),
    }));

    it('shows a row for each that add up to the big amount, and a tap leaves the items sold that way', async () => {
      withLists();
      window.history.replaceState(null, '', '/?by=items');
      show();
      const list = await screen.findByRole('list', { name: 'Sold as' });
      const both = within(list).getAllByRole('button');
      expect(both.map((b) => b.textContent)).toEqual([expect.stringMatching(/Retail.*6 sales, profit UGX 8,000.*UGX 65,000/), expect.stringMatching(/Wholesale.*2 sales, profit UGX 2,000.*UGX 35,000/)]);
      expect(65_000 + 35_000).toBe(await figureAmount());
      fireEvent.click(both[1] as HTMLElement);
      await waitFor(() => expect(asked('item').at(-1)).toMatchObject({ soldAs: LIST }));
      await waitFor(() => expect(asked('method').at(-1)).toMatchObject({ soldAs: LIST }));
      expect(new URLSearchParams(window.location.search).get('sold')).toBe(LIST);
      await waitFor(async () => expect((await figure()).textContent).toContain('Wholesale, sold this week'));
      expect(within(screen.getByRole('navigation', { name: 'Where you are' })).getByText('Wholesale')).toBeTruthy();
      await waitFor(async () => expect((await rows()).length).toBe(1));
      expect(screen.queryByRole('list', { name: 'Sold as' })).toBeNull();
      // The way back to every item.
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Where you are' })).getByRole('button', { name: 'All' }));
      await screen.findByRole('list', { name: 'Sold as' });
      expect(asked('item').at(-1)?.soldAs).toBeUndefined();
    });

    it.each(['items', 'days'])('says that a sale with both kinds counts in both rows, only where the numbers come to more than the total (issue #1821), by %s', async (by) => {
      const both = 'A sale with both kinds counts in both rows.';
      withLists();
      window.history.replaceState(null, '', `/?by=${by}`);
      show();
      await screen.findByRole('list', { name: 'Sold as' });
      expect(screen.getByText(both)).toBeTruthy();
      cleanup();
      withLists([{ ...split[0]!, sales_count: 5 }, split[1]!]);
      show();
      await screen.findByRole('list', { name: 'Sold as' });
      expect(screen.queryByText(both)).toBeNull();
    });

    it('opens from day by day on the day that was open, and Group by shows every item again', async () => {
      withLists();
      window.history.replaceState(null, '', `/?day=${daysBefore(today, 1)}`);
      show();
      const list = await screen.findByRole('list', { name: 'Sold as' });
      fireEvent.click(within(list).getByRole('button', { name: /^Wholesale/ }));
      const day = daysBefore(today, 1);
      await waitFor(() => expect(asked('item').at(-1)).toMatchObject({ soldAs: LIST, from: day, to: day }));
      expect(new URLSearchParams(window.location.search).get('day')).toBeFalsy();
      await pickAllItems();
      // Every item again, and it stays so once the menu has taken its own step off.
      await screen.findByRole('list', { name: 'Sold as' });
      await new Promise((done) => setTimeout(done, 100));
      expect(new URLSearchParams(window.location.search).get('sold')).toBeFalsy();
      expect(new URLSearchParams(window.location.search).get('by')).toBe('items');
      expect(asked('item').at(-1)?.soldAs).toBeUndefined();
      expect(asked('item').at(-1)).toMatchObject({ from: day, to: day });
    });

    it('has no split on the days of one item: they count whole sales, its lines do not add up to them (review of #1819)', async () => {
      withLists();
      window.history.replaceState(null, '', '/?item=Test&product=p1');
      show();
      await figure();
      await waitFor(() => expect(asked('method').at(-1)).toMatchObject({ productId: 'p1' }));
      await screen.findByRole('list', { name: 'How it was paid' });
      expect(screen.queryByText('Sold as')).toBeNull();
      expect(asked('sold_as')).toEqual([]);
    });

    it('keeps the split under the way of paying and the salesperson, asked with the filters of the big amount', async () => {
      withLists();
      window.history.replaceState(null, '', '/?paid=cash&seller=u2');
      show();
      await screen.findByRole('list', { name: 'Sold as' });
      expect(asked('sold_as').at(-1)).toMatchObject({ paymentMethod: 'cash', sellerId: 'u2' });
      expect(asked('method').at(-1)).toMatchObject({ sellerId: 'u2' });
    });

    it('leads with the profit of each in the Profit view, and shows none that the server did not send', async () => {
      withLists();
      window.history.replaceState(null, '', '/?by=items&view=profit');
      show();
      await waitFor(() => expect(screen.getByRole('list', { name: 'Sold as' }).textContent).toMatch(/Wholesale.*2 sales for UGX 35,000.*UGX 2,000/));
      cleanup();
      withLists(split.map(({ profit_minor: _, ...g }) => g));
      window.history.replaceState(null, '', '/?by=items');
      show(shopA, mockMe('sales'));
      expect((await screen.findByRole('list', { name: 'Sold as' })).textContent).not.toMatch(/profit/i);
    });

    it('leaves the page as it was where nothing was sold at a price list', async () => {
      // The business has lists, and the one sale at a list in these days was deleted.
      withLists([group('retail', 7, 100_000, 10_000, { label: 'Retail' }), group(LIST, 0, 0, 0, { label: 'Wholesale', voided_count: 1 })]);
      window.history.replaceState(null, '', '/?by=items');
      show();
      await rows();
      await waitFor(() => expect(asked('sold_as').length).toBeGreaterThan(0));
      expect(screen.queryByText('Sold as')).toBeNull();
      cleanup();
      // A business that never made a list is not even asked for the split.
      summary.mockReset();
      summary.mockImplementation(answer);
      show();
      await rows();
      expect(asked('sold_as')).toEqual([]);
      expect(screen.queryByText('Sold as')).toBeNull();
    });
  });

  it('says so when nothing was sold, with a way to every day', async () => {
    summary.mockImplementation(async (q) => ({ ...(await answer(q)), items: q.level === 'item' ? [] : (LEVELS[q.level] ?? []) }));
    window.history.replaceState(null, '', '/?by=items');
    show();
    expect(await screen.findByText('No items sold in these days.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See every day' }));
    await waitFor(() => expect(asked('item').at(-1)?.from).toBeUndefined());
  });

  it('is never kept: the next visit opens as before', async () => {
    show();
    await figure();
    await pickAllItems();
    await screen.findByRole('list', { name: 'All items' });
    expect(readKept(user, 'sales.by')).toBeNull();
    cleanup();
    window.history.replaceState(null, '', '/');
    show();
    expect((await figure()).textContent).toContain('Sold this week');
    expect(screen.queryByRole('list', { name: 'All items' })).toBeNull();
    expect(screen.getByRole('button', { name: /^By shop:/ })).toBeTruthy();
  });

  it('goes to the levels from Group by, as day by day does', async () => {
    window.history.replaceState(null, '', '/?by=items');
    show();
    await screen.findByRole('list', { name: 'All items' });
    await openFilters();
    fireEvent.click(await screen.findByRole('button', { name: 'Group by: All items' }));
    fireEvent.click(await screen.findByRole('button', { name: /^By year/ }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('by')).toBe('levels'));
    expect(screen.queryByRole('list', { name: 'All items' })).toBeNull();
  });
});
