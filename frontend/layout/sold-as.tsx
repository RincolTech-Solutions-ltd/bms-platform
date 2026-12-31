import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, retail, type Sale, type SalesSummary, type SalesSummaryQuery } from '../src/api/retail';
import { retailAnalytics, type SalesAnalysis } from '../src/api/retail-analytics';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { AllSales } from '../src/areas/staff/retail/sales';
import { SalesAnalysisPage } from '../src/areas/staff/retail/sales-analysis';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sold-as.layout.test.ts lays out in a real browser (issue #1817): the real All sales (day by day, All items, and All items
// narrowed to Wholesale) and the real Sales analysis, for a shop that sold at a price list. The answers come from stand-ins, so the page
// asks no server. Every name and figure is invented.

const params = new URLSearchParams(window.location.search);
const page = params.get('page') ?? 'days';
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
try { localStorage.clear(); } catch { /* a blocked storage opens the same way */ }
if (params.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';

const LIST = '00000000-0000-4000-8000-0000000000aa';
const plain = params.get('plain') === '1';
const today = businessToday();
window.history.replaceState(null, '', `${window.location.pathname}${page === 'items' ? '?by=items' : page === 'wholesale' ? `?by=items&sold=${LIST}` : ''}`);

type Group = NonNullable<SalesSummary['items']>[number];
const group = (key: string, label: string, sales_count: number, total_minor: number, profit_minor: number, quantity?: string): Group => ({ key, label, sales_count, total_minor, profit_minor, voided_count: 0, ...(quantity ? { quantity } : {}) });
const LONG_ITEM = 'Test twin and earth copper cable 2.5mm, grey, 100 metre roll';
const RETAIL = group('retail', 'Retail', 9, 412_000, 96_500);
const WHOLESALE = group(LIST, 'Wholesale', 3, 1_268_000, 141_000);
const all = (label: string, key: string) => group(key, label, 11, 1_680_000, 237_500);
const bulk = [group('p1', LONG_ITEM, 2, 960_000, 98_000, '6'), group('p2', 'Test Item Two', 3, 308_000, 43_000, '14')];
const levels = (q: SalesSummaryQuery): Group[] => {
  if (q.level === 'sold_as') return plain ? [RETAIL] : [RETAIL, WHOLESALE];
  if (q.level === 'item') return q.soldAs === LIST ? bulk : [...bulk, ...Array.from({ length: 6 }, (_, i) => group(`q${i}`, `Test Item ${i + 3}`, 2, 60_000 - 4_000 * i, 12_000 - 1_000 * i, `${9 - i}`))];
  if (q.level === 'method') return q.soldAs === LIST ? [group('cash', 'Cash', 3, 1_268_000, 141_000)] : [all('Cash', 'cash')];
  if (q.level === 'day') return [group(today, today, 6, 980_000, 130_000), group(daysBefore(today, 1), daysBefore(today, 1), 5, 700_000, 107_500)];
  if (q.level === 'seller') return [all('Test Seller One', 'u1')];
  return [all('2026', '2026')];
};
const line = (description: string, total: number, list = false) => ({ id: description, product_id: description, description, qty: '1', unit_price_minor: total, line_total_minor: total, price: list ? { source: 'list', price_list_id: LIST, price_list: 'Wholesale' } : { source: 'retail' } });
const sale = (n: number, lines: ReturnType<typeof line>[]): Sale => ({
  id: `s${n}`, sale_no: `S-${n}`, branch_id: shop, sale_date: today, created_at: `${today}T0${9 - n}:10:00Z`, payment_method: 'cash', status: 'completed', seller_name: 'Test Seller One',
  buyer_name: n === 1 ? 'Test Buyer With A Long Trading Name' : undefined, total_minor: lines.reduce((t, l) => t + l.line_total_minor, 0), paid_minor: 1, balance_minor: 0, lines,
}) as Sale;
Object.assign(retail, {
  salesSummary: (q: SalesSummaryQuery): Promise<SalesSummary> => Promise.resolve({
    group_by: q.level, levels: q.chain ?? [q.level], available_levels: ['branch', 'year', 'month', 'seller', 'day', 'method', 'sold_as', 'category', 'item'], currency: 'UGX', has_more: false, items: levels(q),
  }),
  listSales: () => Promise.resolve({ items: [
    sale(1, [line(LONG_ITEM, 640_000, !plain)]), sale(2, [line('Test Item Two', 88_000, !plain), line('Test Item Three', 12_000)]), sale(3, [line('Test Item Four', 24_000)]),
    sale(4, [line('Test Item Five', 9_000)]),
  ] }),
  listProducts: () => Promise.resolve([]),
});

const row = (id: string, label: string, qty: string, sales_minor: number, gross_profit_minor: number) => ({ id, code: id.toUpperCase(), label, unit: 'piece', qty, sales_minor, sale_count: 2, gross_profit_minor, margin_bp: Math.round((gross_profit_minor * 10_000) / sales_minor) });
const wholesaleItems = [row('ti-1', LONG_ITEM, '6', 960_000, 98_000), row('ti-2', 'Test Item Two', '14', 308_000, 43_000)];
const retailItems = [row('ti-3', 'Test Item Three', '9', 212_000, 52_000), row('ti-4', 'Test Item Four', '5', 200_000, 44_500)];
const analysis: SalesAnalysis = {
  from: daysBefore(today, 29), to: today, currency: 'UGX', group: 'day', top: 10, profit_visible: true,
  totals: { sales_minor: 1_680_000, sale_count: 11, qty: '34', gross_profit_minor: 237_500, margin_bp: 1414 },
  series: [{ period_start: today, sales_minor: 1_680_000, sale_count: 11, gross_profit_minor: 237_500, margin_bp: 1414 }],
  by_branch: [], by_category: [], by_product: [...wholesaleItems, ...retailItems], top_by_quantity: [], by_seller: [],
  ...(plain ? {} : { sold_as: [
    { label: 'Retail', sales_minor: 412_000, sale_count: 9, gross_profit_minor: 96_500, margin_bp: 2342, items: retailItems, items_total: 2 },
    { price_list_id: LIST, label: 'Wholesale', sales_minor: 1_268_000, sale_count: 3, gross_profit_minor: 141_000, margin_bp: 1112, items: wholesaleItems, items_total: 14 },
  ] }),
};
Object.assign(retailAnalytics, { salesAnalysis: () => Promise.resolve(analysis) });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(page === 'analysis' ? '/staff/retail/sales-analysis' : '/staff/retail/sales')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
      <StaffContext.Provider value={{ me, branch: shop }}>
        <div className="app-shell"><div className="app-content">
          {page === 'analysis' ? <SalesAnalysisPage /> : <AllSales />}
        </div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
