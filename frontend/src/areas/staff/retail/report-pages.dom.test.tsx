// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { salesByLevels } from '../../../test-utils/sales-levels';
import { businessToday, daysBefore, retail } from '../../../api/retail';
import { retailAnalytics } from '../../../api/retail-analytics';
import { retailControls } from '../../../api/retail-controls';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { CashDays, CashSummary } from './cash-summary';
import { dayTitle } from './few-days';
import { ControlsPage } from './controls';
import { EveningReportView, besideTotalWords, noSalesWords, salesOfDay, stillTrue } from './evening-report';
import { BarToolsSlot } from '../../../app/ui/bar-tools';
import { ExportButton } from '../../../app/ui/ExportButton';
import { EVENING_SAMPLE } from './evening-test-data';
import { MarginsPage } from './margins';
import { ProfitTable } from './profit';
import { AllSales } from './sales';

// The reports on a phone (issue #1410, ui-rules rule 59): the days in one button, the other choices behind Filter, and nothing said
// about nothing. How far down the first figure is, is measured by layout/report-pages.layout.test.ts. Every name and amount is invented.

vi.setConfig({ testTimeout: 30_000 });
const me = mockMe('admin');
const shop = me.branches?.[0]?.id ?? '';
const today = businessToday();

beforeEach(() => {
  localStorage.clear();
  salesByLevels(me);
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function show(page: ReactElement, who = me) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: who, branch: shop }}>{page}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('a report on a phone', () => {
  it('has the days in one button, and the choice taken there and in Filter is kept for next time', async () => {
    const margins = vi.spyOn(retailAnalytics, 'margins').mockResolvedValue({ from: daysBefore(today, 29), to: today, target_bp: 2000, totals: { sales_minor: 900, cost_minor: 400, profit_minor: 500, margin_bp: 5555 }, by_product: [], by_category: [] } as never);
    const page = show(<MarginsPage />);
    expect((await screen.findByText('UGX 500')).closest('.key-figure')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Price changes' })).toBeNull();
    expect(screen.getByTestId('nothing-in').textContent).toContain('price changes');
    fireEvent.click(screen.getByRole('button', { name: 'Days: Last 30 days' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Days' })).getByRole('button', { name: 'Last 7 days' }));
    await waitFor(() => expect(margins).toHaveBeenLastCalledWith(expect.objectContaining({ from: daysBefore(today, 6), to: today, targetBp: 2000 })));
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    fireEvent.change(await screen.findByLabelText('Margin target'), { target: { value: '30' } });
    await waitFor(() => expect(margins).toHaveBeenLastCalledWith(expect.objectContaining({ targetBp: 3000 })));
    page.unmount();
    show(<MarginsPage />);
    expect(await screen.findByRole('button', { name: 'Days: Last 7 days' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filter, 1 on' })).toBeTruthy();
  });

  it('Controls says in one line that there is nothing to check, and still offers every check', async () => {
    const card = (metric: string) => ({ metric, tracked: true, count: 0, previous_count: 0, value_minor: 0 });
    vi.spyOn(retailControls, 'summary').mockResolvedValue({ cost_visible: true, cards: ['voided_sales', 'returns'].map(card), period: { from: today, to: today, sales_count: 0, sales_minor: 0 } } as never);
    vi.spyOn(retailControls, 'patterns').mockResolvedValue({ items: [] } as never);
    const groups = vi.spyOn(retailControls, 'groups').mockResolvedValue({ items: [] } as never);
    show(<ControlsPage />);
    expect(await screen.findByText('Nothing to check in these days.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Repeat patterns' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 2 checks' }));
    fireEvent.click(document.querySelector('[data-metric="returns"]') as HTMLElement);
    await waitFor(() => expect(groups).toHaveBeenLastCalledWith('returns', expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything()));
  });

  it('Daily profit leaves out lines of UGX 0 and the days with nothing in them', () => {
    const day = (date: string, sales: number) => ({ date, branch_id: shop, sales_minor: sales, cost_of_sales_minor: sales / 2, usage_cost_minor: 0, stocktake_difference_minor: 0, profit_minor: sales / 2 });
    const { container } = show(<ProfitTable report={{ from: daysBefore(today, 1), to: today, profit_minor: 500, rows: [day(today, 1000), day(daysBefore(today, 1), 0)] } as never} />);
    // The full table, which a phone draws on paper only, has every column.
    const rows = container.querySelector('.phone-rows')?.textContent ?? '';
    expect(rows).not.toMatch(/UGX 0(?!\d)/);
    expect(rows).toContain('CostUGX 500');
    expect(container.textContent).toContain('Nothing sold or spent on 1 of these days.');
  });

  it('Evening report says No sales yet today in place of zeros, and still shows money that moved', () => {
    const zero = { sales_minor: 0, sale_count: 0, profit_minor: 0, cash_minor: 0, mobile_money_minor: 0, credit_minor: 0, savings_minor: 0, cash_expected_minor: 0, expected_to_bank_minor: 0, banked_minor: 0, expenses: [] };
    const [one, two] = EVENING_SAMPLE.shops ?? [];
    const { container } = show(<EveningReportView r={{ ...EVENING_SAMPLE, business_date: today, total: { ...EVENING_SAMPLE.total, ...zero }, shops: [{ ...one, ...zero }, { ...two, ...zero, banked_minor: 40000 }], top_items: [], sellers: [], cancels: [], ai_lines: [] }} />);
    expect(screen.getByText('No sales yet today')).toBeTruthy();
    expect(screen.queryByText(one?.name ?? '')).toBeNull();
    expect(screen.getByText('Banked').parentElement?.textContent).toContain('UGX 40,000');
    expect(container.textContent).not.toMatch(/UGX 0(?!\d)/);
  });

  it('Cash summary names the days it asked for, and gives a day one line: its short name, the closing cash and what needs a look', async () => {
    // As the server answers: the days asked for, both ends counted.
    const asked: { from?: string; to?: string }[] = [];
    vi.spyOn(retail, 'cashDaily').mockImplementation(async (q) => {
      asked.push(q);
      const day = (business_date: string, over: object) => ({
        branch_id: shop, business_date, ledger_basis: true, opening_minor: 0, closing_minor: 7000, cash_takings_minor: 9000, repayments_in_minor: 0, withdrawals_in_minor: 0, expense_voids_minor: 0, advance_voids_minor: 0,
        savings_voids_minor: 0, banking_voids_minor: 0, cash_sale_voids_minor: 0, expenses_minor: 2000, advances_out_minor: 0, cash_purchases_minor: 0, savings_minor: 0, banked_minor: 0, repayment_voids_minor: 0,
        withdrawal_voids_minor: 0, other_movements_minor: 0, cash_expected_minor: 7000, expected_to_bank_minor: 7000, ...over,
      });
      return { from: q.from, to: q.to, items: [day('2026-10-19', { banking_flag: 'not_banked' }), day('2026-10-18', { banking_flag: 'ok' })] } as never;
    });
    window.history.replaceState(null, '', '/?day=2026-10-19');
    const page = show(<CashSummary />);
    expect(await screen.findByRole('button', { name: 'Days: 19 Oct' })).toBeTruthy();
    expect(asked[0]).toMatchObject({ from: '2026-10-19', to: '2026-10-19' });
    await waitFor(() => expect(document.querySelector('.covers')?.textContent).toMatch(/, 19 Oct$/));
    page.unmount();
    window.history.replaceState(null, '', '/');
    show(<CashDays rows={(await retail.cashDaily({ from: '2026-10-12', to: '2026-10-19' })).items ?? []} range={{ from: '2026-10-12', to: '2026-10-19' }} />);
    const row = await screen.findByRole('button', { name: /^Mon 19 Oct/ });
    expect(row.textContent).toBe('Mon 19 Oct Not banked yet In the shop UGX 7,000');
    expect(screen.getByRole('button', { name: /^Sun 18 Oct/ }).textContent).toBe('Sun 18 Oct In the shop UGX 7,000');
    fireEvent.click(row);
    const card = document.querySelector('.cash-day')?.textContent ?? '';
    for (const line of [/Money in\s*UGX 9,000/, /Money out\s*UGX 2,000/, /Cash expected\s*UGX 7,000/]) expect(card).toMatch(line);
    expect(dayTitle('2025-12-31', { from: '2025-11-30', to: '2026-01-02' })).toBe('Wed 31 Dec 2025');
    // Few days name each day once (issue #1837): no year, so the name keeps its one line.
    expect(dayTitle('2025-12-31', { from: '2025-12-30', to: '2026-01-02' })).toBe('Wed 31 Dec');
  });

  it('Evening report says No sales yet today only for a fresh answer with nothing waiting on the phone', () => {
    const known = { fresh: true, at: '23 Dec 2026 09:10', sent: false, waiting: 0, others: 0 };
    expect(noSalesWords(known, true)).toEqual({ head: 'No sales yet today', more: [] });
    expect(noSalesWords(known, false).head).toBe('No sales on this day');
    expect(noSalesWords({ ...known, fresh: false }, true)).toEqual({ head: 'Not known yet', more: ['No sales when this was read, at 23 Dec 2026 09:10.'] });
    expect(noSalesWords({ ...known, waiting: 2 }, true)).toEqual({ head: 'Not known yet', more: ['2 sales on this phone not sent yet.', 'No sales when this was read, at 23 Dec 2026 09:10.'] });
    expect(noSalesWords({ ...known, others: 1 }, true).head).toBe('Not known yet');
    expect(noSalesWords({ ...known, sent: true, fresh: false }, true)).toEqual({ head: 'No sales when this was sent, at 23 Dec 2026 09:10', more: [] });
  });

  it('Evening report says beside a total what is not in it, and when an older answer was read', () => {
    const known = { fresh: true, at: '23 Dec 2026 09:10', sent: false, waiting: 0, others: 0 };
    expect(besideTotalWords(known)).toEqual([]);
    expect(besideTotalWords({ ...known, waiting: 1 })).toEqual(['1 sale on this phone not sent yet, so not in this total.']);
    expect(besideTotalWords({ ...known, fresh: false })).toEqual(['This total was read at 23 Dec 2026 09:10.']);
    expect(besideTotalWords({ ...known, sent: true, fresh: false })).toEqual([]);
  });

  it('Evening report keeps its words for a day that is over, and counts the waiting sales of the day on screen alone', () => {
    const at = (time: string) => Date.parse(`2026-12-23T${time}Z`);
    expect(stillTrue('2026-12-22', at('09:00:00'), at('12:00:00'))).toBe(true);
    expect(stillTrue('2026-12-23', at('09:00:00'), at('09:04:00'))).toBe(true);
    expect(stillTrue('2026-12-23', at('09:00:00'), at('09:06:00'))).toBe(false);
    // Read while the day was still going, looked at the day after.
    expect(stillTrue('2026-12-23', at('09:00:00'), at('09:00:00') + 86_400_000)).toBe(false);
    const items = [{ request: { sale_date: '2026-12-23' } }, { request: {}, occurredAt: '2026-12-23T10:00:00Z' }, { request: { sale_date: '2026-12-20' } }, { entry: {}, occurredAt: '2026-12-23T10:00:00Z' }] as never;
    expect([salesOfDay(items, '2026-12-23'), salesOfDay(items, '2026-12-20'), salesOfDay(items, '2026-12-13')]).toEqual([2, 1, 0]);
  });

  it('a page with two Exports has one icon in the bar, which asks which list, each with its own days', async () => {
    show(
      <>
        <BarToolsSlot />
        <ExportButton exportKey="retail.export.stock_health" what="the stock health on screen" params={{ from: '2026-12-01', to: '2026-12-21' }} />
        <ExportButton exportKey="retail.export.damage_share" what="the damage and use on screen" params={{ from: '2026-12-14', to: '2026-12-21' }} />
      </>,
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Export' })).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const ask = await screen.findByRole('dialog', { name: 'Export which list?' });
    expect(within(ask).getByRole('button', { name: 'Stock health 1 Dec to 21 Dec 2026' })).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Damage and use 14 Dec to 21 Dec 2026' }));
    expect((await screen.findByRole('dialog', { name: 'Export this list' })).textContent).toContain('Damage and use, 14 Dec to 21 Dec 2026');
  });

  it('Controls never says a check that did not run found nothing', async () => {
    vi.spyOn(retailControls, 'summary').mockResolvedValue({ cost_visible: false, cards: [{ metric: 'voided_sales', tracked: true, count: 0 }, { metric: 'returns', tracked: false, count: 0 }], period: { from: today, to: today, sales_count: 0, sales_minor: 0 } } as never);
    vi.spyOn(retailControls, 'patterns').mockResolvedValue({ items: [] } as never);
    show(<ControlsPage />);
    expect(await screen.findByText('The check that ran found nothing in these days.')).toBeTruthy();
    expect(screen.getByTestId('checks-off').textContent).toBe('Not switched on, so not checked: goods taken back.');
    expect(screen.getByText(/^Not shown to you: sales below cost/)).toBeTruthy();
  });

  it('All sales says a single year once, and both All and the years when there are two', async () => {
    const year = (key: string) => ({ key, from: `${key}-01-01`, to: `${key}-12-31`, sales_count: 3, total_minor: 9000 });
    const summary = vi.spyOn(retail, 'salesSummary').mockResolvedValue({ items: [year('2026')] } as never);
    // The steps start on the years for a person who sees one shop; for one who sees more, on the shops (issue #1861).
    const oneShop = { ...me, permission_scopes: { ...me.permission_scopes, 'retail.sale.read': { all_branches: false, branch_ids: [shop] } } };
    const page = show(<AllSales />, oneShop);
    expect(await screen.findByRole('button', { name: /^2026/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^All\b(?! sales)/ })).toBeNull();
    page.unmount();
    summary.mockResolvedValue({ items: [year('2026'), year('2025')] } as never);
    show(<AllSales />, oneShop);
    expect(await screen.findByRole('button', { name: /^2025/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^All\b(?! sales)/ })).toBeTruthy();
  });
});
