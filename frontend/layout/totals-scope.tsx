import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { homeSummaryKey, HomeCards } from '../src/areas/staff/home-cards';
import { ShopHere } from '../src/areas/staff/branch-picker';
import { StaffContext } from '../src/areas/staff/context';
import { PortfolioCardView } from '../src/areas/staff/lending/performance';
import { CreditCollectorView } from '../src/areas/staff/retail/credit-collector';
import { CreditControlView } from '../src/areas/staff/retail/credit-control';
import { DashboardView } from '../src/areas/staff/retail/dashboard';
import { EvaluationCards } from '../src/areas/staff/retail/evaluation';
import { EveningReportView } from '../src/areas/staff/retail/evening-report';
import { EVENING_SAMPLE } from '../src/areas/staff/retail/evening-test-data';
import { OwedList, PayablesReport } from '../src/areas/staff/retail/supplier-payables';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page totals-scope.layout.test.ts lays out in a real browser (issue #1401): each screen that adds up more than one record, with
// the picker of its page above it, `?page=` naming which. Nothing is fetched. Every name and amount is invented.

const lending = ['lending.loans.read', 'lending.reports.portfolio'];
const base = mockMe('admin');
const me = { ...base, permissions: [...(base.permissions ?? []), ...lending], modules: ['retail', 'lending'], tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const nameOf = (id: string | undefined) => me.branches?.find((b) => b.id === id)?.name ?? '';
const day = '2026-12-15';
const BIG = 999_999_999;

const every = { count: 3, of: 3, every: true, open_only: false, branch_closed: false, people: 'everyone' as const };
const town = { ...every, count: 1, every: false, branch: 'Test Shop One' };

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(homeSummaryKey(branch), {
  covers: town, stock_covers: town, orders_covers: town,
  date: day, currency: 'UGX', sales_today: { sales_minor: BIG, sale_count: 7 }, low_stock: 3, open_orders: 1,
  takings: { total_minor: BIG, methods: [{ method: 'cash', amount_minor: BIG, sales_minor: BIG, payments_minor: 0, fees_minor: 0, out_minor: 0 }] },
  credit_owed: { owed_minor: BIG, customers: 3, sales: 5, oldest_due_date: '2026-10-02' },
  top_items: { today: [{ item_id: 'i1', label: 'Test item 01', qty: '3', unit: 'pc', sales_minor: BIG }], week: [] },
});
client.setQueryData(['lending', 'home-summary', branch], { currency: 'UGX', due_today_count: 1, due_today_minor: BIG, in_arrears_count: 2, in_arrears_minor: BIG, date: day, covers: town });

const place = (id: string) => ({
  branch_id: id, period: { sales_minor: BIG, profit_minor: BIG }, today: { sales_minor: BIG, profit_minor: BIG },
  stock: { at_cost_minor: BIG, at_price_minor: BIG, expected_profit_minor: BIG, over_cost_bp: 2500 }, run_rate: { avg_daily_profit_minor: BIG },
});
const owed = { as_of: day, covers: every, currency: 'UGX', totals: { owed_minor: BIG }, suppliers: [{ supplier_id: 's1', supplier_name: 'Test Supplier 01', owed_minor: BIG }] };

const PAGES: Record<string, [string, ReactElement]> = {
  evening: ['/staff/retail/evening-report', <EveningReportView r={{ ...EVENING_SAMPLE, covers: { ...every, count: 2, every: false } }} />],
  collect: ['/staff/retail/credit-collector', <CreditCollectorView today={day} data={{ as_of: day, covers: every, currency: 'UGX', buyer_count: 1, owed_minor: BIG, owed_without_record_minor: 0, buyers: [{ customer_id: 'c1', name: 'Test Buyer 01', owed_minor: BIG, days_owing: 3, consent: 'not_asked', remind: 'not_agreed' }] }} />],
  control: ['/staff/retail/credit-control', <CreditControlView sort="amount" nameOf={nameOf} data={{ as_of: day, covers: town, from: '2026-12-01', to: day, currency: 'UGX', totals: { owed_minor: BIG }, buyers: [], payments_minor: BIG, payments: [{ date: day, method: 'cash', count: 1, amount_minor: BIG }] }} />],
  evaluation: ['/staff/retail/evaluation', <EvaluationCards scoped={false} nameOf={nameOf} data={{ from: '2026-12-01', to: day, branches: [place(branch), place(me.branches?.[1]?.id ?? '')], total: place('') }} />],
  owe: ['/staff/retail/supplier-payables', <OwedList report={owed} />],
  oweLate: ['/staff/retail/supplier-payables', <PayablesReport phone report={owed} />],
  shop: ['/staff/retail', <DashboardView nameOf={nameOf} data={{ date: day, covers: town, stock_covers: town, today: { sales_minor: BIG, sale_count: 7, cash_minor: BIG, credit_minor: BIG }, range: { period: '7d', from: '2026-12-09', to: day, current: { sales_minor: BIG, sale_count: 7, average_sale_minor: BIG } }, stock: { value_at_price_minor: BIG, out_of_stock: 1, low_stock: 2 }, shops: [] }} />],
  home: ['/staff', <HomeCards />],
  lending: ['/staff/lending/performance', <PortfolioCardView title="All branches together" day={day} currency="UGX" chosen onChoose={() => undefined} card={{ branch_id: null, name: null, principal_outstanding_minor: BIG, to_collect_minor: BIG, interest_expected_minor: BIG, par30_minor: BIG, par30_bp: 420, active_borrowers: 3, active_loans: 4, collected_this_month_minor: BIG, arrears_minor: BIG, arrears_loans: 2 }} />],
};
const [path, screen] = PAGES[new URLSearchParams(window.location.search).get('page') ?? 'evening'] ?? PAGES.evening!;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(path)}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content">
          <ShopHere me={me} branch={branch} onChoose={() => undefined} />
          <main className="rt" data-testid="page">{screen}</main>
        </div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
