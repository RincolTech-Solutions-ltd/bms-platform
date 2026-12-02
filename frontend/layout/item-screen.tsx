import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Product } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { ProductPicker } from '../src/areas/staff/retail/ui';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page item-screen.layout.test.ts lays out in a real browser (issue #996): Record a sale with the staff bar, the title, a line
// of help and the item search, which on a phone opens the full screen item picker. The matches are put in the query cache under the
// term the test types, so nothing is asked of a server. Every item is invented.

const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const items: Product[] = Array.from({ length: 14 }, (_, i) => ({
  id: `id-${i}`,
  code: `TST-${String(i + 1).padStart(4, '0')}`,
  description: i % 4 === 0 ? `Test Energy Saving Bulb With A Long Name ${i}W` : `Test item ${i + 1}`,
  unit: 'piece',
  category: 'Test Lighting',
  sell_minor: 1000 * (i + 1),
  active: true,
  qty: i === 1 ? '0.000' : i === 2 ? '3.000' : '40.000',
  low_stock_level: '5.000',
}));
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'products', branch, 'test'], items);
const router = layoutRouter('/staff/retail/sell');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main rt">
            <header className="staff-bar"><div className="staff-bar-top"><strong>Test Shop Ntinda</strong></div></header>
            <h1>Record a sale</h1>
            <ProductPicker id="sale-search" branchId={branch} showPrice warnStock onAdd={() => undefined} />
            <p className="hint">Test line of help under the search.</p>
          </div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
