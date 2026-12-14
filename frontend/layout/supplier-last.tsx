import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, retail, type Product } from '../src/api/retail';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { RestockForm } from '../src/areas/staff/retail/restock';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page supplier-last.layout.test.ts lays out in a real browser (issue #1045): Buy stock with two lines and no supplier yet,
// the Supplier last, right before Save, with a long supplier name in its list (the shared data picker since issue #1049).
// Nothing is fetched: the retail adapter is the mock. Every name and amount is invented.

Object.assign(retail, createMockRetail());
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const flour: Product = { id: 'p1', code: 'T-FLOUR', description: 'Test maize flour in the large sacks for the shop', unit: 'sack', cost_minor: 98_500, sell_minor: 123_000, active: true };
const oil: Product = { id: 'p2', code: 'T-OIL', description: 'Test cooking oil', unit: 'tin', cost_minor: 45_600, sell_minor: 59_900, active: true };
const draft = {
  supplierId: '', purchasedOn: businessToday(), method: 'cash' as const,
  lines: [
    { product: flour, cost: '98500', sell: '123000', qtyByBranch: { [branch]: '7' } },
    { product: oil, cost: '45600', sell: '59900', qtyByBranch: { [branch]: '12' } },
  ],
};
sessionStorage.clear();
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'suppliers'], [
  { id: 's1', name: 'Test Supplier 01 Wholesale Traders of the Kampala Road Market', active: true, version: 1 },
  { id: 's2', name: 'Test Supplier 02', active: true, version: 1 },
  // Issue #1049: listed out of order, so the picker's A to Z is seen.
  { id: 's3', name: 'Test Alpha Depot', active: true, version: 1 },
]);

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/restock')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content">
          <main className="rt" data-testid="form"><RestockForm initial={draft} draftName="layout-supplier-last" /></main>
        </div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
