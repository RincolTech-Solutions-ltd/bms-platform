import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { PriceList, Product, StockRow } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { watchPageWork } from '../src/app/page-work';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { PriceLists } from '../src/areas/staff/retail/price-lists';
import { PricesAndStockPage } from '../src/areas/staff/retail/prices-and-stock';
import { QuickAddForm } from '../src/areas/staff/retail/quick-add';
import { RecordSale } from '../src/areas/staff/retail/sale';
import { StockLines } from '../src/areas/staff/retail/stock';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { OfflineProvider } from '../src/offline/offline-context';
import type { SavedPriceList } from '../src/offline/price-lists';
import type { Catalogue } from '../src/offline/store';
import { testOffline } from '../src/offline/test-kit';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page staff-prices.layout.test.ts lays out in a real browser (issue #1808, ADR-254): the prices of a list the owner opened to everyone
// who sells. ?page=prices is Prices and stock and ?page=stock My stock, as a seller has them; ?page=sale is Sell on a phone with no network; ?page=lists is the
// owner's Price lists with the switch, one of them with a minimum profit of its own; ?page=add is Quick add, which says how the list stands (?closed=1: closed to
// staff). ?role=admin is the owner, who has the buying price too; ?two=1 opens a second list. ?font= scales the root font size
// as a phone's large text setting does, ?theme=dark draws the dark theme. Nothing is fetched. Every name and figure is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
try { localStorage.clear(); sessionStorage.clear(); } catch { /* a blocked storage starts empty anyway */ }
onlineManager.setEventListener(() => undefined);
onlineManager.setOnline(false);

const at = query.get('page') ?? 'prices';
const role = query.get('role') === 'admin' || at === 'lists' || at === 'add' ? 'admin' : 'sales';
const me = { ...mockMe(role), module_capabilities: { retail: ['price_lists', 'units'] }, tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';

const pack = (product_id: string, unit: string, factor: string, sell_minor: number) => ({ id: `${product_id}-${unit}`, product_id, unit_id: `u-${unit}`, unit, factor, active: true, sell_minor });
const item = (id: string, description: string, unit: string, sell_minor: number, packs: ReturnType<typeof pack>[] = []): Product =>
  ({ id, code: `TST-${id}`, description, unit, unit_id: `u-${unit}`, category: 'Test Lighting', sell_minor, active: true, packs }) as Product;
// The first ones are the hard ones: a long name with two packages, seven figures, an item that is in no list.
const items: Product[] = [
  item('p0', 'Test extension cable 4 way with switches, heavy duty, 5 metres, white', 'piece', 18_000, [pack('p0', 'box', '10.000', 175_000), pack('p0', 'carton', '100.000', 1_700_000)]),
  item('p1', 'Test inverter 5 kVA', 'piece', 1_250_000),
  item('p2', 'Test cable', 'metre', 3_000, [pack('p2', 'roll', '100.000', 280_000)]),
  item('p3', 'Test wall bracket', 'piece', 9_000),
  ...Array.from({ length: 12 }, (_, i) => item(`q${i}`, `Test item ${i + 1}`, 'piece', 5_000 + i * 100)),
];
const price = (product_id: string, unit: string, price_minor: number, min_qty = '0.000') => ({ product_id, unit_id: `u-${unit}`, min_qty, price_minor });
const wholesale: SavedPriceList = {
  id: 'w', name: 'Wholesale', strict: false, staff: true,
  prices: [
    price('p0', 'piece', 16_500), price('p0', 'box', 160_000), price('p0', 'carton', 1_550_000), price('p1', 'piece', 1_190_000),
    price('p2', 'metre', 2_500), price('p2', 'metre', 2_400, '100.000'), ...Array.from({ length: 12 }, (_, i) => price(`q${i}`, 'piece', 4_600 + i * 100)),
  ],
};
const traders: SavedPriceList = { ...wholesale, id: 't', name: 'Test traders price', prices: [price('p0', 'piece', 17_000), price('p2', 'metre', 2_800)] };
const catalogue: Catalogue = { pricesAsOf: new Date().toISOString(), readAt: Date.now(), products: { [branch]: items }, customers: [], priceLists: query.get('two') === '1' ? [wholesale, traders] : [wholesale], listsOff: false };

const rows: StockRow[] = items.map((p, i) => {
  const row: StockRow = { product_id: p.id, code: p.code, description: p.description, category: p.category, unit: p.unit, qty: `${40 + i * 7}.000`, negative: false, sell_minor: p.sell_minor, cost_minor: Math.round((p.sell_minor ?? 0) * 0.7) };
  // The server sends no buying price without retail.profit.read.
  if (role === 'sales') delete row.cost_minor;
  return row;
});
const lists: PriceList[] = [
  { id: 'w', name: 'Wholesale', currency: 'UGX', strict: false, active: true, staff_may_use: query.get('closed') !== '1', current_items: 18, prices_today: 18, version: 3 },
  { id: 'b', name: 'Test Buyer agreed prices', currency: 'UGX', strict: true, active: true, staff_may_use: false, current_items: 4, prices_today: 4, version: 1 },
  { id: 'o', name: 'Test old prices', currency: 'UGX', strict: false, active: false, staff_may_use: false, current_items: 0, prices_today: 0, version: 2 },
];

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(ASK_STATUS_KEY, { enabled: false, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
client.setQueryData(['retail', 'stock', branch, '', '', false, '', false], rows);
client.setQueryData(['retail', 'stocked-branches'], [branch]);
client.setQueryData(['retail', 'price-lists'], lists);
client.setQueryData(['retail', 'profit-bands'], { version: 1, bands: [], sets: [{ id: 's', name: 'Test set', category_ids: [], price_list_ids: ['w'], bands: [{ from_cost_minor: 0, min_profit_minor: 100 }] }] });
client.setQueryData(['retail', 'catalogue', 'categories'], [{ id: 'c1', name: 'General', active: true, version: 1 }]);
client.setQueryData(['retail', 'catalogue', 'units'], [{ id: 'u-piece', name: 'Piece', active: true, version: 1 }]);

const pages = {
  prices: { path: '/staff/retail/prices-and-stock', node: <PricesAndStockPage /> },
  stock: { path: '/staff/retail/stock', node: <main className="rt"><h1>My stock</h1><StockLines data={rows} showCost={role === 'admin'} /></main> },
  sale: { path: '/staff/retail/sell', node: <main className="rt"><RecordSale /></main> },
  add: { path: '/staff/retail/quick-add', node: <main className="rt"><h1>Quick add</h1><QuickAddForm /></main> },
  lists: { path: '/staff/retail/price-lists', node: <main className="rt"><PriceLists /></main> },
};
const { path, node } = pages[at as keyof typeof pages];
const ignore = () => undefined;
watchPageWork();

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(path)}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}>
        <OfflineProvider value={testOffline(me, { online: at !== 'sale', catalogue })}>
          <TourProvider me={me} saveProgress={false}>
            <div className="app-shell"><div className="app-content"><div className="nav-layout">
              <div className="nav-layout-main">
                <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} />
                {node}
              </div>
              <StaffTabBar me={me} />
            </div></div></div>
          </TourProvider>
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
