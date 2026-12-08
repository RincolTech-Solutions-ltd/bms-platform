import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, retail, type StockRow } from '../src/api/retail';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { setAccessToken } from '../src/auth/session';
import { StaffContext } from '../src/areas/staff/context';
import { AdvanceForm, RepaymentForm } from '../src/areas/staff/retail/advances';
import { StocktakePage } from '../src/areas/staff/retail/stocktake';
import { OfflineProvider } from '../src/offline/offline-context';
import { testOffline } from '../src/offline/test-kit';
import { rememberOnline } from '../src/offline/connectivity';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page offline-counts.layout.test.ts drives in a real browser (issue #1055, last slice, ADR-154): the real Count stock,
// New advance and Repay forms with the phone offline and one outbox. The count sheet, the people and the open advances are the
// lists the phone keeps; the advance draft is put in the tab as a form leaves it. The outbox sends to /api with each entry's
// key, which the test answers from a local server that records each key once and makes an advance once under its temporary
// id. window.goOnline() turns the connection on and syncs three times; window.outbox() says what is on the phone. Invented.

Object.assign(retail, createMockRetail());
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const uid = me.user_id ?? '';
const today = businessToday();
setAccessToken('layout-token');
// A phone that counts has been online with this app: the server's time of its last answered ping, an hour ago.
rememberOnline(new Date(Date.now() - 3_600_000).toUTCString());

sessionStorage.setItem(`retail-draft:advance:${uid}:${branch}`, JSON.stringify({ key: 'k-adv-1055', draft: { date: today, partyId: 'o-1055', takenById: '', principal: '30000', purpose: 'Test float' } }));

const sheet: StockRow[] = [
  { product_id: 'p-1055', code: 'TST-1055', description: 'Test Count Soap', unit: 'pc', qty: '10' },
  { product_id: 'p-1056', code: 'TST-1056', description: 'Test Count Rice', unit: 'kg', qty: '4' },
];

const offline = testOffline(me, {
  online: false,
  deps: {
    send: async (item) => {
      const r = await fetch(item.entry?.path ?? '/api/v1/retail/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(item.entry?.headers ?? {}), 'Idempotency-Key': item.key },
        body: JSON.stringify(item.entry?.body ?? item.request),
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    },
  },
});
Object.assign(window, {
  goOnline: async () => {
    offline?.connectivity.set(true);
    for (let n = 0; n < 3; n++) await offline?.engine.syncNow();
  },
  outbox: () => (offline?.engine.snapshot().items ?? []).map((i) => `${i.entry?.kind ?? 'sale'}:${i.state}`),
});
// The lists as the phone keeps them, never fetched again here.
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'stock', branch, '', false], sheet);
client.setQueryData(['retail', 'cash-parties'], [{ id: 'o-1055', name: 'Test Owner 1055', kind: 'owner', active: true }]);
client.setQueryData(['retail', 'advances', 'open'], []);
createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/stocktake')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={offline}>
          <div className="app-shell"><div className="app-content"><main className="rt">
            <section id="count"><StocktakePage /></section>
            <h1>New advance</h1>
            <section id="advance"><AdvanceForm branchId={branch} /></section>
            <h1>Repay</h1>
            <section id="repay"><RepaymentForm branchId={branch} /></section>
          </main></div></div>
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
