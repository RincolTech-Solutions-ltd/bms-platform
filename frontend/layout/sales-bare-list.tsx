import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { retail, type SalesSummary, type SalesSummaryQuery } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { AllSales } from '../src/areas/staff/retail/sales';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sales-bare-list.layout.test.ts lays out in a real browser (issue #1060): the real All sales screen with All
// branches at the top, so its first level is the shops. The filters wait behind the closed Filters button and the list
// is the first thing on the screen: All, then each shop with one amount. The answers come from a stand-in for the sales
// summary, so the page asks no server. Every name and figure is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual order anyway */ }

const shops = [
  { key: 's1', label: 'Test Shop North', sales_count: 45, total_minor: 4_429_000, profit_minor: 1_202_247 },
  { key: 's2', label: 'Test Shop on the long main road by the market', sales_count: 120, total_minor: 987_654_321, profit_minor: 123_456_789 },
  { key: 's3', label: 'Test Shop East', sales_count: 3, total_minor: 75_000, profit_minor: 15_000 },
];
Object.assign(retail, {
  salesSummary: (q: SalesSummaryQuery): Promise<SalesSummary> => Promise.resolve({
    group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false,
    items: q.level === 'branch' ? shops : [{ key: '2026', label: '2026', period: '2026', from: '2026-01-01', to: '2026-12-31', sales_count: 168, total_minor: 992_158_321, profit_minor: 124_674_036 }],
  }),
  listSales: () => Promise.resolve({ items: [] }),
  listProducts: () => Promise.resolve([]),
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sales')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <div className="app-shell"><div className="app-content"><main>
          <AllSales />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
