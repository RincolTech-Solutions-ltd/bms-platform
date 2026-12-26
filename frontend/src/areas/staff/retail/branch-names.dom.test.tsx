// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportsClient } from '../../../app/ui/ExportButton';
import { businessToday, retail, type StockByLocation } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { StockOf } from './catalogue-family';
import { ProfitPage, ValuationPage } from './profit';
import { StockByLocationPage } from './stock-by-location';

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

function show(page: ReactElement, as = me) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: as, branch: ALL_BRANCHES }}>{page}</StaffContext.Provider>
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

  it('Stock value offers no Show closed shops when no closed shop holds stock', async () => {
    const openLine = { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...totals };
    vi.spyOn(retail, 'valuation').mockResolvedValue({ as_of: today, currency: 'UGX', ...totals, categories: [], rows: [], branches: [openLine], closed_branches: 0 } as never);
    show(<ValuationPage />);
    await screen.findByRole('heading', { name: 'By branch' });
    expect(screen.queryByRole('checkbox', { name: /Show closed shops/ })).toBeNull();
  });

  it('Export of Stock value holds the closed shops only while they are shown, and says which it holds', async () => {
    const line = { branch_id: open?.id, branch_name: open?.name, branch_code: open?.code, closed: false, ...totals };
    vi.spyOn(retail, 'valuation').mockImplementation(async ({ includeClosed }) => ({ as_of: today, currency: 'UGX', ...totals, categories: [], rows: [], branches: [line], closed_branches: includeClosed ? 0 : 1 }) as never);
    const create = vi.spyOn(exportsClient, 'create').mockRejectedValue(new Error('stop here'));
    show(<ValuationPage />);
    const toggle = await screen.findByRole('checkbox', { name: /Show closed shops/ });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByText(/without closed shops/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2]?.include_closed).toBeUndefined();

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    fireEvent.click(toggle);
    expect(await screen.findByText(/, with closed shops/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]?.[2]).toMatchObject({ include_closed: 'yes' });
  });

  it('Stores and shops says how many closed shops with stock are not counted', async () => {
    const report: StockByLocation = { currency: 'UGX', branches: [], items: [], totals: { by_branch: [], by_role: [] }, closed_branches: 2 };
    vi.spyOn(retail, 'stockByLocation').mockResolvedValue(report);
    show(<StockByLocationPage />, { ...me, module_capabilities: { retail: ['branch_roles'] } });
    expect(await screen.findByText('2 closed shops with stock are not counted.')).toBeTruthy();
  });

  it('the stock of an item with sizes says it too, and does not ask to buy stock a closed shop still holds', () => {
    show(<StockOf family={{ id: 'f-1', name: 'Invented item', unit: 'piece', stock_on_hand: '0', stock_by_branch: [], closed_branches: 1 }} />);
    expect(screen.getByText('1 closed shop with stock is not counted.')).toBeTruthy();
    expect(screen.getByText('No open shop has stock of this item.')).toBeTruthy();
    expect(screen.queryByText(/No stock of this item yet/)).toBeNull();
  });
});
