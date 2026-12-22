import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { AllBranchesStock, StockRow } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { ShopHere } from '../src/areas/staff/branch-picker';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { HowDoILink } from '../src/areas/staff/help/how-do-i';
import { PricesAndStockPage } from '../src/areas/staff/retail/prices-and-stock';
import { allBranchesKey } from '../src/areas/staff/retail/stock-elsewhere';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { OfflineProvider, type Offline } from '../src/offline/offline-context';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page prices-and-stock.layout.test.ts lays out in a real browser (issue #1384): Prices and stock as the staff layout draws it,
// under the top bar, How do I? and the shop label and over the bottom tabs, with ?count= items in the query cache. ?role=sales is a
// seller, whose answer carries no buying price; ?all=1 chooses every shop. ?font= scales the root font size as a phone's large text
// setting does, ?theme=dark draws the dark theme. The network is off, so a search is the phone's own. Every name is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
onlineManager.setEventListener(() => undefined);
onlineManager.setOnline(false);

const role = query.get('role') === 'sales' ? 'sales' : 'admin';
// ?lists=1: price lists are on, which adds a line over the list.
const me = { ...mockMe(role), ...(query.get('lists') === '1' ? { module_capabilities: { retail: ['price_lists'] } } : {}), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const all = query.get('all') === '1';
const branch = all ? ALL_BRANCHES : (me.branches?.[0]?.id ?? '');

// The first lines are the hard ones: a long name, seven figure prices, none left, no prices yet, sold below cost, below zero, a part.
const hard: Partial<StockRow>[] = [
  { description: 'Test inverter 5 kVA', qty: '4.000', sell_minor: 1250000, cost_minor: 1100000 },
  { description: 'Test extension cable 4 way with switches, heavy duty, 5 metres, white', qty: '1127.000', sell_minor: 18000, cost_minor: 12500 },
  { description: 'Test LED bulb 9W', qty: '0.000', sell_minor: 4500, cost_minor: 3200 },
  { description: 'Test wall bracket', qty: '127.000', sell_minor: 0, cost_minor: 0, standard_pack: { unit: 'Carton', factor: '24.000' } },
  { description: 'Test tube light 4 ft', qty: '8.000', sell_minor: 9000, cost_minor: 11000, reserved_qty: '5.000' },
  { description: 'Test solar panel 400W', qty: '3.000', sell_minor: 8500000, cost_minor: 7250000 },
  { description: 'Test cable', qty: '2.500', unit: 'metre', sell_minor: 3000, cost_minor: 2100 },
  { description: 'Test socket', qty: '-2.000', sell_minor: 7000, cost_minor: 5000 },
];
const rows: StockRow[] = Array.from({ length: Number(query.get('count') ?? '30') }, (_, i) => {
  const r = { description: `Test item ${i + 1}`, qty: `${(i * 7) % 90}.000`, unit: 'piece', sell_minor: 5000 + i * 100, cost_minor: 3000 + i * 100, ...hard[i] };
  const row: StockRow = { product_id: `p${i}`, code: `TST-${String(i + 1).padStart(4, '0')}`, category: 'Test Lighting', negative: r.qty.startsWith('-'), ...r };
  // The server sends no buying price without retail.profit.read.
  if (role === 'sales') delete row.cost_minor;
  return row;
});
const shops = [
  { id: 's1', code: 'TS1', name: 'Test Shop One' },
  { id: 's2', code: 'TS2', name: 'Another shop with a rather long name on the main road' },
];
const everywhere: AllBranchesStock = {
  branches: shops,
  closed_branches: 0,
  items: rows.map(({ qty, reserved_qty, ...r }) => ({ ...r, total_qty: qty, balances: [{ branch_id: 's1', qty, negative: r.negative, reserved_qty }, { branch_id: 's2', qty: '0.000', negative: false }] })),
};

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(ASK_STATUS_KEY, { enabled: false, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
client.setQueryData(['retail', 'stock', branch, '', '', false, '', false], rows);
client.setQueryData(allBranchesKey({ query: '', categoryId: '', negativeOnly: false, level: '', includeClosed: false, includeInactive: false }), everywhere);
// The top bar of a person who sells offline, with its sync indicator, is the tallest one.
const synced = { items: [], syncing: false, needsSignIn: false };
const offline = {
  manager: true,
  connectivity: { online: () => true, subscribe: () => () => undefined },
  engine: { subscribe: () => () => undefined, snapshot: () => synced },
} as unknown as Offline;
const path = '/staff/retail/prices-and-stock';
const ignore = () => undefined;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(path)}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}>
        <OfflineProvider value={offline}>
          <TourProvider me={me} saveProgress={false}>
            <div className="app-shell"><div className="app-content"><div className="nav-layout">
              <div className="nav-layout-main">
                <StaffBar me={me} branch={branch} onBranch={ignore} onSignOut={ignore} />
                <div className="crumb-row"><HowDoILink pathname={path} me={me} /></div>
                <ShopHere me={me} branch={branch} onChoose={() => true} />
                <PricesAndStockPage />
              </div>
              <StaffTabBar me={me} />
            </div></div></div>
          </TourProvider>
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
