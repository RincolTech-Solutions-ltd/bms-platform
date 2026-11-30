// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SalesSummary, SalesSummaryQuery } from '../../../api/retail';
import type { SalesAnalysis, SalesAnalysisQuery } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { chainUser, writeChain } from './sales-chain-state';
import { railEntries, shopsWithFigures, type ShopFigures } from './shop-rail';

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

beforeEach(() => {
  localStorage.clear();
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
    const branches = [{ id: 'a', name: 'Test Shop One' }, { id: 'b', name: 'Test Shop Two' }, { name: 'No id' }];
    expect(shopsWithFigures(branches, found, true)).toEqual([
      { id: 'a', name: 'Test Shop One', salesMinor: 125_000, profitMinor: 40_000 },
      { id: 'b', name: 'Test Shop Two', salesMinor: 0, profitMinor: 0 },
    ]);
    expect(shopsWithFigures(branches, new Map(), false)[1]?.profitMinor).toBeUndefined();
  });
});

describe('All sales with the shop list (issue #975)', () => {
  it('lists All and each shop with its total, and a tap on a shop shows only that shop', async () => {
    writeChain(chainUser(admin), 'all', ['year']);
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

  it('switches to profit: the shop totals and the groups lead with the profit', async () => {
    writeChain(chainUser(admin), 'all', ['year']);
    show(<AllSales />);
    const shops = await rail();
    await within(shops).findByRole('button', { name: 'All, sales UGX 200,000' });
    fireEvent.click(screen.getByRole('radio', { name: 'Profit' }));
    expect(await within(shops).findByRole('button', { name: 'All, profit UGX 55,000' })).toBeTruthy();
    expect(within(shops).getByRole('button', { name: 'Test Branch A (BR1), profit UGX 40,000' })).toBeTruthy();
    const year = await screen.findByRole('button', { name: /^2026 / });
    expect(year.querySelector('.rt-group-total')?.textContent).toBe('UGX 55,000');
    expect(year.textContent).toContain('sales UGX 200,000');
  });

  it('shows no shop list with one shop chosen at the top, and no switch to someone who may not see profit', async () => {
    writeChain(chainUser(admin), 'all', ['year']);
    show(<AllSales />, admin, A);
    await screen.findByRole('button', { name: /^2026 / });
    expect(screen.queryByRole('group', { name: 'Shops' })).toBeNull();
    cleanup();
    show(<AllSales />, { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.profit.read') });
    await rail();
    expect(screen.queryByRole('radio', { name: 'Profit' })).toBeNull();
  });
});

describe('Sales analysis with the shop list (issue #975)', () => {
  it('lists each shop from the whole report, asks for one shop on a tap, and keeps profit to the profit view', async () => {
    show(<SalesAnalysisPage />);
    const shops = await rail();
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
