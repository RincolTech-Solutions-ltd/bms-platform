// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFilters, salesByLevels, shutFilters, stepsInOrder } from '../../../test-utils/sales-levels';
import { businessToday, type Sale, type SalesSummary, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// All sales opens a sale at its own address (issue #933, ticket 1, rule 2 of docs/ui/ux-rules.md): /staff/retail/sales/<id>,
// so the address is the record and can be shared. Back to the list finds the same groups open and the same search typed,
// once. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      salesSummary: (q: SalesSummaryQuery) => summary(q),
      listSales: async () => ({ items: [sale] }),
      getSale: async () => sale,
      listProducts: async () => [],
    },
  };
});

const { AllSales, openedFromAllSales } = await import('./sales');
const { SalePageView, useCloseSale } = await import('./sale-page');

const me = mockMe('admin');
const SALE = '5eed0000-0000-4000-8000-000000000933';
/** A fixture checked against the API type `T` (an object literal passed here gets the excess property check). */
const as = <T,>(value: T): T => value;
const sale = as<Sale>({
  id: SALE, sale_no: 'S-900933', branch_id: me.branches?.[0]?.id, sale_date: '2026-10-19', payment_method: 'cash', status: 'completed',
  buyer_name: 'Test Buyer One', total_minor: 3000, paid_minor: 3000, balance_minor: 0, historical: false,
});
const group = (key: string, label: string, over: Partial<SalesSummaryGroup> = {}) =>
  as<SalesSummaryGroup>({ key, label, sales_count: 1, total_minor: 3000, voided_count: 0, ...over });
const LEVELS: Record<string, SalesSummaryGroup[]> = {
  branch: [group('b1', 'Test Branch Gayaza')],
  year: [group('2026', '2026', { period: '2026', from: '2026-01-01', to: '2026-12-31' })],
  month: [group('2026-10', '2026-10', { period: '2026-10', from: '2026-10-01', to: '2026-10-31' })],
  seller: [group('u1', 'Test Seller One')],
  day: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19' })],
};

function show(router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/sales'] }) })) {
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
          <AllSales />
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return router;
}

const head = (name: RegExp) => screen.findByRole('button', { name });
const trail = async () => within(await screen.findByRole('navigation', { name: 'Where you are' })).getAllByRole('listitem').map((li) => li.textContent);
/** The buyer search, in the Filter sheet of All sales (issue #1509). */
async function buyerBox(): Promise<HTMLInputElement> {
  if (!screen.queryByRole('dialog', { name: 'Filter' })) await openFilters();
  return screen.getByLabelText('Buyer, phone or sale number') as HTMLInputElement;
}

beforeEach(() => {
  localStorage.clear();
  salesByLevels(me);
  // Issue #1019: this test is about the sale page's own address and Back behaviour, not the category breakdown, so
  // the chain stops at day (the levels this fixture actually mocks); day is then the last level, and choosing it
  // opens straight onto the sales (the same shape the old "Show the sales of this day" button used to reach).
  // On the steps the order is for the visit, in the address (issues #1868, #1873).
  window.history.replaceState(null, '', '/staff/retail/sales');
  stepsInOrder(['branch', 'year', 'month', 'seller', 'day']);
  summary.mockImplementation(async (q) => {
    const chain = q.chain ?? [q.level];
    const next = chain[chain.indexOf(q.level) + 1];
    return as<SalesSummary>({ group_by: q.level, levels: chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] });
  });
});
afterEach(() => {
  cleanup();
  summary.mockReset();
});

async function openTheDay() {
  fireEvent.click(await head(/^Test Branch Gayaza /));
  fireEvent.click(await head(/^2026 /));
  fireEvent.click(await head(/^October 2026 /));
  fireEvent.click(await head(/^Test Seller One /));
  fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
}

/** The sale page as its route draws it, with its own way back. */
function SalePage() {
  return <SalePageView saleId={SALE} onClose={useCloseSale(SALE)} />;
}

/** Draws the sale page on `router`, presses See all sales, and lets the router read where that went, as RouterProvider does. */
async function back(router: ReturnType<typeof show>) {
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}><SalePage /></StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'See all sales' }));
  await router.load();
  cleanup();
}

describe('a sale opened from All sales', () => {
  it('goes to the sale\'s own address, and Back finds the same groups open and the same search', async () => {
    const router = show();
    fireEvent.change(await buyerBox(), { target: { value: 'Test' } });
    await shutFilters();
    await openTheDay();
    const before = await trail();
    const listIndex = router.state.location.state.__TSR_index;
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale of .* to Test Buyer One$/ }));
    // A press of See all sales before the move settles still goes Back: the sale page's index is known at once.
    expect(openedFromAllSales(SALE, { __TSR_index: listIndex + 1 })).toBe(true);
    expect(openedFromAllSales(SALE, { __TSR_index: listIndex + 2 })).toBe(false);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/staff/retail/sales/${SALE}`));
    expect(router.state.location.search).toEqual({});
    // The sale page's own way back is Back, since the sale was opened from the list.
    await waitFor(() => expect(openedFromAllSales(SALE, router.state.location.state)).toBe(true));

    // The sale page, with its own way back, See all sales, on the same history.
    cleanup();
    await back(router);
    expect(router.state.location.pathname).toBe('/staff/retail/sales');
    show(router);
    expect(await trail()).toEqual(before);
    expect((await buyerBox()).value).toBe('Test');
  });

  it('keeps nothing past midnight: Back the next business day starts fresh', async () => {
    const router = show();
    fireEvent.change(await buyerBox(), { target: { value: 'Test' } });
    await shutFilters();
    await openTheDay();
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale of / }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/staff/retail/sales/${SALE}`));
    cleanup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    try {
      await back(router);
      show(router);
      expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
      expect((await buyerBox()).value).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the empty period open-ended over midnight: the new day\'s sales, no "Up to", an explicit period unchanged (issue #1079)', async () => {
    window.history.replaceState(null, '', '/staff/retail/sales');
    const opened = businessToday();
    show();
    await head(/^Test Branch Gayaza /);
    expect(summary.mock.lastCall?.[0].to).toBe(opened);
    expect(new URLSearchParams(window.location.search).get('days')).toBeNull();
    // A period chosen, one step on; then midnight passes with the list still open.
    window.history.pushState(null, '', `/staff/retail/sales?days=${encodeURIComponent('2026-10-01~2026-10-31')}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-01', to: '2026-10-31' })));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    try {
      const next = businessToday();
      expect(next).not.toBe(opened);
      // Back to the step with no period: every day up to the new business day, and no filter words nobody chose.
      window.history.back();
      await waitFor(() => expect(summary.mock.lastCall?.[0].from).toBeFalsy());
      expect(summary.mock.lastCall?.[0].to).toBe(next);
      expect(screen.queryByText(/^Showing: /)).toBeNull();
      // Forward to the explicit period: as it was chosen.
      window.history.forward();
      await waitFor(() => expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-01', to: '2026-10-31' })));
    } finally {
      vi.useRealTimers();
      window.history.replaceState(null, '', '/');
    }
  });

  it('starts fresh when All sales is reached any other way, such as from the menu after the sale', async () => {
    const router = show();
    fireEvent.change(await buyerBox(), { target: { value: 'Test' } });
    await shutFilters();
    await openTheDay();
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale of / }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/staff/retail/sales/${SALE}`));
    cleanup();
    // Home, then All sales from the menu: a new history entry, not the one the list was left on.
    await router.navigate({ to: '/staff' });
    await router.navigate({ to: '/staff/retail/sales' });
    show(router);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    expect((await buyerBox()).value).toBe('');
    expect(openedFromAllSales(SALE, router.state.location.state)).toBe(false);
  });

  // JUSTIFICATION-A3: one new test case for the one new guard (review of f889154: place not remembered after a handback).
  it('remembers a place chosen after a handback, not the handback\'s own day (review of f889154)', async () => {
    const router = show();
    await openTheDay();
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale of / }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/staff/retail/sales/${SALE}`));
    cleanup();
    await back(router);
    show(router);
    // Handed back to the same day (issue #933); the very next choice made here is this screen's own again, so it
    // should start persisting from here on, same as a fresh visit's would.
    fireEvent.click(await screen.findByRole('button', { name: 'All' }));
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    cleanup();
    // A plain reopen, no further handback: lands at the top just chosen, never snapping back to the handback's own day.
    show();
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  // Review of 01ace95: a filter the sale page kept fills the list when the address names none (See all sales opening anew);
  // set back to its empty value there it stays empty, never jumping back to the kept one when the address next changes.
  it('keeps All, Group by amount off and Any way of paying once chosen after a handback, never the kept filter again (issue #1075)', async () => {
    stepsInOrder(['year', 'month', 'seller', 'day']);
    const router = show();
    const rail = async () => within(await screen.findByRole('group', { name: 'Shops' }));
    fireEvent.click((await rail()).getAllByRole('button').find((b) => /^Test Branch/.test(b.getAttribute('aria-label') ?? '')) as HTMLElement);
    await openFilters();
    fireEvent.click(screen.getByLabelText('Group by amount'));
    await shutFilters();
    await openFilters();
    fireEvent.change(screen.getByLabelText('Paid by'), { target: { value: 'cash' } });
    await shutFilters();
    await openTheDay2();
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale of .* to Test Buyer One$/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/staff/retail/sales/${SALE}`));
    cleanup();
    await back(router);
    // All sales opened anew, its address naming no filter: what the sale page kept fills it (the order of the visit stays).
    window.history.replaceState(null, '', '/staff/retail/sales?order=year.month.seller.day');
    show(router);
    const chosen = async () => (await rail()).getAllByRole('button').find((b) => b.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label') ?? '';
    expect(await chosen()).toMatch(/^Test Branch/);
    await openFilters();
    expect((screen.getByLabelText('Group by amount') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Paid by') as HTMLSelectElement).value).toBe('cash');
    await shutFilters();

    fireEvent.click((await rail()).getAllByRole('button').find((b) => /^All/.test(b.getAttribute('aria-label') ?? '')) as HTMLElement);
    await openFilters();
    fireEvent.click(screen.getByLabelText('Group by amount'));
    await shutFilters();
    await openFilters();
    fireEvent.change(screen.getByLabelText('Paid by'), { target: { value: '' } });
    await shutFilters();
    // Another change of the address (a level opened) reads every filter again: each stays empty.
    fireEvent.click(await head(/^2026 /));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('drill')).not.toBeNull());
    expect(await chosen()).toMatch(/^All/);
    await openFilters();
    expect((screen.getByLabelText('Group by amount') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Paid by') as HTMLSelectElement).value).toBe('');
  });
});

/** Opens the day without the shop level (the shop is the rail's then). */
async function openTheDay2() {
  fireEvent.click(await head(/^2026 /));
  fireEvent.click(await head(/^October 2026 /));
  fireEvent.click(await head(/^Test Seller One /));
  fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
}
