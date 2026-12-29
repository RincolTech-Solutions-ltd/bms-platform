import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { StockSummary, StockSummaryGroup } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { writeChainOf, writeView } from '../src/areas/staff/retail/list-chain-state';
import { StockPage } from '../src/areas/staff/retail/stock';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page stock-grouped.layout.test.ts lays out in a real browser (issue #1397): Stock, Grouped, as the staff layout draws it, under
// the top bar and over the bottom tabs, with its groups in the query cache. ?role=sales is a person the server sends no amount.
// ?font= scales the root font size as a phone's large text setting does. The network is off. Every name and figure is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
onlineManager.setEventListener(() => undefined);
onlineManager.setOnline(false);

const role = query.get('role') === 'sales' ? 'sales' : 'admin';
const me = { ...mockMe(role), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
writeView(me.user_id ?? 'staff', 'stock', 'grouped');
// ?one=1: one shop chosen at the top; ?first=shop: the shops first, then the categories inside each.
const one = query.get('one') === '1';
const chain: ('category' | 'branch')[] = query.get('first') === 'shop' ? ['branch', 'category'] : ['category', 'branch'];
writeChainOf(me.user_id ?? 'staff', 'stock', chain);
const branch = one ? (me.branches?.[0]?.id ?? '') : ALL_BRANCHES;

const group = (key: string, label: string, over: Partial<StockSummaryGroup> = {}): StockSummaryGroup => {
  const g = { key, label, items_count: 13, negative_count: 0, value_minor: 1_500_000, cost_minor: 1_000_000, no_buying_price_count: 0, no_selling_price_count: 0, ...over };
  // The server sends no amount without retail.profit.read.
  if (role === 'sales') return { key, label, items_count: g.items_count, negative_count: g.negative_count };
  return g;
};
const most = { value_minor: 999_999_999, cost_minor: 999_999_999 };
const total = group('all', 'All', { ...most, items_count: 1127, no_buying_price_count: 2 });
const categories = [
  group('c0', 'Test batteries', most),
  group('c1', 'Test extension cables, sockets, switches and surge guards for the workshop', { ...most, items_count: 1127, no_buying_price_count: 12, no_selling_price_count: 4, negative_count: 3 }),
  ...Array.from({ length: 38 }, (_, i) => group(`c${i + 2}`, `Test category ${i + 2}`)),
];
const shops = [group('s1', 'Test Shop One', most), group('s2', 'Another shop with a rather long name on the main road', most)];

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const filter = { query: '', categoryId: '', negativeOnly: false, level: '', includeClosed: false, includeInactive: false };
const level = (name: 'category' | 'branch', chosen: Record<string, string>, items: StockSummaryGroup[], order = chain) => {
  const levels = one ? ['category'] : order;
  const page: StockSummary = { group_by: name, levels, currency: 'UGX', items, total, closed_branches: chosen.branchId ? 0 : 1, inactive_items: 2, has_more: false };
  client.setQueryData(['retail', 'stock', 'summary', name, levels, filter, chosen], { pages: [page], pageParams: [undefined] });
};
level('category', one ? { branchId: branch } : {}, categories);
level('category', { branchId: 's2' }, categories);
level('branch', {}, shops);
level('branch', { categoryId: 'c0' }, shops);
level('branch', { categoryId: 'c1' }, shops);
// By shop, chosen on the page: an order of its own, so an answer of its own. No row of the order before stands in for it (issue #1731).
level('branch', {}, shops, ['branch', 'category']);
client.setQueryData(['retail', 'categories'], []);
client.setQueryData(ASK_STATUS_KEY, { enabled: false, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
const ignore = () => undefined;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/stock')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} />
              <StockPage />
            </div>
            <StaffTabBar me={me} />
          </div></div></div>
        </TourProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
