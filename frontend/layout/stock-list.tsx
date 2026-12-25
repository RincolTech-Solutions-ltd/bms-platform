import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { retail, type AllBranchesStock, type StockRow, type StockSummary, type StockSummaryQuery } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { StockPage } from '../src/areas/staff/retail/stock';
import { allBranchesKey } from '../src/areas/staff/retail/stock-elsewhere';
import { waitingKey } from '../src/areas/staff/retail/stocktake-waiting';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { OfflineProvider, type Offline } from '../src/offline/offline-context';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page stock-list.layout.test.ts lays out in a real browser (issue #1395, ADR-216): the whole My stock screen as the staff
// layout draws it, the one-row top bar, the list header and the bottom tabs, with ?count= items in the query cache. ?shop=one is
// one shop with a long name, else every shop is chosen; ?role=sales a seller, whose answer carries no buying price; ?waiting=1 has
// counts waiting for the owner; ?offline=1 no server and a sale waiting; ?view=grouped the list by shop, then category. ?font= scales the root font size as a phone's large text
// setting does, ?theme=dark draws the dark theme. The network is off, so nothing is fetched. Every name is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual list anyway */ }
onlineManager.setEventListener(() => undefined);
onlineManager.setOnline(false);

const role = query.get('role') === 'sales' ? 'sales' : 'admin';
const base = mockMe(role);
const me = {
  ...base,
  branches: (base.branches ?? []).map((b, i) => (i === 0 ? { ...b, name: 'Another test shop with a rather long name on the main road', logo_url: null } : b)),
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
const second = me.branches?.[1]?.id ?? '';

// The first lines are the hard ones, as on Prices and stock: a long name, seven figure prices, none left, below zero.
const hard: Partial<StockRow>[] = [
  { description: 'Test inverter 5 kVA', qty: '4.000', sell_minor: 1250000, cost_minor: 1100000 },
  { description: 'Test extension cable 4 way with switches, heavy duty, 5 metres, white', qty: '1127.000', sell_minor: 18000, cost_minor: 12500 },
  { description: 'Test LED bulb 9W', qty: '0.000', sell_minor: 4500, cost_minor: 3200 },
  { description: 'Test socket', qty: '-2.000', sell_minor: 7000, cost_minor: 5000 },
];
const rows: StockRow[] = Array.from({ length: Number(query.get('count') ?? '300') }, (_, i) => {
  const r = { description: `Test item ${i + 1}`, qty: `${((i * 7) % 90) + 1}.000`, unit: 'piece', sell_minor: 5000 + i * 100, cost_minor: 3000 + i * 100, ...hard[i] };
  const row: StockRow = { product_id: `p${i}`, code: `TST-${String(i + 1).padStart(4, '0')}`, category: 'Test Lighting', negative: r.qty.startsWith('-'), ...r };
  // The server sends no buying price without retail.profit.read.
  if (role === 'sales') delete row.cost_minor;
  return row;
});
const everywhere = (of: StockRow[]): AllBranchesStock => ({
  branches: [{ id: shop, code: 'TS1', name: 'Test Shop One' }, { id: second, code: 'TS2', name: 'Another shop with a rather long name on the main road' }],
  closed_branches: 0,
  items: of.map(({ qty, ...r }) => ({ ...r, total_qty: qty, balances: [{ branch_id: shop, qty, negative: r.negative }, { branch_id: second, qty: '0.000', negative: false }] })),
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
client.setQueryData(['retail', 'categories'], ['Test Lighting', 'Test Cables and wires', 'Test Fittings and switches', 'Test Solar panels'].map((name, i) => ({ id: `c${i}`, name, active: true, product_count: 3 + i * 7, version: 1 })));
client.setQueryData(['retail', 'stocked-branches'], [shop, second]);
if (query.get('waiting') === '1') {
  client.setQueryData(waitingKey, [1, 2].map((n) => ({ id: `w${n}`, branch_id: shop, branch_name: 'Test Shop One', counted_by_name: `Test Person 0${n}`, created_at: '2026-12-20T08:00:00Z', lines_total: 4, lines_differ: 1 })));
}
// The whole list and a category of it, then the ids of the items that are low and out (issue #1512), read after them.
for (const [categoryId, of] of [['', rows], ['c0', rows.slice(0, 13)]] as const) {
  client.setQueryData(['retail', 'stock', shop, '', categoryId, false, '', false], of);
  client.setQueryData(allBranchesKey({ query: '', categoryId, negativeOnly: false, level: '', includeClosed: false, includeInactive: false }), everywhere(of));
}
for (const at of [shop, 'all-branches']) {
  for (const [level, of] of [['low', rows.slice(4, 24)], ['out', rows.slice(2, 4)]] as const) {
    client.setQueryData(['retail', 'stock-level', at, level, '', false, false], { at: Date.now(), ids: of.map((r) => r.product_id ?? '') });
  }
}

// Grouped: stand-ins for the summary and for the items under it, the only reads that run with the network off.
if (query.get('view') === 'grouped') {
  localStorage.setItem(`bms.listView.stock.${me.user_id ?? 'staff'}`, 'grouped');
  client.setQueryDefaults(['retail', 'stock'], { networkMode: 'always' });
  client.setQueryDefaults(['retail', 'stock-level'], { networkMode: 'always' });
  Object.assign(retail, {
    stockSummary: (q: StockSummaryQuery) => Promise.resolve({
      group_by: q.level, levels: q.chain, currency: 'UGX', has_more: false,
      items: q.level === 'branch'
        ? [shop, second].map((key, i) => ({ key, label: i === 0 ? 'Test Shop One' : 'Test Shop Two', items_count: 300, negative_count: i, value_minor: 9_000_000, cost_minor: 7_000_000 }))
        : Array.from({ length: 14 }, (_, i) => ({ key: `c${i}`, label: `Test category ${i + 1}`, items_count: 20, negative_count: 0, value_minor: 600_000, cost_minor: 400_000 })),
    } as unknown as StockSummary),
    listStock: (q: { level?: string }) => Promise.resolve(q.level === undefined ? rows : []),
    listStockAllBranches: (q: { level?: string }) => Promise.resolve(everywhere(q.level === undefined ? rows : [])),
  });
}

const down = query.get('offline') === '1';
const sale = { id: '00000000-0000-4000-8000-000000000501', scope: 'layout', key: 'layout-1', occurredAt: '2026-12-20T08:00:00Z', branchId: shop, branchName: 'Test Shop One', method: 'cash', totalMinor: 12000, lines: [], provisionalNo: 'OFF-00000501', state: 'queued', attempts: 0, nextAttemptAt: 0 };
const synced = { items: down ? [sale] : [], syncing: false, needsSignIn: false };
const offline = {
  manager: true,
  othersWaiting: 0,
  connectivity: { online: () => !down, subscribe: () => () => undefined },
  engine: { subscribe: () => () => undefined, snapshot: () => synced },
} as unknown as Offline;
const ignore = () => undefined;

function Page() {
  const [branch, setBranch] = useState(query.get('shop') === 'one' ? shop : ALL_BRANCHES);
  return (
    <StaffContext.Provider value={{ me, branch, chooseBranch: setBranch }}>
      <OfflineProvider value={offline}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={setBranch} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
              <StockPage />
            </div>
            <StaffTabBar me={me} />
          </div></div></div>
        </TourProvider>
      </OfflineProvider>
    </StaffContext.Provider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/stock')}>
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  </RouterContextProvider>,
);
