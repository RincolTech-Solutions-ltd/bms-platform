// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFilters, salesByLevels, shutFilters } from '../../../test-utils/sales-levels';
import type { SalesSummary, SalesSummaryGroup, SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// The margin of every row of All sales in the Profit view (issue #1252, ADR-190): the profit stays the row's amount, and
// under it, beside the sale count, "28% of sales" as text with a thin neutral meter that has its own label; the best and the
// lowest margin among the rows tagged in words; a Sort control for profit or margin; a hyphen and no meter where there were
// no sales; at every level of the drill-down. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { salesSummary: (q: SalesSummaryQuery) => summary(q), listSales: async () => ({ items: [] }), getSale: vi.fn(), listProducts: async () => [] },
  };
});

const { AllSales } = await import('./sales');

const me = mockMe('admin');
const none = { count: 0, total_minor: 0 };
const group = (key: string, label: string, total: number, profit: number, count: number, over: Partial<SalesSummaryGroup> = {}): SalesSummaryGroup => ({
  key, label, sales_count: count, total_minor: total, profit_minor: profit, voided_count: 0,
  by_method: { cash: { count, total_minor: total }, mobile_money: none, bank: none, credit: none }, ...over,
});

// Gayaza 28%, Wampewo 50% (the best), Kasangati 10% (the lowest), and a shop with no sales. By profit: Gayaza, Wampewo,
// Kasangati, then the empty shop; by margin: Wampewo, Gayaza, Kasangati, then the empty shop.
const SHOPS = [
  group('b1', 'Test Branch Gayaza', 10_000, 2_800, 4),
  group('b2', 'Test Branch Wampewo', 4_000, 2_000, 2),
  group('b3', 'Test Branch Kasangati', 8_000, 800, 3),
  group('b4', 'Test Branch Empty', 0, 0, 0),
];
// Months whose profit order (Mar 3,000, Jan 1,000, Feb 500) is not their date order (newest first: Mar, Feb, Jan).
const MONTHS = [
  group('2026-03', '2026-03', 6_000, 3_000, 2, { period: '2026-03', from: '2026-03-01', to: '2026-03-31' }),
  group('2026-02', '2026-02', 1_000, 500, 1, { period: '2026-02', from: '2026-02-01', to: '2026-02-28' }),
  group('2026-01', '2026-01', 5_000, 1_000, 1, { period: '2026-01', from: '2026-01-01', to: '2026-01-31' }),
];
// Paid by in its fixed order, whose profit order would be Bank, Mobile money, Cash.
const METHODS = [
  group('cash', 'Cash', 1_000, 100, 1),
  group('mobile_money', 'Mobile money', 2_000, 400, 1),
  group('bank', 'Bank', 3_000, 900, 1),
];
const LEVELS: Record<string, SalesSummaryGroup[]> = {
  branch: SHOPS,
  month: MONTHS,
  method: METHODS,
  year: [
    group('2026', '2026', 9_000, 3_600, 3, { period: '2026', from: '2026-01-01', to: '2026-12-31' }),
    group('2025', '2025', 1_000, 600, 1, { period: '2025', from: '2025-01-01', to: '2025-12-31' }),
  ],
};
const answer = async (q: SalesSummaryQuery): Promise<SalesSummary> => {
  const chain = q.chain ?? [q.level];
  const next = chain[chain.indexOf(q.level) + 1];
  return { group_by: q.level, levels: chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] };
};

function show() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <AllSales />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** A row of the level list by the start of its name (never the breadcrumb's root button). */
const row = (name: RegExp) => waitFor(() => {
  const found = screen.getAllByRole('button', { name }).find((b) => b.classList.contains('list-row'));
  if (!found) throw new Error(`No row ${String(name)}`);
  return found;
});
/** The Profit view, behind Filter on the steps (issue #1861). */
async function pickProfit() {
  await openFilters();
  fireEvent.click(await screen.findByRole('radio', { name: 'Profit' }));
  await shutFilters();
}
/** The order of the steps for this visit, in the address (issue #1868); what a phone kept is not read on the steps (issue #1873). */
const inOrder = (levels: string) => window.history.replaceState(null, '', `/?order=${levels}`);
const titles = () => [...document.querySelectorAll('.rt-drill-list .list-row-title')].map((t) => t.textContent);

beforeEach(() => {
  localStorage.clear();
  salesByLevels(me);
  window.history.replaceState(null, '', '/');
  summary.mockImplementation(answer);
});
afterEach(() => {
  cleanup();
  summary.mockReset();
});

describe('the margin on every profit row', () => {
  it('keeps the profit as the amount and says the margin beside the count, with a labelled meter', async () => {
    show();
    await pickProfit();
    await waitFor(async () => expect((await row(/^Test Branch Gayaza /)).querySelector('.list-row-amount')?.textContent).toBe('UGX 2,800'));
    const gayaza = await row(/^Test Branch Gayaza /);
    // On the steps a row has no count (issue #1861); the margin stays in the profit view.
    expect(gayaza.querySelector('.list-row-meta')?.textContent).toBe('28% of sales');
    // The percent is real text, and the meter only repeats it, with its own label and value.
    expect(within(gayaza).getByText('28% of sales')).toBeTruthy();
    const meter = within(gayaza).getByRole('meter', { name: 'Margin 28% of sales' });
    expect(meter.getAttribute('aria-valuenow')).toBe('28');
    expect(meter.getAttribute('aria-valuemin')).toBe('0');
    expect(meter.getAttribute('aria-valuemax')).toBe('100');
    expect(meter.querySelector('.rt-margin-fill')?.getAttribute('width')).toBe('28');
    expect(gayaza.querySelectorAll('.list-row-amount')).toHaveLength(1);
  });

  it('tags the best and the lowest margin in words, and no other row', async () => {
    show();
    await pickProfit();
    const wampewo = await row(/^Test Branch Wampewo /);
    await waitFor(() => expect(wampewo.querySelector('.rt-margin-tag')?.textContent).toBe('best margin'));
    expect(wampewo.querySelector('.list-row-meta')?.textContent).toBe('50% of sales, best margin');
    expect((await row(/^Test Branch Kasangati /)).querySelector('.rt-margin-tag')?.textContent).toBe('lowest');
    expect((await row(/^Test Branch Gayaza /)).querySelector('.rt-margin-tag')).toBeNull();
    expect((await row(/^Test Branch Empty /)).querySelector('.rt-margin-tag')).toBeNull();
    expect(document.querySelectorAll('.rt-margin-tag')).toHaveLength(2);
  });

  it('shows a hyphen and no meter where there were no sales', async () => {
    show();
    await pickProfit();
    const empty = await row(/^Test Branch Empty /);
    await waitFor(() => expect(empty.querySelector('.rt-margin')?.textContent).toBe('-'));
    expect(within(empty).queryByRole('meter')).toBeNull();
    expect(empty.textContent).toContain('no sales, so no margin');
    expect(empty.textContent).not.toContain('NaN');
    expect(empty.textContent).not.toContain('Infinity');
  });

  it('sorts the rows by profit, or by margin when asked, with All still first', async () => {
    show();
    await pickProfit();
    await openFilters();
    const byProfit = await screen.findByRole('radio', { name: 'Sort by profit' });
    expect(byProfit.getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(titles()).toEqual(['All', 'Test Branch Gayaza', 'Test Branch Wampewo', 'Test Branch Kasangati', 'Test Branch Empty']));
    fireEvent.click(screen.getByRole('radio', { name: 'Sort by margin' }));
    await waitFor(() => expect(titles()).toEqual(['All', 'Test Branch Wampewo', 'Test Branch Gayaza', 'Test Branch Kasangati', 'Test Branch Empty']));
    // The choice is in the address, a view switch of its own.
    expect(new URLSearchParams(window.location.search).get('sort')).toBe('margin');
  });

  it('says nothing of margin, and offers no Sort, in the Cash view', async () => {
    show();
    const gayaza = await row(/^Test Branch Gayaza /);
    // The money taken is the amount, and no margin line stands under it (on the steps a row has no count, issue #1861).
    expect(gayaza.querySelector('.list-row-amount')?.textContent).toBe('UGX 10,000');
    expect(document.querySelector('.rt-margin')).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
    await openFilters();
    expect(screen.queryByRole('radio', { name: 'Sort by margin' })).toBeNull();
  });

  it('carries the margin, the tags and the sort down to the next level', async () => {
    show();
    await pickProfit();
    fireEvent.click(await row(/^Test Branch Gayaza /));
    const year = await row(/^2026 /);
    await waitFor(() => expect(year.querySelector('.rt-margin')?.textContent).toBe('40% of sales'));
    expect(within(year).getByRole('meter', { name: 'Margin 40% of sales' })).toBeTruthy();
    expect(year.querySelector('.rt-margin-tag')?.textContent).toBe('lowest');
    expect((await row(/^2025 /)).querySelector('.rt-margin-tag')?.textContent).toBe('best margin');
    // All, the sum of the level, says its own margin and takes no tag.
    const all = await row(/^All /);
    expect(all.querySelector('.rt-margin')?.textContent).toBe('28% of sales');
    expect(all.querySelector('.rt-margin-tag')).toBeNull();
    expect(titles()).toEqual(['All', '2026', '2025']);
    await openFilters();
    fireEvent.click(screen.getByRole('radio', { name: 'Sort by margin' }));
    await waitFor(() => expect(titles()).toEqual(['All', '2025', '2026']));
  });

  it('keeps the months newest first under the default Sort by profit, though their profit order differs', async () => {
    inOrder('month.day');
    show();
    await pickProfit();
    await openFilters();
    expect((await screen.findByRole('radio', { name: 'Sort by profit' })).getAttribute('aria-checked')).toBe('true');
    await shutFilters();
    await waitFor(async () => expect((await row(/^March 2026 /)).querySelector('.rt-margin')?.textContent).toBe('50% of sales'));
    const months = () => titles().filter((t) => t !== 'All');
    expect(months()).toEqual(['March 2026', 'February 2026', 'January 2026']);
  });

  it('keeps Paid by in its fixed order under the default Sort by profit', async () => {
    inOrder('method.day');
    show();
    await pickProfit();
    await waitFor(async () => expect((await row(/^Bank /)).querySelector('.rt-margin')?.textContent).toBe('30% of sales'));
    expect(titles().filter((t) => t !== 'All')).toEqual(['Cash', 'Mobile money', 'Bank']);
  });
});
