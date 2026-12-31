// @vitest-environment jsdom
import { says } from '../../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retailAnalytics, type ProfitDrill as Drill, type ProfitFigures } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ProfitDrill, bestAndWorst, placeOf, type Basis } from './profit-drill';

// The profit drill of Business evaluation (issue #1255, ADR-194, FR-RET-133): All, year, month, week and day, one level at a time
// with the trail and Back, each level in the address; the Home chart as bars, a tap on a bar opening its period; Gross | Net;
// the statement with a "?" on each line and what customers still owe apart; What these mean, closed. Made up figures only.

const figures = (sales: number, cost: number, ownUse = 0, badDebts = 0, expenses = 0): ProfitFigures => {
  const gross = sales - cost;
  const net = gross - ownUse - badDebts - expenses;
  return {
    sales_minor: sales, cost_minor: cost, gross_minor: gross, own_use_minor: ownUse, bad_debts_minor: badDebts, expenses_minor: expenses,
    net_minor: net, gross_margin_bp: sales > 0 ? Math.round((gross * 10000) / sales) : undefined, net_margin_bp: sales > 0 ? Math.round((net * 10000) / sales) : undefined,
  };
};

const statement = (f: ProfitFigures, owed = 0): Drill['statement'] => ({
  figures: f, expense_categories: [{ category: 'Test Rent', amount_minor: f.expenses_minor ?? 0 }], other_expenses_minor: 0, still_owed_minor: owed,
});

const years: Drill = {
  group: 'year', to: '2026-12-18', currency: 'UGX',
  periods: [
    { start: '2025-01-01', end: '2025-12-31', figures: figures(1_000_000, 700_000, 10_000, 0, 50_000) },
    { start: '2026-01-01', end: '2026-12-18', figures: figures(3_000_000, 2_000_000, 20_000, 30_000, 400_000) },
  ],
  statement: statement(figures(4_000_000, 2_700_000, 30_000, 30_000, 450_000), 120_000),
};
const months: Drill = {
  group: 'month', from: '2026-01-01', to: '2026-12-31', currency: 'UGX',
  periods: [
    { start: '2026-11-01', end: '2026-11-30', figures: figures(1_000_000, 900_000, 0, 0, 150_000) },
    { start: '2026-12-01', end: '2026-12-31', figures: figures(2_000_000, 1_100_000, 20_000, 30_000, 250_000) },
  ],
  statement: statement(figures(3_000_000, 2_000_000, 20_000, 30_000, 400_000), 80_000),
};
const weeks: Drill = {
  group: 'week', from: '2026-12-01', to: '2026-12-31', currency: 'UGX',
  periods: [
    { start: '2026-12-01', end: '2026-12-06', figures: figures(500_000, 300_000) },
    { start: '2026-12-14', end: '2026-12-20', figures: figures(1_500_000, 800_000, 20_000, 30_000, 250_000) },
  ],
  statement: statement(figures(2_000_000, 1_100_000, 20_000, 30_000, 250_000), 80_000),
};

let read: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.history.replaceState(null, '', '/staff/retail/evaluation');
  read = vi.spyOn(retailAnalytics, 'profitDrill').mockImplementation(async ({ group }) => (group === 'year' ? years : group === 'month' ? months : weeks));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Page({ start = 'net' as Basis }) {
  const [basis, setBasis] = useState<Basis>(start);
  return <ProfitDrill shopName="All shops together" basis={basis} onBasis={setBasis} />;
}

function show(start: Basis = 'net') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: mockMe('admin'), branch: null }}>
        <Page start={start} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const rows = () => within(screen.getByRole('list', { name: /profit by/ })).getAllByRole('button');
const trail = () => screen.queryByRole('navigation', { name: 'Where you are' });

describe('the levels of the profit drill (issue #1255)', () => {
  it('opens on every year, with Sales, Cost of goods, Gross profit and the margin on each row', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(read).toHaveBeenCalledWith({ branchId: undefined, group: 'year', from: undefined, to: undefined });
    const row = rows()[1]!;
    expect(row.textContent).toContain('2026');
    expect(row.textContent).toContain('Sales UGX 3,000,000');
    expect(row.textContent).toContain('Cost of goods UGX 2,000,000');
    expect(row.textContent).toContain('Gross profit UGX 1,000,000');
    // Net first: 1,000,000 less 20,000, 30,000 and 400,000.
    expect(row.textContent).toContain('UGX 550,000');
    expect(row.textContent).toContain('18.33% of sales');
    // Each on a line of its own, its name beside it, never one sentence (issue #1795).
    expect([...row.querySelectorAll('.list-row-figures > span')].map((f) => f.textContent?.trim())).toEqual(['Sales UGX 3,000,000', 'Cost of goods UGX 2,000,000', 'Gross profit UGX 1,000,000', 'Profit 18.33% of sales']);
    expect(trail()).toBeNull();
  });

  it('goes down a level on a tap, puts it in the address, and Back goes up one level', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(rows()[1]!);
    await waitFor(() => expect(read).toHaveBeenCalledWith({ branchId: undefined, group: 'month', from: '2026-01-01', to: '2026-12-31' }));
    await waitFor(() => expect(rows()[0]?.textContent).toContain('November 2026'));
    expect(new URLSearchParams(window.location.search).get('drill')).toBe(JSON.stringify([['year:2026-01-01', '2026']]));
    expect(within(trail()!).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', '2026']);

    fireEvent.click(rows()[1]!);
    await waitFor(() => expect(read).toHaveBeenCalledWith({ branchId: undefined, group: 'week', from: '2026-12-01', to: '2026-12-31' }));
    await waitFor(() => expect(rows()[1]?.textContent).toContain('Week from 14 Dec'));
    // The week opens its days, cut to the month; a day is the end of the drill.
    fireEvent.click(rows()[1]!);
    await waitFor(() => expect(read).toHaveBeenCalledWith({ branchId: undefined, group: 'day', from: '2026-12-14', to: '2026-12-20' }));

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(within(trail()!).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', '2026', 'December 2026']));
    fireEvent.click(within(trail()!).getByRole('button', { name: 'All' }));
    await waitFor(() => expect(trail()).toBeNull());
    expect(new URLSearchParams(window.location.search).get('drill')).toBe('[]');
  });

  it('works out each level\'s days from the address', () => {
    expect(placeOf(new Map())).toEqual({ group: 'year' });
    expect(placeOf(new Map([['/year:2024-01-01', '2024']]))).toEqual({ group: 'month', from: '2024-01-01', to: '2024-12-31' });
    expect(placeOf(new Map([['/year:2024-01-01', '2024'], ['/year:2024-01-01/month:2024-02-01', 'February 2024']]))).toEqual({ group: 'week', from: '2024-02-01', to: '2024-02-29' });
    // A week that runs into the next month stops at the month's end; one cut at the start starts on the month's first day.
    const month = [['/year:2026-01-01', '2026'], ['/year:2026-01-01/month:2026-12-01', 'December 2026']] as [string, string][];
    expect(placeOf(new Map([...month, ['/year:2026-01-01/month:2026-12-01/week:2026-12-28', 'Week']]))).toEqual({ group: 'day', from: '2026-12-28', to: '2026-12-31' });
    expect(placeOf(new Map([...month, ['/year:2026-01-01/month:2026-12-01/week:2026-12-01', 'Week']]))).toEqual({ group: 'day', from: '2026-12-01', to: '2026-12-06' });
    expect(placeOf(new Map([...month, ['/year:2026-01-01/month:2026-12-01/week:2026-12-14', 'Week'], ['/year:2026-01-01/month:2026-12-01/week:2026-12-14/day:2026-12-15', 'Day']]))).toEqual({ group: null, from: '2026-12-15', to: '2026-12-15' });
  });
});

describe('the bar chart (issue #1255)', () => {
  it('draws one bar per period and opens the one tapped', async () => {
    show();
    await waitFor(() => expect(document.querySelectorAll('rect.rc-bar')).toHaveLength(2));
    const chart = screen.getByRole('slider');
    // The picked bar is the newest; the arrow keys move it, and a tap opens the picked one.
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    fireEvent.click(chart);
    await waitFor(() => expect(within(trail()!).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', '2025']));
    expect(read).toHaveBeenCalledWith({ branchId: undefined, group: 'month', from: '2025-01-01', to: '2025-12-31' });
  });

  it('names the best and the worst in words, a loss said as a loss', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('pd-best-worst').textContent).toBe('Best: 2026, UGX 550,000. Worst: 2025, UGX 240,000.'));
    expect(bestAndWorst([{ title: 'May 2026', amount: -5_000 }, { title: 'June 2026', amount: 9_000 }])).toBe('Best: June 2026, UGX 9,000. Worst: May 2026, -UGX 5,000 (loss).');
    expect(bestAndWorst([{ title: 'May 2026', amount: 1 }])).toBe('');
  });
});

describe('Gross | Net (issue #1255)', () => {
  it('shows net first and switches the bars, the rows and the margin to gross', async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.getByRole('radio', { name: 'Net' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('2026, UGX 550,000');
    fireEvent.click(screen.getByRole('radio', { name: 'Gross' }));
    await waitFor(() => expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('2026, UGX 1,000,000'));
    expect(rows()[1]?.textContent).toContain('33.33% of sales');
    expect(screen.getByRole('list', { name: 'Gross profit by year' })).toBeTruthy();
  });
});

describe('the statement and What these mean (issue #1255)', () => {
  it('lists every line with its "?", net after gross, and what customers owe apart', async () => {
    show();
    const s = await screen.findByTestId('pd-statement');
    expect(within(s).getByRole('heading', { name: 'Every year' })).toBeTruthy();
    expect(within(screen.getByTestId('pd-profitSales')).getByText('UGX 4,000,000')).toBeTruthy();
    expect(within(screen.getByTestId('pd-profitCostOfGoods')).getByText(says('less UGX 2,700,000'))).toBeTruthy();
    expect(within(screen.getByTestId('pd-grossProfit')).getByText('UGX 1,300,000')).toBeTruthy();
    expect(within(screen.getByTestId('pd-ownUseDamage')).getByText(says('less UGX 30,000'))).toBeTruthy();
    expect(within(screen.getByTestId('pd-badDebts')).getByText(says('less UGX 30,000'))).toBeTruthy();
    expect(within(screen.getByTestId('pd-profitExpenses')).getByText(says('less UGX 450,000'))).toBeTruthy();
    expect(within(screen.getByTestId('pd-profitExpenses')).getByText('Test Rent')).toBeTruthy();
    expect(within(screen.getByTestId('pd-netProfit')).getByText('UGX 790,000')).toBeTruthy();
    expect(within(screen.getByTestId('pd-stillOwed')).getByText('UGX 120,000')).toBeTruthy();
    expect(within(screen.getByTestId('pd-stillOwed')).getByText('On credit, not yet paid')).toBeTruthy();
    expect(within(s).getByText('Credit sales count on the day they are sold, not when they are paid.')).toBeTruthy();
    for (const label of ['Sales', 'Cost of goods', 'Gross profit', 'Own use and damage', 'Bad debts', 'Expenses', 'Net profit', 'Customers still owe']) {
      expect(screen.getAllByRole('button', { name: `More about ${label}` }), label).toHaveLength(1);
    }
    // The help tips guard looks for each of these names in this file:
    // More about Sales
    // More about Cost of goods
    // More about Gross profit
    // More about Own use and damage
    // More about Bad debts
    // More about Expenses
    // More about Net profit
    // More about Customers still owe
  });

  it('keeps What these mean closed until it is opened, one sentence a line', async () => {
    show();
    const panel = await screen.findByTestId('pd-meanings');
    expect((panel as HTMLDetailsElement).open).toBe(false);
    fireEvent.click(within(panel).getByText('What these mean'));
    expect((panel as HTMLDetailsElement).open).toBe(true);
    expect(within(panel).getByText('Gross profit less own use and damage, bad debts and expenses: what the business really made.')).toBeTruthy();
    expect(panel.querySelectorAll('dt')).toHaveLength(8);
  });
});
