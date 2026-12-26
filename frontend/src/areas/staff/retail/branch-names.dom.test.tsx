// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, retail } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { ProfitPage, ValuationPage } from './profit';
import { EvaluationCards } from './evaluation';
import { useReportBranchName } from './ui';
import { exportsClient } from '../../../app/ui/ExportButton';
import type { Evaluation } from '../../../api/retail-analytics';

// Issue #1582: a closed shop (ADR-041) is in Daily profit over all shops, and in Stock value when Show closed shops is ticked
// (ADR-041 amendment of 2026-12-26), but /me leaves it out of me.branches. Its name comes from the answer itself, and a row the
// answer does not name says Another shop, never nothing. Every name and amount is invented.

vi.setConfig({ testTimeout: 30_000 });
const me = mockMe('admin');
const open = me.branches?.[0];
const closed = '0b5e0000-0000-4000-8000-00000000c105';
const unnamed = '0b5e0000-0000-4000-8000-00000000c106';
const today = businessToday();

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function show(page: ReactElement) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>{page}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const totals = { expected_sales_minor: 300, value_at_cost_minor: 200, expected_profit_minor: 100, expected_profit_bp: 5000 };

describe('a shop outside me.branches (issue #1582)', () => {
  it('is named in Stock value, By branch and on its item rows, and a shop the answer does not name says Another shop', async () => {
    expect(me.branches?.some((b) => b.id === closed)).toBe(false);
    vi.spyOn(retail, 'valuation').mockResolvedValue({
      as_of: today,
      currency: 'UGX',
      ...totals,
      branches: [
        { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...totals },
        { branch_id: closed, branch_name: 'Old Market Shop', branch_code: 'OMS', closed: true, ...totals },
        { branch_id: unnamed, closed: false, ...totals },
      ],
      categories: [],
      rows: [{ branch_id: closed, product_id: 'p-1', code: 'IT-1', description: 'Invented item', category: 'General', qty: '3', negative: false, amount_out_of_range: false, ...totals }],
    } as never);
    show(<ValuationPage />);
    const byBranch = (await screen.findByRole('heading', { name: 'By branch' })).nextElementSibling as HTMLElement;
    const names = within(byBranch).getAllByRole('row').slice(1).map((r) => r.querySelector('td')?.textContent ?? '');
    expect(names).toHaveLength(3);
    expect(names[1]).toBe('Old Market Shop (OMS) (closed)');
    expect(names[2]).toBe('Another shop');
    expect(names.every((n) => n.trim() !== '')).toBe(true);
    const item = screen.getByText('Invented item').closest('td');
    expect(item?.textContent).toContain('Old Market Shop (OMS) (closed)');
  });

  it('is named in Daily profit, By branch', async () => {
    const row = { date: today, sales_minor: 300, cost_of_sales_minor: 200, gross_profit_minor: 100, usage_cost_minor: 0, bad_debt_minor: 0, stocktake_difference_minor: 0, profit_minor: 100 };
    vi.spyOn(retail, 'dailyProfit').mockResolvedValue({
      from: today, to: today, currency: 'UGX', sales_minor: 900, cost_of_sales_minor: 600, usage_cost_minor: 0, bad_debt_minor: 0, stocktake_difference_minor: 0, profit_minor: 300,
      credit_sale_recognition: 'on_sale',
      rows: [
        { ...row, branch_id: open?.id },
        { ...row, branch_id: closed, branch_name: 'Old Market Shop', branch_code: 'OMS' },
        { ...row, branch_id: unnamed },
      ],
    } as never);
    show(<ProfitPage />);
    const byBranch = (await screen.findByRole('heading', { name: 'By branch' })).nextElementSibling as HTMLElement;
    const names = within(byBranch).getAllByRole('row').slice(1).map((r) => r.querySelector('td')?.textContent ?? '');
    expect(names).toEqual([expect.stringContaining(open?.name ?? 'missing'), 'Old Market Shop (OMS)', 'Another shop']);
  });

  it('Stock value leaves closed shops out until Show closed shops is ticked, then shows them flagged (closed)', async () => {
    const asked: (boolean | undefined)[] = [];
    vi.spyOn(retail, 'valuation').mockImplementation(async ({ includeClosed }) => {
      asked.push(includeClosed);
      const openLine = { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...totals };
      const closedLine = { branch_id: closed, branch_name: 'Old Market Shop', branch_code: 'OMS', closed: true, ...totals };
      return {
        as_of: today, currency: 'UGX', ...totals, categories: [], rows: [],
        branches: includeClosed ? [openLine, closedLine] : [openLine],
        closed_branches: includeClosed ? 0 : 1,
      } as never;
    });
    show(<ValuationPage />);
    const toggle = await screen.findByRole('checkbox', { name: /Show closed shops/ });
    expect(asked).toEqual([false]);
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(toggle.closest('label')?.textContent).toContain('1 closed shop with stock left out');
    expect(screen.queryByText(/Old Market Shop/)).toBeNull();

    fireEvent.click(toggle);
    await waitFor(() => expect(asked).toContain(true));
    const byBranch = (await screen.findByRole('heading', { name: 'By branch' })).nextElementSibling as HTMLElement;
    await waitFor(() => expect(within(byBranch).getAllByRole('row')).toHaveLength(3));
    const names = within(byBranch).getAllByRole('row').slice(1).map((r) => r.querySelector('td')?.textContent ?? '');
    expect(names[1]).toBe('Old Market Shop (OMS) (closed)');
  });

  it('Stock value exports what is on screen: include_closed only while Show closed shops is ticked (review of #1583)', async () => {
    const openLine = { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...totals };
    vi.spyOn(retail, 'valuation').mockResolvedValue({ as_of: today, currency: 'UGX', ...totals, categories: [], rows: [], branches: [openLine], closed_branches: 1 } as never);
    const run = { id: 'run-1', export_key: 'retail.export.valuation', format: 'xlsx', status: 'queued', file_name: 'Stock value.xlsx' };
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run as never);
    vi.spyOn(exportsClient, 'get').mockResolvedValue(run as never);
    show(<ValuationPage />);
    const exportOnce = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
      fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    };
    await exportOnce();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2]).not.toHaveProperty('include_closed', 'true');
    cleanup();
    create.mockClear();
    show(<ValuationPage />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Show closed shops/ }));
    await exportOnce();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ include_closed: 'true' }));
  });

  it('What my stock is worth names a closed shop card and says which shops the stock counts (review of #1583)', () => {
    const figures = { period: { sales_minor: 400, profit_minor: 100 }, today: { sales_minor: 0, profit_minor: 0 }, stock: { at_cost_minor: 0, at_price_minor: 0, expected_profit_minor: 0 }, run_rate: {} };
    const data = {
      from: today, to: today, currency: 'UGX',
      total: figures,
      branches: [
        { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...figures },
        { branch_id: closed, branch_name: 'Old Market Shop', branch_code: 'OMS', closed: true, ...figures },
      ],
      covers: { count: 2, of: 2, every: true, open_only: false, branch_closed: false },
      stock_covers: { count: 1, of: 1, every: true, open_only: true, branch_closed: false },
    } as unknown as Evaluation;
    function Cards() {
      const nameOf = useReportBranchName(data.branches);
      return <EvaluationCards data={data} nameOf={nameOf} scoped={false} />;
    }
    show(<Cards />);
    const titles = screen.getAllByTestId('ev-card').map((c) => c.querySelector('h2')?.textContent ?? '');
    expect(titles[1]).toBe('Old Market Shop (OMS) (closed)');
    expect(titles.every((t) => t.trim() !== '')).toBe(true);
    const together = screen.getAllByTestId('ev-card')[2] as HTMLElement;
    expect(within(together).getByText('All open shops')).toBeTruthy();
  });

  it('Stock value offers no Show closed shops when no closed shop holds stock', async () => {
    const openLine = { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...totals };
    vi.spyOn(retail, 'valuation').mockResolvedValue({ as_of: today, currency: 'UGX', ...totals, categories: [], rows: [], branches: [openLine], closed_branches: 0 } as never);
    show(<ValuationPage />);
    await screen.findByRole('heading', { name: 'By branch' });
    expect(screen.queryByRole('checkbox', { name: /Show closed shops/ })).toBeNull();
  });
});
