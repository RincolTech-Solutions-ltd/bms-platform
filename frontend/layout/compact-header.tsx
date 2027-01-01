import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import {
  businessToday, daysBefore, retail,
  type Advance, type Banking, type Expense, type Purchase, type PurchasesSummary, type PurchasesSummaryQuery, type SalesSummary, type SalesSummaryQuery, type Savings, type Withdrawal,
} from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { AdvancesScreen } from '../src/areas/staff/retail/advances';
import { BankingScreen } from '../src/areas/staff/retail/banking';
import { ExpensesReportScreen, ExpensesScreen } from '../src/areas/staff/retail/expenses';
import { listUser, writeView } from '../src/areas/staff/retail/list-chain-state';
import { keep } from '../src/areas/staff/retail/remembered';
import { RestocksPage } from '../src/areas/staff/retail/restocks';
import { AllSales } from '../src/areas/staff/retail/sales';
import { chainUser } from '../src/areas/staff/retail/sales-chain-state';
import { SavingsScreen } from '../src/areas/staff/retail/savings';
import { WithdrawalsScreen } from '../src/areas/staff/retail/withdrawals';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { stubCashSteps } from './cash-steps-stub';
import { layoutRouter } from './router';

// The page compact-header.layout.test.ts lays out in a real browser (issue #1159): each of the eight drill-down lists as it
// opens on a phone, `?page=` naming which, with one shop chosen at the top. The cash book lists hold their records in the query
// cache; All sales and Past purchases answer from stand-ins for their summaries, so nothing is fetched. The test taps down
// from the top, one level at a time, and checks the first row of every level sits in the top part of the screen. Every name
// and amount is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual order anyway */ }
// All sales and Past purchases by their levels, as a person who chose them opens the pages (issue #1509).
keep(chainUser(me), 'sales.by', 'levels');
writeView(listUser(me), 'restocks', 'grouped');
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 29);
const scope = [branch];
// The last fourteen days, each one day of records; in the middle of a month they are all in it.
const days = Array.from({ length: 14 }, (_, i) => daysBefore(today, i));
const expenses: Expense[] = days.flatMap((d, i) => [0, 1, 2].map((k) => ({
  id: `e${i}-${k}`, branch_id: branch, business_date: d, amount_minor: 1000 * (k + 1),
  category_id: `c${k}`, category_name: `Test category ${k + 1}`, item_id: `i${k}`, item_name: `Test item ${k + 1}`,
})));
const savings: Savings[] = days.map((d, i) => ({ id: `s${i}`, branch_id: branch, business_date: d, amount_minor: 5000 }));
const bankings: Banking[] = days.map((d, i) => ({ id: `b${i}`, branch_id: branch, business_date: d, amount_minor: 7000 }));
const withdrawals: Withdrawal[] = days.map((d, i) => ({ id: `w${i}`, branch_id: branch, business_date: d, amount_minor: 3000, purpose: 'Test purpose' }));
const advances: Advance[] = days.map((d, i) => ({
  id: `a${i}`, advance_no: `ADV-${String(i + 1).padStart(6, '0')}`, branch_id: branch, business_date: d, party_id: 'p1', party_name: 'Test Owner 01',
  principal_minor: 4000, repaid_minor: 0, balance_minor: 4000, voided: false,
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'expenses', scope, from, today], expenses);
client.setQueryData(['retail', 'savings', scope, from, today], savings);
client.setQueryData(['retail', 'bankings', scope, from, today], bankings);
client.setQueryData(['retail', 'withdrawals', scope, from, today], withdrawals);
client.setQueryData(['retail', 'advances', scope, false, from, today], advances);
client.setQueryData(['retail', 'advances', scope, true, undefined, undefined], advances);
// The steps (by=levels, issue #1873) are added up on the server: its stand-in adds up these same records.
stubCashSteps({ expenses, savings, bankings, withdrawals, advances });

// All sales and Past purchases: one stand-in group per level (the stand-in does not narrow by what was chosen), so a tap on
// the first group always goes one level down, to the records at the end.
const month = today.slice(0, 7);
const year = today.slice(0, 4);
const timeGroup = (level: string) => (level === 'year'
  ? { key: year, label: year, period: year, from: `${year}-01-01`, to: `${year}-12-31` }
  : level === 'month' ? { key: month, label: month, period: month, from: `${month}-01`, to: today }
    : level === 'day' ? { key: today, label: today, period: today, from: today, to: today } : null);
const named = (level: string, n: number) => Array.from({ length: n }, (_, i) => ({ key: `${level}${i}`, label: `Test ${level} ${i + 1}` }));
const groupsOf = (level: string) => { const t = timeGroup(level); return t ? [t] : named(level, 3); };
Object.assign(retail, {
  salesSummary: (q: SalesSummaryQuery): Promise<SalesSummary> => Promise.resolve({
    group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false,
    items: groupsOf(q.level).map((g) => ({ ...g, sales_count: 4, total_minor: 120_000, profit_minor: 20_000 })),
  }),
  listSales: () => Promise.resolve({ items: [] }),
  listProducts: () => Promise.resolve([]),
  purchasesSummary: (q: PurchasesSummaryQuery): Promise<PurchasesSummary> => Promise.resolve({
    group_by: q.level, levels: q.chain ?? [q.level], has_more: false,
    items: groupsOf(q.level).map((g) => ({ ...g, purchases_count: 2, total_minor: 80_000 })),
  } as PurchasesSummary),
  listPurchases: () => Promise.resolve({
    items: [1, 2, 3].map((n): Purchase => ({
      id: `pu${n}`, purchase_no: `PUR-HQ-00000${n}`, purchased_on: today, branch_id: branch, status: 'posted', payment_method: 'cash', total_minor: 40_000,
      lines: [{ id: `l${n}`, product_id: 'p1', description: 'Test item 1', qty_total: '2' }],
    } as Purchase)),
  }),
  listSuppliers: () => Promise.resolve([]),
});

const PAGES: Record<string, [string, ReactElement]> = {
  report: ['/staff/retail/expenses-report', <ExpensesReportScreen />],
  expenses: ['/staff/retail/expenses', <ExpensesScreen />],
  savings: ['/staff/retail/savings', <SavingsScreen />],
  banking: ['/staff/retail/banking', <BankingScreen />],
  withdrawals: ['/staff/retail/withdrawals', <WithdrawalsScreen />],
  advances: ['/staff/retail/advances', <AdvancesScreen />],
  sales: ['/staff/retail/sales', <AllSales />],
  purchases: ['/staff/retail/restocks', <RestocksPage />],
};
const [path, screen] = PAGES[new URLSearchParams(window.location.search).get('page') ?? 'report'] ?? PAGES.report!;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(path)}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content">{screen}</div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
