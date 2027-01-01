// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFilters, salesByLevels, shutFilters } from '../../../test-utils/sales-levels';
import type { SalesSummary, SalesSummaryQuery } from '../../../api/retail';
import type { SalesAnalysis, SalesAnalysisQuery } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { DaysOrSteps, chosenUnder, railEntries, reportShops, shopsWithFigures, type ShopFigures } from './shop-rail';

// The shop list and the Cash or Profit switch of All sales and Sales analysis (issue #975), as the owner's old app had them: "All"
// and one entry per shop with that shop's total, a tap on a shop narrows the report to it, and the switch changes which figure
// leads. The figures are the ones the reports already read. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
const analysis = vi.fn<(q: SalesAnalysisQuery) => Promise<SalesAnalysis>>();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { salesSummary: (q: SalesSummaryQuery) => summary(q), listSales: async () => ({ items: [] }), getSale: async () => null, listProducts: async () => [] },
  };
});
vi.mock('../../../api/retail-analytics', async (original) => {
  const real = await original<typeof import('../../../api/retail-analytics')>();
  return { ...real, retailAnalytics: { ...real.retailAnalytics, salesAnalysis: (q: SalesAnalysisQuery) => analysis(q) } };
});

const { AllSales } = await import('./sales');
const { SalesAnalysisPage } = await import('./sales-analysis');

const admin = mockMe('admin');
const [A = '', B = ''] = (admin.branches ?? []).map((b) => b.id ?? '');

/** Shop A sold 125,000 with 40,000 profit, shop B 75,000 with 15,000 profit; one shop alone answers its own figures. */
const shopGroups = [
  { key: A, label: 'Test Branch A', sales_count: 5, total_minor: 125_000, profit_minor: 40_000, voided_count: 0 },
  { key: B, label: 'Test Branch B', sales_count: 3, total_minor: 75_000, profit_minor: 15_000, voided_count: 0 },
];
const answer = async (q: SalesSummaryQuery): Promise<SalesSummary> => {
  const one = shopGroups.find((g) => g.key === q.branchId);
  const items = q.level === 'branch'
    ? (q.branchId ? shopGroups.filter((g) => g.key === q.branchId) : shopGroups)
    : [{ key: '2026', label: '2026', period: '2026', from: '2026-01-01', to: '2026-12-31', sales_count: one?.sales_count ?? 8, total_minor: one?.total_minor ?? 200_000, profit_minor: one?.profit_minor ?? 55_000, voided_count: 0 }];
  return { group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false, items };
};

const row = (id: string, label: string, sales: number, profit: number) => ({ id, label, qty: '1.000', sales_minor: sales, sale_count: 1, gross_profit_minor: profit, margin_bp: Math.round((profit * 10_000) / sales) });
const analysed = (q: SalesAnalysisQuery): SalesAnalysis => {
  const shops = [row(A, 'Test Branch A', 125_000, 40_000), row(B, 'Test Branch B', 75_000, 15_000)].filter((r) => !q.branchId || r.id === q.branchId);
  const sales = shops.reduce((s, r) => s + r.sales_minor, 0);
  const profit = shops.reduce((s, r) => s + r.gross_profit_minor, 0);
  return {
    from: q.from, to: q.to, currency: 'UGX', group: 'day', top: 10, profit_visible: true,
    totals: { sales_minor: sales, sale_count: shops.length, qty: '2.000', gross_profit_minor: profit, margin_bp: Math.round((profit * 10_000) / sales) },
    series: [], by_branch: shops, by_category: [], by_product: [row('p1', 'Test Item 01', sales, profit)], top_by_quantity: [], by_seller: [], slow_days: 30,
  };
};

function show(node: React.ReactElement, me = admin, branch: string = ALL_BRANCHES) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const rail = () => screen.findByRole('group', { name: 'Shops' });

/**
 * The steps with the shop taken out of their order, for this visit (issue #1868: the order is in the address; what a phone kept is not read
 * on the steps, issue #1873): the shop list stands beside the years.
 */
const byYear = () => window.history.replaceState(null, '', '/?order=year');

/** Cash or Profit, behind Filter on the steps (issue #1861). */
async function pickView(name: 'Cash' | 'Profit') {
  await openFilters();
  fireEvent.click(await screen.findByRole('radio', { name }));
  await shutFilters();
}

beforeEach(() => {
  localStorage.clear();
  salesByLevels(admin);
  // The shop chosen is in the address (issue #1075); jsdom keeps the address between tests, so each starts on All.
  window.history.replaceState(null, '', '/');
  summary.mockImplementation(answer);
  analysis.mockImplementation(async (q) => analysed(q));
});
afterEach(() => {
  cleanup();
  summary.mockReset();
  analysis.mockReset();
});

describe('the shop list figures (issue #975)', () => {
  const shops: ShopFigures[] = [
    { id: 'a', name: 'Test Shop One', salesMinor: 125_000, profitMinor: 40_000 },
    { id: 'b', name: 'Test Shop Two', salesMinor: 75_000, profitMinor: 15_000 },
  ];

  it('puts All first with the sum of the shops, in the cash and the profit view', () => {
    expect(railEntries(shops, 'cash')).toEqual([
      { id: null, name: 'All', minor: 200_000 },
      { id: 'a', name: 'Test Shop One', minor: 125_000 },
      { id: 'b', name: 'Test Shop Two', minor: 75_000 },
    ]);
    expect(railEntries(shops, 'profit').map((e) => e.minor)).toEqual([55_000, 40_000, 15_000]);
  });

  it('never sums a part of the profit as the whole', () => {
    const part: ShopFigures[] = [shops[0] as ShopFigures, { ...(shops[1] as ShopFigures), profitMinor: undefined }];
    expect(railEntries(part, 'profit').map((e) => e.minor)).toEqual([undefined, 40_000, undefined]);
  });

  it('lists every shop the person reads, a shop with no sale at nothing', () => {
    const found = new Map([['a', { salesMinor: 125_000, profitMinor: 40_000 }]]);
    const branches = [{ id: 'a', name: 'Test Shop One' }, { id: 'b', name: 'Test Shop Two' }];
    expect(shopsWithFigures(branches, found, true)).toEqual([
      { id: 'a', name: 'Test Shop One', salesMinor: 125_000, profitMinor: 40_000 },
      { id: 'b', name: 'Test Shop Two', salesMinor: 0, profitMinor: 0 },
    ]);
    expect(shopsWithFigures(branches, new Map(), false)[1]?.profitMinor).toBeUndefined();
  });

  it('lists only the shops the report reads, and a store only when it sold (review of #979)', () => {
    const scoped = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.sale.read': { all_branches: false, branch_ids: [A] } } };
    expect(reportShops(scoped, ['retail.sale.read'], new Map()).map((b) => b.id)).toEqual([A]);
    // A branch where one of the report's permissions is missing is left out too.
    const noAllSellers = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.sale.all_sellers': { all_branches: false, branch_ids: [B] } } };
    expect(reportShops(noAllSellers, ['retail.sale.read', 'retail.sale.all_sellers'], new Map()).map((b) => b.id)).toEqual([B]);
    const withStore = { ...admin, branches: (admin.branches ?? []).map((b) => (b.id === B ? { ...b, sells_goods: false } : b)) };
    expect(reportShops(withStore, ['retail.sale.read'], new Map()).map((b) => b.id)).toEqual([A]);
    expect(reportShops(withStore, ['retail.sale.read'], new Map([[B, {}]])).map((b) => b.id)).toEqual([A, B]);
  });

  it('adds a shop the server has sales for that the session does not list (a closed shop), under its own name', () => {
    const found = new Map([['a', { salesMinor: 1_000 }], ['gone', { name: 'Test Closed Shop', salesMinor: 500 }]]);
    const shops = shopsWithFigures([{ id: 'a', name: 'Test Shop One' }], found, false);
    expect(shops.map((x) => [x.name, x.salesMinor])).toEqual([['Test Shop One', 1_000], ['Test Closed Shop', 500]]);
    expect(railEntries(shops, 'cash')[0]?.minor).toBe(1_500);
  });

  it('starts on All again after a change of branch at the top', () => {
    expect(chosenUnder({ key: 'all', id: 'a' }, 'all')).toBe('a');
    expect(chosenUnder({ key: 'all', id: 'a' }, 'b')).toBeNull();
  });
});

describe('All sales with the shop list (issue #975)', () => {
  it('lists All and each shop with its total, and a tap on a shop shows only that shop', async () => {
    byYear();
    show(<AllSales />);
    const shops = await rail();
    expect((await within(shops).findByRole('button', { name: 'All, sales UGX 200,000' })).getAttribute('aria-pressed')).toBe('true');
    const a = within(shops).getByRole('button', { name: 'Test Branch A (BR1), sales UGX 125,000' });
    expect(within(shops).getByRole('button', { name: 'Test Branch B (BR2), sales UGX 75,000' })).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'branch', branchId: undefined }));

    fireEvent.click(a);
    expect(a.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', branchId: A })));
    expect((await screen.findByRole('button', { name: /^2026 / })).textContent).toContain('UGX 125,000');
    // The shop list keeps every shop's figures while one shop is shown.
    expect(within(shops).getByRole('button', { name: 'Test Branch B (BR2), sales UGX 75,000' })).toBeTruthy();
  });

  it('keeps the shop chosen in the address, one history step that Back undoes, and a reload keeps it (issue #1075)', async () => {
    byYear();
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/retail/sales?order=year');
    show(<AllSales />);
    const shops = await rail();
    fireEvent.click(await within(shops).findByRole('button', { name: 'Test Branch A (BR1), sales UGX 125,000' }));
    expect(new URLSearchParams(window.location.search).get('shop')).toBe(`${ALL_BRANCHES}|${A}`);
    cleanup();
    show(<AllSales />);
    expect((await within(await rail()).findByRole('button', { name: 'Test Branch A (BR1), sales UGX 125,000' })).getAttribute('aria-pressed')).toBe('true');
    window.history.back();
    await waitFor(async () => expect((await within(await rail()).findByRole('button', { name: 'All, sales UGX 200,000' })).getAttribute('aria-pressed')).toBe('true'));
    expect(new URLSearchParams(window.location.search).get('shop')).toBeNull();
  });

  it('switches to profit: the shop totals and the groups lead with the profit', async () => {
    byYear();
    show(<AllSales />);
    const shops = await rail();
    await within(shops).findByRole('button', { name: 'All, sales UGX 200,000' });
    await pickView('Profit');
    expect(await within(shops).findByRole('button', { name: 'All, profit UGX 55,000' })).toBeTruthy();
    expect(within(shops).getByRole('button', { name: 'Test Branch A (BR1), profit UGX 40,000' })).toBeTruthy();
    const year = await screen.findByRole('button', { name: /^2026 / });
    // One amount per row (issue #1060): the profit in the profit view, the money taken no longer beside it.
    expect(year.querySelector('.list-row-amount')?.textContent).toBe('UGX 55,000');
    expect(year.querySelectorAll('.list-row-amount')).toHaveLength(1);
    expect(year.textContent).not.toContain('UGX 200,000');
  });

  // On the steps the shops are counted whichever is chosen at the top, for whoever may see more than one (issue #1861); a person who reads one
  // shop has no shop list.
  it('shows no shop list to someone who reads one shop, and no switch to someone who may not see profit', async () => {
    byYear();
    const oneShop = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.sale.read': { all_branches: false, branch_ids: [A] } } };
    show(<AllSales />, oneShop, A);
    await screen.findByRole('button', { name: /^2026 / });
    expect(screen.queryByRole('group', { name: 'Shops' })).toBeNull();
    cleanup();
    show(<AllSales />, { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.profit.read') });
    await rail();
    await openFilters();
    await screen.findByRole('dialog', { name: 'Filter' });
    expect(screen.queryByRole('radio', { name: 'Profit' })).toBeNull();
  });
});

describe('All sales shop list, scope and pages (review of #979)', () => {
  it('lists only the shops a scoped person reads, never another at UGX 0', async () => {
    byYear();
    const scoped = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.sale.read': { all_branches: false, branch_ids: [A] } } };
    summary.mockImplementation(async (q) => ({ ...(await answer(q)), items: q.level === 'branch' ? shopGroups.slice(0, 1) : (await answer(q)).items }));
    show(<AllSales />, scoped);
    const shops = await rail();
    await within(shops).findByRole('button', { name: 'Test Branch A (BR1), sales UGX 125,000' });
    expect(within(shops).queryByRole('button', { name: /^Test Branch B/ })).toBeNull();
    expect(within(shops).getByRole('button', { name: 'All, sales UGX 125,000' })).toBeTruthy();
  });

  it('reads every page of the shop level, so a shop on a later page is counted', async () => {
    byYear();
    summary.mockImplementation(async (q) => {
      if (q.level !== 'branch') return answer(q);
      const page = q.offset ? shopGroups.slice(1) : shopGroups.slice(0, 1);
      return { group_by: 'branch', levels: ['branch'], currency: 'UGX', has_more: !q.offset, ...(q.offset ? {} : { next_offset: 1 }), items: page };
    });
    show(<AllSales />);
    const shops = await rail();
    expect(await within(shops).findByRole('button', { name: 'Test Branch B (BR2), sales UGX 75,000' })).toBeTruthy();
    expect(within(shops).getByRole('button', { name: 'All, sales UGX 200,000' })).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'branch', offset: 1 }));
  });
});

describe('All sales shop totals while loading or failed (review of #979)', () => {
  it('says Loading, never UGX 0, until the shop totals arrive', async () => {
    byYear();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    summary.mockImplementation(async (q) => { if (q.level === 'branch') await held; return answer(q); });
    show(<AllSales />);
    const shops = await rail();
    expect(within(shops).getByRole('button', { name: 'All, sales loading' })).toBeTruthy();
    expect(within(shops).queryByText('UGX 0')).toBeNull();
    release();
    expect(await within(shops).findByRole('button', { name: 'All, sales UGX 200,000' })).toBeTruthy();
  });

  it('stops at a page that fails and shows no partial total', async () => {
    byYear();
    summary.mockImplementation(async (q) => {
      if (q.level !== 'branch') return answer(q);
      if (q.offset) throw new Error('Test failure on the second page');
      return { group_by: 'branch', levels: ['branch'], currency: 'UGX', has_more: true, next_offset: 1, items: shopGroups.slice(0, 1) };
    });
    show(<AllSales />);
    const shops = await rail();
    expect(await within(shops).findByRole('button', { name: 'All, sales not shown' })).toBeTruthy();
    expect(await screen.findByText('The shop totals could not be loaded. Refresh to try again.')).toBeTruthy();
    const pages = summary.mock.calls.filter(([q]) => q.level === 'branch' && q.offset === 1).length;
    await new Promise((r) => setTimeout(r, 200));
    expect(summary.mock.calls.filter(([q]) => q.level === 'branch' && q.offset === 1).length, 'no loop of requests').toBe(pages);
  });
});

describe('Sales analysis with the shop list (issue #975)', () => {
  it('keeps the Rows to show number on the By branch table while the shop list has every shop', async () => {
    analysis.mockImplementation(async (q) => ({ ...analysed(q), top: 1 }));
    show(<SalesAnalysisPage />);
    const shops = await rail();
    await within(shops).findByRole('button', { name: 'Test Branch B (BR2), profit UGX 15,000' });
    const table = (await screen.findByRole('columnheader', { name: 'Branch' })).closest('table') as HTMLElement;
    expect(within(table).getAllByRole('row')).toHaveLength(2);
  });

  it('lists only the shops a scoped person reads, and never asks for another (review of #979)', async () => {
    const scoped = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.sale.all_sellers': { all_branches: false, branch_ids: [A] } } };
    analysis.mockImplementation(async (q) => analysed({ ...q, branchId: q.branchId ?? A }));
    show(<SalesAnalysisPage />, scoped);
    const shops = await rail();
    expect(await within(shops).findByRole('button', { name: 'Test Branch A (BR1), profit UGX 40,000' })).toBeTruthy();
    expect(within(shops).queryByRole('button', { name: /^Test Branch B/ })).toBeNull();
    expect(analysis).not.toHaveBeenCalledWith(expect.objectContaining({ branchId: B }));
  });

  it('lists each shop from the whole report, asks for one shop on a tap, and keeps profit to the profit view', async () => {
    show(<SalesAnalysisPage />);
    const shops = await rail();
    // Profit first, as before the switch; Cash hides the profit columns.
    expect(await within(shops).findByRole('button', { name: 'All, profit UGX 55,000' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Sales' }));
    expect(await within(shops).findByRole('button', { name: 'All, sales UGX 200,000' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Profit' })).toBeNull();

    fireEvent.click(within(shops).getByRole('button', { name: 'Test Branch B (BR2), sales UGX 75,000' }));
    await waitFor(() => expect(analysis).toHaveBeenCalledWith(expect.objectContaining({ branchId: B })));
    await waitFor(() => expect(screen.queryByText('Test Branch A')).toBeNull());

    fireEvent.click(screen.getByRole('radio', { name: 'Profit' }));
    expect((await screen.findAllByRole('columnheader', { name: 'Profit' })).length).toBeGreaterThan(0);
    expect(within(shops).getByRole('button', { name: 'Test Branch B (BR2), profit UGX 15,000' })).toBeTruthy();
  });
});

describe('the button between the days and the steps (issue #1873)', () => {
  it.each([
    ['shop', 'By shop: see totals by shop, year and month'],
    ['year', 'By year: see totals by year and month'],
    ['month', 'By month: see totals by year and month'],
  ])('says each step once where the first is the %s', (first, name) => {
    render(<DaysOrSteps days first={first} onChange={() => undefined} />);
    expect(screen.getByRole('button', { name })).toBeTruthy();
  });
});
