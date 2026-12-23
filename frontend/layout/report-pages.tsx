import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { evening } from '../src/api/evening';
import { insights } from '../src/api/insights';
import { businessToday, daysBefore, retail } from '../src/api/retail';
import { retailAnalytics } from '../src/api/retail-analytics';
import { retailControls } from '../src/api/retail-controls';
import { mockMe } from '../src/api/retail-mock';
import { retailOrders } from '../src/api/retail-orders';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { Insights } from '../src/areas/staff/insights/page';
import { PageTop } from '../src/areas/staff/page-menu';
import { CashSummary } from '../src/areas/staff/retail/cash-summary';
import { ControlsPage } from '../src/areas/staff/retail/controls';
import { CreditControlPage } from '../src/areas/staff/retail/credit-control';
import { EveningReportPage } from '../src/areas/staff/retail/evening-report';
import { EVENING_SAMPLE } from '../src/areas/staff/retail/evening-test-data';
import { MarginsPage } from '../src/areas/staff/retail/margins';
import { OrdersReportPage } from '../src/areas/staff/retail/orders-report';
import { ProfitPage } from '../src/areas/staff/retail/profit';
import { AllSales } from '../src/areas/staff/retail/sales';
import { SalesAnalysisPage } from '../src/areas/staff/retail/sales-analysis';
import { StockHealthPage } from '../src/areas/staff/retail/stock-health';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { ALL_BRANCHES } from '../src/auth/branch';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page report-pages.layout.test.ts lays out in a real browser (issue #1410): a report as the staff layout draws it, under the
// one-row bar. ?page= names it (PAGES below); ?quiet=1 has nothing in it; ?shop=all chooses every shop; ?font= scales the root font
// size as a phone's large text setting does. The reads are stand-ins; nothing is fetched. Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual choices anyway */ }
const quiet = query.get('quiet') === '1';

const base = mockMe('admin');
const me = {
  ...base,
  permissions: [...(base.permissions ?? []), 'lending.loans.read', 'lending.insights.read', 'lending.insights.all_officers', 'lending.insights.export'],
  modules: ['retail', 'lending'],
  module_capabilities: { retail: ['price_lists', 'customer_accounts', 'documents', 'purchasing', 'customer_orders', 'evening_report'], lending: [] },
  branches: (base.branches ?? []).map((b, i) => (i === 0 ? { ...b, name: 'Another test shop with a rather long name on the main road', logo_url: null } : b)),
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
const today = businessToday();
const back = (n: number) => daysBefore(today, n);
const BIG = quiet ? 0 : 98_765_400;
const some = <T,>(items: T[]): T[] => (quiet ? [] : items);
const range = { from: back(29), to: today, covers: { count: 1, of: 3, every: false, open_only: false, branch_closed: false, people: 'everyone', branch: 'Test Shop One' } };
const name = (i: number) => (i === 1 ? 'Test extension cable 4 way with switches, heavy duty, 5 metres, white' : `Test item ${String(i + 1).padStart(2, '0')}`);
const rows = [0, 1, 2, 3, 4, 5];
const says = (value: unknown) => () => Promise.resolve(value) as never;

const sold = some(rows.map((i) => ({ id: `p${i}`, label: name(i), code: `TST-${i}`, qty: '12.000', unit: 'piece', sales_minor: BIG - i, gross_profit_minor: 1_250_000, margin_bp: 2800, cost_minor: 2_500_000, profit_minor: 1_250_000 })));
const cover = some(rows.map((i) => ({ product_id: `p${i}`, branch_id: shop, description: name(i), code: `TST-${i}`, unit: 'piece', qty_on_hand: i ? `${i}.000` : '0.000', sold_last30: '40', days_of_cover: i ? `${i * 2}.0` : '0.0', suggested_qty: '24.000', capped: false })));
Object.assign(retailAnalytics, {
  salesAnalysis: says({ ...range, group: 'day', top: 10, slow_days: 30, profit_visible: true, totals: { sales_minor: BIG, sale_count: quiet ? 0 : 321, gross_profit_minor: BIG, margin_bp: 2800 }, series: some(rows.map((i) => ({ period_start: back(5 - i), sale_count: 9, sales_minor: 1_000_000 * (i + 1), gross_profit_minor: 250_000 }))), by_product: sold, top_by_quantity: sold, by_branch: some([{ id: shop, label: 'Test Shop One', qty: '72', sales_minor: BIG, gross_profit_minor: BIG, margin_bp: 2800 }]), by_category: sold, by_seller: sold, slow_movers: [], no_sales: [] }),
  margins: says({ ...range, target_bp: 2000, totals: { sales_minor: BIG, cost_minor: BIG, profit_minor: BIG, margin_bp: 2800, damage_and_use_minor: BIG, profit_after_damage_minor: -BIG }, below_target: { items: sold, total: sold.length }, price_changes: { items: [], total: 0 }, by_product: sold, by_category: sold }),
  stockHealth: says({ ...range, lead_days: 14, cover_days: 30, velocity_days: 30, profit_visible: true, reorder: { items: cover, total: cover.length }, cover: { items: cover, total: cover.length }, dead_stock: { days: 90, items_total: 0, branches: [], items: [] }, shrinkage: [] }),
  creditControl: says({ ...range, as_of: today, totals: { owed_minor: BIG, not_due_minor: BIG }, buyer_count: quiet ? 0 : 6, overdue_count: 0, buyers: some(rows.map((i) => ({ customer_id: `c${i}`, name: `Test Buyer 0${i + 1}`, sale_count: 2, ageing: { owed_minor: BIG }, oldest_overdue_days: 12 }))), overdue: [], payments: [], payments_minor: 0 }),
  damageShare: says({ ...range, branches: [], items: [] }),
});
const metrics = ['voided_sales', 'voided_at_once', 'returns', 'write_offs', 'price_changes', 'discounts'];
Object.assign(retailControls, {
  summary: says({ covers: range.covers, cost_visible: false, period: { from: back(3), to: today, sales_count: 210, sales_minor: 98_765_400 }, cards: metrics.map((metric, i) => ({ metric, tracked: true, count: i < 2 && !quiet ? 3 : 0, previous_count: 1, value_minor: i < 2 ? BIG : 0, rate_per_100: '1.4', share_of_sales_bp: 120, sales_affected: 2 })) }),
  groups: says({ items: some([{ key: shop, label: 'Test Shop One', count: 3, value_minor: BIG }]) }),
  patterns: says({ items: [], min_events: 3, min_out_of: 10 }),
});
Object.assign(retailOrders, {
  fees: says({ ...range, orders: quiet ? 0 : 41, items_minor: BIG, fees_minor: BIG, rows: some(rows.map((i) => ({ key: back(i), label: back(i), orders: 4, items_minor: 1_250_000, fees_minor: 45_000 }))) }),
  cancellations: says({ ...range, orders: 0, items_minor: 0, items: [], by_source: [] }),
});
const zeros = { sales_minor: 0, sale_count: 0, profit_minor: 0, cash_minor: 0, mobile_money_minor: 0, credit_minor: 0, expenses: [], savings_minor: 0, cash_expected_minor: 0, expected_to_bank_minor: 0, banked_minor: 0 };
Object.assign(evening, {
  report: says(quiet
    ? { ...EVENING_SAMPLE, covers: range.covers, business_date: today, sent_at: undefined, total: { ...EVENING_SAMPLE.total, ...zeros }, shops: (EVENING_SAMPLE.shops ?? []).map((s) => ({ ...s, ...zeros })), top_items: [], sellers: [], cancels: [], ai_lines: [] }
    : { ...EVENING_SAMPLE, covers: range.covers, business_date: today }),
});
Object.assign(retail, {
  salesSummary: ({ level }: { level: string }) => Promise.resolve({ covers: range.covers, items: some(level === 'branch' ? [{ key: shop, label: 'Test Shop One', sales_count: 321, total_minor: BIG, profit_minor: BIG }] : [{ key: today.slice(0, 4), from: `${today.slice(0, 4)}-01-01`, to: today, sales_count: 321, total_minor: BIG, profit_minor: BIG }]) }),
  listProducts: says([]),
  // The days asked for, as the server answers them.
  cashDaily: ({ from, to }: { from: string; to: string }) => Promise.resolve({ ...range, from, to, items: some(rows.map((i) => ({ branch_id: shop, business_date: back(i), ledger_basis: true, opening_minor: 1_000_000, closing_minor: 13_250_000, expense_voids_minor: 0, advance_voids_minor: 0, repayment_voids_minor: 0, savings_voids_minor: 0, banking_voids_minor: 0, withdrawal_voids_minor: 0, cash_takings_minor: 12_500_000, cash_sale_voids_minor: 0, expenses_minor: 250_000, banked_minor: 0, savings_minor: 0, other_movements_minor: 0, advances_out_minor: 0, repayments_in_minor: 0, withdrawals_in_minor: 0, cash_purchases_minor: 0, cash_expected_minor: 13_250_000, expected_to_bank_minor: 13_250_000, banking_flag: i % 2 ? 'ok' : 'not_banked' }))) }),
  dailyProfit: says({ ...range, from: back(6), profit_minor: BIG, rows: rows.map((i) => ({ date: back(i), branch_id: shop, sales_minor: i % 2 ? 0 : BIG, cost_of_sales_minor: i % 2 ? 0 : BIG, usage_cost_minor: 0, stocktake_difference_minor: 0, profit_minor: i % 2 ? 0 : BIG })) }),
});
const figure = (key: string, label: string) => ({ key, label, kind: 'money', currency: 'UGX', value: BIG, definition: 'Test words', drill: { table: 'test', params: {} } });
Object.assign(insights, {
  brief: says({ as_of: today, currency: 'UGX', metrics: [figure('brief.disbursed_today', 'Disbursed today'), figure('brief.collected_today', 'Collected today'), figure('brief.expected_today', 'Expected today')], sentences: ['Test sentence one.', 'Test sentence two.', 'Test sentence three.'] }),
  portfolio: says({ currency: 'UGX', metrics: [figure('portfolio.principal_outstanding', 'Principal outstanding')], breakdowns: [] }),
  panels: says({ panels: [] }),
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, networkMode: 'always' } } });
client.setQueryData(['retail', 'variants', 'any'], false);
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
const ignore = () => undefined;

const PAGES: Record<string, { path: string; page: ReactElement }> = {
  sales: { path: '/staff/retail/sales', page: <AllSales /> },
  cash: { path: '/staff/retail/cash-summary', page: <CashSummary /> },
  profit: { path: '/staff/retail/profit', page: <ProfitPage /> },
  evening: { path: '/staff/retail/evening-report', page: <EveningReportPage /> },
  analysis: { path: '/staff/retail/sales-analysis', page: <SalesAnalysisPage /> },
  margins: { path: '/staff/retail/margins', page: <MarginsPage /> },
  health: { path: '/staff/retail/stock-health', page: <StockHealthPage /> },
  credit: { path: '/staff/retail/credit-control', page: <CreditControlPage /> },
  controls: { path: '/staff/retail/controls', page: <ControlsPage /> },
  orders: { path: '/staff/retail/orders-report', page: <OrdersReportPage /> },
  insights: { path: '/staff/insights', page: <Insights /> },
};
const { path, page } = PAGES[query.get('page') ?? 'sales'] as { path: string; page: ReactElement };

function Screen() {
  const [branch, setBranch] = useState(query.get('shop') === 'all' ? ALL_BRANCHES : shop);
  return (
    <StaffContext.Provider value={{ me, branch, chooseBranch: setBranch }}>
      <TourProvider me={me} saveProgress={false}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main">
            <StaffBar me={me} branch={branch} onBranch={setBranch} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
            <PageTop me={me} branch={branch} onChoose={setBranch} />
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
