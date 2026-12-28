import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, retail, type BankingDay, type CashDailyRow } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { ALL_BRANCHES } from '../src/auth/branch';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { StaffHome } from '../src/areas/staff/home';
import { homeSummaryKey } from '../src/areas/staff/home-cards';
import { BankingReportScreen } from '../src/areas/staff/retail/banking';
import { CashSummary } from '../src/areas/staff/retail/cash-summary';
import { CloseDayScreen } from '../src/areas/staff/retail/close-day';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { TourProvider } from '../src/tour/host';
import { noteFirstVisit } from '../src/whats-new/seen';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page today-pages.layout.test.ts lays out in a real browser (issues #1511 and #1406): Home, the Cash book, Close the day and the
// Banking report as the staff layout draws them, under the one-row bar. ?page= names it; ?theme=dark draws the dark theme; ?font= scales
// the root font size as a phone's large text setting does; ?below=1 has a day with less than nothing in the cash; ?shops=2 shows two shops together. The reads are
// stand-ins; nothing is fetched. Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual choices anyway */ }

const base = mockMe('admin');
const me = {
  ...base,
  modules: ['retail'],
  module_capabilities: { retail: ['customer_accounts', 'customer_orders', 'evening_report'] },
  permissions: (base.permissions ?? []).filter((p) => p !== 'retail.advisor.use'),
  branches: (base.branches ?? []).map((b, i) => (i === 0 ? { ...b, name: 'Another test shop with a rather long name on the main road', logo_url: null } : b)),
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
// The line about what is new has a page of its own (whats-new.html); here it would come and go with the days.
noteFirstVisit({ ...me, tours: {} });
const shop = me.branches?.[0]?.id ?? '';
const today = businessToday();
const back = (n: number) => daysBefore(today, n);
const BIG = 98_765_400;
const second = query.get('shops') === '2' ? me.branches?.[1]?.id : undefined;
const below = query.get('below') === '1';
const covers = { count: 1, of: 3, every: false, open_only: false, branch_closed: false, people: 'everyone' as const, branch: 'Test Shop One' };

const day = (i: number): CashDailyRow => ({
  branch_id: shop, business_date: back(i), ledger_basis: true, historical: false, opening_minor: 1_000_000, cash_takings_minor: 12_500_000, cash_sale_voids_minor: 0, expense_voids_minor: 0,
  advance_voids_minor: 0, repayment_voids_minor: 0, savings_voids_minor: 0, banking_voids_minor: 0, withdrawal_voids_minor: 0, cash_purchases_minor: 0, savings_minor: 1_250_000, expenses_minor: 250_000,
  advances_out_minor: 0, repayments_in_minor: 0, withdrawals_in_minor: 0, banked_minor: 0, other_movements_minor: 0, closing_minor: below && i % 3 === 0 ? -4_500_000 : 12_000_000, cash_expected_minor: 11_000_000,
  expected_to_bank_minor: 11_000_000, unbanked_running_minor: 11_000_000, daily_profit_minor: 3_000_000, banking_flag: i % 2 ? 'ok' : 'not_banked', checks: below && i % 3 === 0 ? ['opening_below_zero'] : [],
} as CashDailyRow);
const between = (from: string, to: string) => [0, 1, 2, 3, 4, 5, 6].map(day).filter((d) => (d.business_date ?? '') >= from && (d.business_date ?? '') <= to)
  .flatMap((d) => (second ? [{ ...d, other_movements_minor: 30_000 }, { ...d, branch_id: second }] : [d]));
const banking = Array.from({ length: 12 }, (_, i): BankingDay => ({ branch_id: shop, business_date: back(i), cash_expected_minor: BIG, expected_minor: BIG, banked_minor: i % 2 ? BIG : 0, unbanked_running_minor: i % 2 ? 0 : BIG, flag: i % 2 ? 'ok' : 'not_banked', entries: [] }));

Object.assign(retail, {
  cashDaily: ({ from, to }: { from: string; to: string }) => Promise.resolve({ currency: 'UGX', covers, from, to, items: between(from, to) }),
  savingsSuggestion: () => Promise.resolve({ suggestion_token: 't', total_sold_minor: BIG, suggested_minor: 1_250_000 }),
  bankingExpected: () => Promise.resolve({ expected_minor: BIG, banked_so_far_minor: 0 }),
  bankingReport: () => Promise.resolve({ covers, items: banking }),
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, networkMode: 'always' } } });
client.setQueryData(['retail', 'catalogue', 'first-items'], { items: [{ id: 'p1' }] });
client.setQueryData(['retail', 'sales', 'first-sale'], true);
client.setQueryData(['approvals', shop, 'home'], { items: [{ id: 'a1' }, { id: 'a2' }] });
client.setQueryData(homeSummaryKey(shop), {
  covers, stock_covers: covers, orders_covers: covers, date: today, currency: 'UGX', sales_today: { sales_minor: BIG, sale_count: 27 }, low_stock: 14, open_orders: 3,
  takings: { total_minor: BIG, methods: [{ method: 'cash', amount_minor: BIG, sales_minor: BIG, payments_minor: 0, fees_minor: 0, out_minor: 0 }, { method: 'mobile_money', amount_minor: BIG, sales_minor: BIG, payments_minor: 0, fees_minor: 0, out_minor: 0 }] },
  credit_owed: { owed_minor: BIG, customers: 21, sales: 30, oldest_due_date: back(40) },
  top_items: { today: [{ item_id: 'i1', label: 'Test extension cable 4 way with switches, heavy duty', qty: '12.000', unit: 'piece', sales_minor: BIG }], week: [] },
});
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
const ignore = () => undefined;

const PAGES: Record<string, { path: string; page: ReactElement }> = {
  home: { path: '/staff', page: <StaffHome /> },
  cash: { path: '/staff/retail/cash-summary', page: <CashSummary /> },
  close: { path: '/staff/retail/close-day', page: <CloseDayScreen /> },
  banking: { path: '/staff/retail/banking-report', page: <BankingReportScreen /> },
};
const { path, page } = PAGES[query.get('page') ?? 'home'] as { path: string; page: ReactElement };

function Screen() {
  const [branch, setBranch] = useState(second ? ALL_BRANCHES : shop);
  return (
    <StaffContext.Provider value={{ me, branch, chooseBranch: setBranch }}>
      <TourProvider me={me} saveProgress={false}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main">
            <StaffBar me={me} branch={branch} onBranch={setBranch} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
            {page}
          </div>
          <StaffTabBar me={me} />
        </div></div></div>
      </TourProvider>
    </StaffContext.Provider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(path)}>
    <QueryClientProvider client={client}>
      <Screen />
    </QueryClientProvider>
  </RouterContextProvider>,
);
