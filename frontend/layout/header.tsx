import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { MenuShop } from '../src/areas/staff/branch-picker';
import { ExportButton } from '../src/app/ui/ExportButton';
import { StaffBar } from '../src/areas/staff/route';
import { OfflineProvider, type Offline } from '../src/offline/offline-context';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter, trailRouter } from './router';

// The page header.layout.test.ts lays out in a real browser (issue #603): the staff top bar of an owner on Prices and stock, with
// a long branch name, on a laptop the Ask button (?ask=1: Ask BMS on; its name is How do I...? either way) and its New dot, under the app's own stylesheets.
// ?font= scales the root font size as a phone's large text setting does. Since issue #605 the bar also holds the sync
// indicator of a person who sells offline (?sync= online, offline or syncing; ?waiting= the sales queued, ?failed= how many of them failed, ?signin=1 an expired sign-in, ?gone=1 all of them discarded) and the branch (?branch=).
// Issue #1505: ?branch= and ?code= name the shop at the top of the side menu, and ?trail=1 stands on Add expense, four pages deep.
// Issue #1526: ?export=1 puts a page's Export in the phone's bar, and ?shops=1 is a business of one shop.
// Every name is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const owner = mockMe('admin');
const me = {
  ...owner,
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  ...(query.get('shops') === '1' ? { all_branches: false } : {}),
  branches: (owner.branches ?? []).slice(0, Number(query.get('shops') ?? '9')).map((b, i) => (i === 0 ? { ...b, name: query.get('branch') ?? 'Nakawa Market Road Wholesale and Retail Shop', ...(query.get('code') ? { code: query.get('code') } : {}), logo_url: null } : b)),
} as unknown as Me;
const branch = me.branches?.[0]?.id ?? null;
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(ASK_STATUS_KEY, { enabled: query.get('ask') === '1', revision: 'layout' });
// A manager who sells offline always has the sync indicator: ?sync= is online (the default), offline or syncing, and ?waiting=
// the number of sales queued on the phone.
const sync = query.get('sync') ?? 'online';
const queued = Array.from({ length: Number(query.get('waiting') ?? '0') }, (_, i) => ({
  id: `00000000-0000-4000-8000-00000000050${i}`,
  scope: 'layout',
  key: `layout-${i}`,
  occurredAt: `2026-10-26T08:0${i}:00Z`,
  branchId: branch,
  branchName: 'Test Branch A',
  method: 'cash',
  totalMinor: 12000,
  lines: [],
  provisionalNo: `OFF-0000050${i}`,
  state: query.get('gone') === '1' ? 'discarded' : i < Number(query.get('failed') ?? '0') ? 'failed' : 'queued',
  attempts: 0,
  nextAttemptAt: 0,
}));
const snapshot = { items: queued, syncing: sync === 'syncing', needsSignIn: query.get('signin') === '1' };
const offline = {
  manager: true,
  connectivity: { online: () => sync !== 'offline', subscribe: () => () => undefined },
  engine: { subscribe: () => () => undefined, snapshot: () => snapshot, load: async () => undefined },
} as unknown as Offline;
const router = query.get('trail') === '1'
  ? await trailRouter([['/staff', 'Home'], ['/staff/retail', 'Retail'], ['/staff/retail/expenses', 'Expenses'], ['/staff/retail/expenses/new', 'Add expense']])
  : layoutRouter('/staff/retail/prices-and-stock');
// A page figure loaded two days ago, so the offline banner (?sync=offline) says its longest time, "Figures are from 31 Oct at 09:30" (issue #763).
client.setQueryData(['retail', 'home', 'layout'], { sales: 1 }, { updatedAt: Date.now() - 2 * 86_400_000 });
function PageFigures() {
  useQuery({ queryKey: ['retail', 'home', 'layout'], queryFn: () => new Promise(() => undefined), staleTime: Infinity });
  return null;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={offline}>
          <TourProvider me={me} saveProgress={false}>
            <div className="app-shell"><div className="app-content"><div className="nav-layout">
              {/* On a laptop the sidebar takes its room beside the bar. */}
              {window.innerWidth >= 720 && <div className="side-nav"><MenuShop me={me} branch={branch} role="Administrator" onChoose={() => undefined} /></div>}
              <div className="nav-layout-main">
                <StaffBar me={me} branch={branch} onBranch={() => undefined} onSignOut={() => undefined} />
                <PageFigures />
                {query.get('export') === '1' && <ExportButton exportKey="retail.export.sales" params={{}} what="the sales on screen" />}
              </div>
            </div></div></div>
          </TourProvider>
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
