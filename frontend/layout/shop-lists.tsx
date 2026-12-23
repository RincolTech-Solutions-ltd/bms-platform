import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { retail, type Customer, type Product } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { PageTop } from '../src/areas/staff/page-menu';
import { BuyersPage } from '../src/areas/staff/retail/catalogue-people';
import { ProductsPage } from '../src/areas/staff/retail/catalogue-products';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { OfflineProvider, type Offline } from '../src/offline/offline-context';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page shop-lists.layout.test.ts lays out in a real browser (issue #1402): a shop list as the staff layout draws it, under the
// one-row bar and the list header. ?page= names it: items or buyers (Customers who owe). ?count= is how many rows its list has, 0
// for an empty one; ?shop=all chooses every shop; ?role=sales is a seller. ?font= scales the root font size as a phone's large text
// setting does. The reads are stand-ins; nothing else is fetched. Every name, number and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual list anyway */ }
onlineManager.setEventListener(() => undefined);
onlineManager.setOnline(false);

const base = mockMe(query.get('role') === 'sales' ? 'sales' : 'admin');
const me = {
  ...base,
  module_capabilities: { retail: ['price_lists', 'customer_accounts'] },
  branches: (base.branches ?? []).map((b, i) => (i === 0 ? { ...b, name: 'Another test shop with a rather long name on the main road', logo_url: null } : b)),
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
const count = Number(query.get('count') ?? '120');
const long = 'Test extension cable 4 way with switches, heavy duty, 5 metres, white';
const products = (n: number): Product[] => Array.from({ length: n }, (_, i) => ({
  id: `p${i}`, code: `TST-${i}`, description: i === 1 ? long : `Test item ${i + 1}`, category: i % 2 ? 'Test Fittings and switches' : 'Test Lighting', category_id: `c${i % 2}`, unit: 'piece',
  qty: i === 2 ? '0.000' : `${1127 - i * 3}.000`, sell_minor: i === 0 ? 1_250_000 : 4500 + i * 100, active: true,
  packs: i === 3 ? [{ id: 'k3', unit_id: 'u2', unit: 'Carton', factor: '24.000', active: true, standard: true }] : [],
}));
const customers: Customer[] = Array.from({ length: count }, (_, i) => ({ id: `b${i}`, name: i === 1 ? 'Test Buyer 02 Hardware and Building Supplies Limited' : `Test Buyer ${String(i + 1).padStart(2, '0')}`, contact: `+2567000000${String(i % 100).padStart(2, '0')}`, balance_minor: i % 3 === 2 ? 0 : 103_500 + i * 1000, version: 1 }));

Object.assign(retail, {
  listCatalogue: ({ categoryId }: { categoryId?: string }) => Promise.resolve({ items: products(categoryId ? Math.min(13, count) : count) }),
  listCustomerPage: () => Promise.resolve({ items: customers }),
});
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryDefaults(['retail', 'catalogue', 'products'], { networkMode: 'always' });
client.setQueryDefaults(['retail', 'catalogue', 'buyers'], { networkMode: 'always' });
client.setQueryData(['retail', 'catalogue', 'categories'], ['Test Lighting', 'Test Fittings and switches', 'Test Cables and wires', 'Test Solar panels'].map((name, i) => ({ id: `c${i}`, name, active: true, product_count: 13 + i * 7, version: 1 })));
client.setQueryData(['retail', 'customer-groups'], []);
client.setQueryData(['retail', 'price-lists'], []);
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
const quiet = { items: [], syncing: false, needsSignIn: false };
const offline = { manager: true, othersWaiting: 0, connectivity: { online: () => true, subscribe: () => () => undefined }, engine: { subscribe: () => () => undefined, snapshot: () => quiet } } as unknown as Offline;
const ignore = () => undefined;

const PAGES: Record<string, { path: string; page: ReactElement }> = {
  items: { path: '/staff/retail/catalogue/products', page: <ProductsPage /> },
  buyers: { path: '/staff/retail/catalogue/buyers', page: <BuyersPage /> },
};
const { path, page } = PAGES[query.get('page') ?? 'items'] as { path: string; page: ReactElement };

function Screen() {
  const [branch, setBranch] = useState(query.get('shop') === 'all' ? ALL_BRANCHES : shop);
  return (
    <StaffContext.Provider value={{ me, branch, chooseBranch: setBranch }}>
      <OfflineProvider value={offline}>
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
      </OfflineProvider>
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
