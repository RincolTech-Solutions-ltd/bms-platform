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
import { SupplierPayablesPage } from '../src/areas/staff/retail/supplier-payables';
import { SuppliersPage } from '../src/areas/staff/retail/suppliers';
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
// Fourteen categories in this month, so the Expenses list runs past a phone's screen; an older day has one more.
const expenses: Expense[] = Array.from({ length: 14 }, (_, i) => ({
  id: `e${i}`, branch_id: branch, business_date: today, amount_minor: 1000 * (i + 1),
  category_id: `c${i}`, category_name: `Test category ${String(i + 1).padStart(2, '0')}`, item_id: `i${i}`, item_name: `Test item ${i + 1}`,
}));
expenses.push({ ...expenses[0]!, id: 'e-old', business_date: daysBefore(today, 3) });
// Fourteen days for the cash lists, each one day.
const days = Array.from({ length: 14 }, (_, i) => daysBefore(today, i));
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

// Issue #1513: who owes, the suppliers and what is owed to them, each with more rows than a phone shows, a long name and a large amount.
const people = Array.from({ length: 12 }, (_, i) => ({ id: `q${i}`, name: i === 0 ? 'Test Owner 01 with a long name for the phone' : `Test Owner ${String(i + 1).padStart(2, '0')}`, owed: i === 0 ? 987_654_321 : 4000 * (13 - i) }));
const covers = { count: 1, of: 3, every: false, open_only: false, branch_closed: false, people: 'everyone' as const, branch: 'Test Shop One' };
client.setQueryData(['retail', 'cash-parties'], people.map((p) => ({ id: p.id, name: p.name, kind: 'staff', active: true, contact: '0700 000 017' })));
client.setQueryData(['retail', 'advances-report', scope], {
  as_of: today, covers, currency: 'UGX', balance_minor: people.reduce((n, p) => n + p.owed, 0),
  items: people.map((p) => ({ party_id: p.id, party_name: p.name, count: 2, principal_minor: p.owed, repaid_minor: 0, balance_minor: p.owed, oldest_advance_date: from })),
});
client.setQueryData(['retail', 'catalogue', 'suppliers', ''], people.map((p, i) => ({ id: p.id, name: p.name.replace('Owner', 'Supplier'), active: i !== 3, version: 1, last_delivery_on: from, details: { supplier_type: 'Wholesaler' } })));
client.setQueryData(['retail', 'supplier-payables'], {
  as_of: today, covers, currency: 'UGX', totals: { owed_minor: people.reduce((n, p) => n + p.owed, 0) },
  suppliers: people.map((p, i) => ({ supplier_id: p.id, supplier_name: p.name.replace('Owner', 'Supplier'), owed_minor: p.owed, days1_to30_minor: i === 1 ? 4000 : 0 })),
});

const PAGES: Record<string, [string, ReactElement]> = {
  expenses: ['/staff/retail/expenses', <ExpensesScreen />],
  report: ['/staff/retail/expenses-report', <ExpensesReportScreen />],
  savings: ['/staff/retail/savings', <SavingsScreen />],
  banking: ['/staff/retail/banking', <BankingScreen />],
  bankingReport: ['/staff/retail/banking-report', <BankingReportScreen />],
  withdrawals: ['/staff/retail/withdrawals', <WithdrawalsScreen />],
  advances: ['/staff/retail/advances', <AdvancesScreen />],
  suppliers: ['/staff/retail/catalogue/suppliers', <SuppliersPage />],
  payables: ['/staff/retail/supplier-payables', <SupplierPayablesPage />],
};
const theme = new URLSearchParams(window.location.search).get('theme');
if (theme) document.documentElement.dataset.theme = theme;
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
