import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { retail, type SalesSummary, type SalesSummaryQuery } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { AllSales } from '../src/areas/staff/retail/sales';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sales-all-items.layout.test.ts lays out in a real browser (issue #1616): the real All sales screen on All items, one shop
// at the top. The big amount is the Paid by total, then one row per item: the name, the quantity and the profit in the muted line,
// the amount on the right. The first item has a 60 character name and the widest amount. The answers come from a stand-in for the
// sales summary, so the page asks no server. Every name and figure is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
try { localStorage.clear(); } catch { /* a blocked storage opens the same way */ }
window.history.replaceState(null, '', `${window.location.pathname}?by=items`);

const LONG_ITEM = 'Test twin and earth copper cable 2.5mm, grey, 100 metre roll';
const items: SalesSummary['items'] = [
  { key: 'p1', label: LONG_ITEM, sales_count: 30, quantity: '1250.500', total_minor: 987_649_321, profit_minor: 123_455_789 },
  ...Array.from({ length: 11 }, (_, i) => ({ key: `p${i + 2}`, label: `Test Item ${i + 2}`, sales_count: 3, quantity: `${12 - i}`, total_minor: 5_000 * (12 - i), profit_minor: 1_000 * (12 - i) })),
];
const total = items.reduce((n, g) => n + (g.total_minor ?? 0), 0);
const profit = items.reduce((n, g) => n + (g.profit_minor ?? 0), 0);
const levels: Record<string, SalesSummary['items']> = {
  method: [{ key: 'cash', label: 'Cash', sales_count: 120, total_minor: total, profit_minor: profit }],
  item: items,
  seller: [{ key: 'u1', label: 'Test Seller One', sales_count: 120, total_minor: total, profit_minor: profit }],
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
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
        <div className="app-shell"><div className="app-content"><main>
          <AllSales />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
