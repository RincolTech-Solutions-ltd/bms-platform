import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { SalesAnalysis } from '../src/api/retail-analytics';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { SalesAnalysisView } from '../src/areas/staff/retail/sales-analysis';
import { ReportViewSwitch, ShopRail, type ReportView, type ShopFigures } from '../src/areas/staff/retail/shop-rail';
import { Gate } from '../src/areas/staff/retail/ui';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page shop-rail.layout.test.ts lays out in a real browser (issue #975): the shop list of the sales reports with the Cash or
// Profit switch, over the Sales analysis tables. Four shops, one with a long name and one with a large total, so the chips must
// scroll inside their row on a phone and the rail must hold them on a laptop. ?view=profit opens the profit view. Every name and
// amount is invented.

const query = new URLSearchParams(window.location.search);
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const shops: ShopFigures[] = [
  { id: 's1', name: 'Test Shop North', salesMinor: 125_000, profitMinor: 40_000 },
  { id: 's2', name: 'Test Shop on the long main road by the market', salesMinor: 987_654_321, profitMinor: 123_456_789 },
  { id: 's3', name: 'Test Shop East', salesMinor: 0, profitMinor: 0 },
  { id: 's4', name: 'Test Shop West', salesMinor: 75_000, profitMinor: 15_000 },
];
const row = (id: string, label: string, sales: number, profit: number) => ({ id, label, qty: '12.000', unit: 'piece', sales_minor: sales, sale_count: 3, gross_profit_minor: profit, margin_bp: Math.round((profit * 10_000) / Math.max(sales, 1)) });
const data: SalesAnalysis = {
  from: '2026-11-01', to: '2026-11-30', currency: 'UGX', group: 'day', top: 10, profit_visible: true,
  totals: { sales_minor: 987_854_321, sale_count: 9, qty: '36.000', gross_profit_minor: 123_511_789, margin_bp: 1250 },
  series: [{ period_start: '2026-11-29', sales_minor: 987_854_321, sale_count: 9, gross_profit_minor: 123_511_789, margin_bp: 1250 }],
  by_branch: shops.map((s) => row(s.id, s.name, s.salesMinor, s.profitMinor ?? 0)),
  by_category: [row('c1', 'Test cables and wires', 987_000_000, 123_000_000)],
  by_product: [row('p1', 'Test twin and earth cable 2.5mm, 100 metre roll', 987_000_000, 123_000_000)],
  top_by_quantity: [], by_seller: [row('u1', 'Test Seller 01', 987_854_321, 123_511_789)], slow_days: 30,
};

function Page() {
  const [view, setView] = useState<ReportView>(query.get('view') === 'profit' ? 'profit' : 'cash');
  const [shop, setShop] = useState<string | null>(null);
  return (
    <Gate screen="salesAnalysis" title="Sales analysis" wide>
      <ReportViewSwitch view={view} onChange={setView} />
      <ShopRail shops={shops} view={view} chosen={shop} onChoose={setShop}>
        <SalesAnalysisView data={data} view={view} />
      </ShopRail>
    </Gate>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sales-analysis')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <div className="app-shell"><div className="app-content"><main>
          <Page />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
