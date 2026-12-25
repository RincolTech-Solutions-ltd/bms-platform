import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { retail, type SalesSummary, type SalesSummaryQuery } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { keep } from '../src/areas/staff/retail/remembered';
import { AllSales } from '../src/areas/staff/retail/sales';
import { chainUser } from '../src/areas/staff/retail/sales-chain-state';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sales-bare-list.layout.test.ts lays out in a real browser (issue #1060): the real All sales screen with All
// branches at the top, so its first level is the shops. The filters wait behind the closed Filters button and the list
// is the first thing on the screen: All, then each shop with one amount. The answers come from a stand-in for the sales
// summary, so the page asks no server; tapping down the chain reaches the items of a day, the first with a 60 character
// name (issue #1062). Every name and figure is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual order anyway */ }
// The levels, as a person who chose them in Group by opens the page (issue #1509).
keep(chainUser(me), 'sales.by', 'levels');

const shops = [
  { key: 's1', label: 'Test Shop North', sales_count: 45, total_minor: 4_429_000, profit_minor: 1_202_247 },
  { key: 's2', label: 'Test Shop on the long main road by the market', sales_count: 120, total_minor: 987_654_321, profit_minor: 123_456_789 },
  { key: 's3', label: 'Test Shop East', sales_count: 3, total_minor: 75_000, profit_minor: 15_000 },
];
// Issue #1062: one group per level (the stand-in does not narrow by the shop chosen) down to the items of a day, where
// an item with a 60 character name stands first, the widest amount beside it; each level's figure sums the rows under it.
const LONG_ITEM = 'Test twin and earth copper cable 2.5mm, grey, 100 metre roll';
const levels: Record<string, SalesSummary['items']> = {
  branch: shops,
  year: [{ key: '2026', label: '2026', period: '2026', from: '2026-01-01', to: '2026-12-31', sales_count: 120, total_minor: 987_654_321, profit_minor: 123_456_789 }],
  month: [{ key: '2026-10', label: '2026-10', period: '2026-10', from: '2026-10-01', to: '2026-10-31', sales_count: 120, total_minor: 987_654_321, profit_minor: 123_456_789 }],
  seller: [{ key: 'u1', label: 'Test Seller One', sales_count: 120, total_minor: 987_654_321, profit_minor: 123_456_789 }],
  day: [{ key: '2026-10-19', label: '2026-10-19', period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', sales_count: 4, total_minor: 987_654_321, profit_minor: 123_456_789 }],
  category: [{ key: 'c1', label: 'Test Cables and wires', sales_count: 4, total_minor: 987_654_321, profit_minor: 123_456_789 }],
  item: [
    { key: 'p1', label: LONG_ITEM, sales_count: 3, total_minor: 987_649_321, profit_minor: 123_455_789 },
    { key: 'p2', label: 'Test Charger', sales_count: 1, total_minor: 5_000, profit_minor: 1_000 },
  ],
};
Object.assign(retail, {
  salesSummary: (q: SalesSummaryQuery): Promise<SalesSummary> => Promise.resolve({
    group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false, items: levels[q.level] ?? [],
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
