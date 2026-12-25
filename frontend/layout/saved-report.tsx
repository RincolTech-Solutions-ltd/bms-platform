import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { api, type Me } from '../src/api/client';
import { businessToday, daysBefore } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { ProfitPage } from '../src/areas/staff/retail/profit';
import { OfflineProvider } from '../src/offline/offline-context';
import { accessOf, restore, type ReadEntry } from '../src/offline/read-cache';
import { testOffline } from '../src/offline/test-kit';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page saved-report.layout.test.ts opens in a real browser (issue #976, ADR-133): Daily profit opened with the phone
// offline. `?mode=saved` holds the report saved on the phone two hours ago, so the page shows the "Saved at ..., you are
// offline" line above it; `?mode=online` is the same copy back online before the server answers ("Getting the latest
// figures."); `?mode=none` holds nothing, so the page says nothing is saved. The copy is put back from the phone through
// `restore`, as the app does, so the line knows it is a saved copy. Every name and amount is invented.

const mode = new URLSearchParams(window.location.search).get('mode') ?? 'saved';
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 6);
const offlineMode = mode !== 'online';
onlineManager.setOnline(!offlineMode);
// Back online the copy is always asked for again (#1535): here the server never answers, so the line stays as it is meanwhile.
if (!offlineMode) api.GET = (() => new Promise(() => undefined)) as never;
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
if (mode !== 'none') {
  const key = ['retail', 'profit', 'all', from, today];
  const savedAt = Date.now() - 2 * 3_600_000;
  const data = {
    from, to: today, profit_minor: 345_000,
    rows: [{ date: today, branch_id: branch, sales_minor: 900_000, cost_minor: 555_000, profit_minor: 345_000 }],
  };
  const entry = { queryKey: key, queryHash: JSON.stringify(key), state: { data, dataUpdatedAt: savedAt, dataUpdateCount: 1, error: null, errorUpdateCount: 0, errorUpdatedAt: 0, fetchFailureCount: 0, fetchFailureReason: null, fetchMeta: null, isInvalidated: false, status: 'success', fetchStatus: 'idle' } } as unknown as ReadEntry;
  restore(client, { savedAt, access: accessOf(me), entries: [entry] }, Date.now(), accessOf(me));
}
const offline = testOffline(me, { online: !offlineMode });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/profit')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <OfflineProvider value={offline}>
          <div className="app-shell"><div className="app-content"><main>
            <ProfitPage />
          </main></div></div>
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
