import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, type Advance, type Banking, type BankingDay, type Expense, type Savings, type Withdrawal } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { AdvancesScreen } from '../src/areas/staff/retail/advances';
import { BankingReportScreen, BankingScreen } from '../src/areas/staff/retail/banking';
import { ExpensesReportScreen, ExpensesScreen } from '../src/areas/staff/retail/expenses';
import { writeChainOf } from '../src/areas/staff/retail/list-chain-state';
import { SavingsScreen } from '../src/areas/staff/retail/savings';
import { WithdrawalsScreen } from '../src/areas/staff/retail/withdrawals';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page money-pages.layout.test.ts lays out in a real browser (issue #1142, ADR-169): each money list or report page as it
// opens, `?page=` naming which, with enough records for the list to run past the screen. The page starts with the period, and the
// button that adds stands in the bar above the bottom tabs. Nothing is fetched: the records are in the query cache. Every name and amount is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 29);
const scope = [branch];
// Fourteen categories in this month, so the Expenses list (shop chosen, newest month open) runs past a phone's screen.
const expenses: Expense[] = Array.from({ length: 14 }, (_, i) => ({
  id: `e${i}`, branch_id: branch, business_date: today, amount_minor: 1000 * (i + 1),
  category_id: `c${i}`, category_name: `Test category ${String(i + 1).padStart(2, '0')}`, item_id: `i${i}`, item_name: `Test item ${i + 1}`,
}));
// Fourteen days of the month for the cash lists, each one day.
const days = Array.from({ length: 14 }, (_, i) => daysBefore(today, i)).filter((d) => d.slice(0, 7) === today.slice(0, 7));
const savings: Savings[] = days.map((d, i) => ({ id: `s${i}`, branch_id: branch, business_date: d, amount_minor: 5000 }));
const bankings: Banking[] = days.map((d, i) => ({ id: `b${i}`, branch_id: branch, business_date: d, amount_minor: 7000 }));
const withdrawals: Withdrawal[] = days.map((d, i) => ({ id: `w${i}`, branch_id: branch, business_date: d, amount_minor: 3000, purpose: 'Test purpose' }));

// Review of #1143: enough rows on the reports too that the last-row check really scrolls. The Banking report has a card a day;
// the Expenses report, which opens at the top, is grouped shop then category here, so its first screen is the fourteen categories.
const bankingDays: BankingDay[] = days.map((d) => ({ branch_id: branch, business_date: d, cash_expected_minor: 9000, banked_minor: 7000, entries: [] }));
writeChainOf(me.user_id ?? '', 'expensesReport', ['branch', 'category', 'day']);
const advances: Advance[] = days.map((d, i) => ({
  id: `a${i}`, advance_no: `ADV-${String(i + 1).padStart(6, '0')}`, branch_id: branch, business_date: d, party_id: 'p1', party_name: 'Test Owner 01',
  principal_minor: 4000, repaid_minor: 0, balance_minor: 4000, voided: false,
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'expenses', scope, from, today], expenses);
client.setQueryData(['retail', 'savings', scope, from, today], savings);
client.setQueryData(['retail', 'bankings', scope, from, today], bankings);
client.setQueryData(['retail', 'withdrawals', scope, from, today], withdrawals);
client.setQueryData(['retail', 'banking-report', scope, from, today], { items: bankingDays });
client.setQueryData(['retail', 'advances', scope, false, from, today], advances);
client.setQueryData(['retail', 'advances', scope, true, undefined, undefined], advances);

const PAGES: Record<string, [string, ReactElement]> = {
  expenses: ['/staff/retail/expenses', <ExpensesScreen />],
  report: ['/staff/retail/expenses-report', <ExpensesReportScreen />],
  savings: ['/staff/retail/savings', <SavingsScreen />],
  banking: ['/staff/retail/banking', <BankingScreen />],
  bankingReport: ['/staff/retail/banking-report', <BankingReportScreen />],
  withdrawals: ['/staff/retail/withdrawals', <WithdrawalsScreen />],
  advances: ['/staff/retail/advances', <AdvancesScreen />],
};
const [path, screen] = PAGES[new URLSearchParams(window.location.search).get('page') ?? 'expenses'] ?? PAGES.expenses!;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(path)}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content">{screen}</div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
