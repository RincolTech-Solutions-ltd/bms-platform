import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { retail } from '../src/api/retail';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { setAccessToken } from '../src/auth/session';
import { StaffContext } from '../src/areas/staff/context';
import { QuickAddForm } from '../src/areas/staff/retail/quick-add';
import { RestockForm } from '../src/areas/staff/retail/restock';
import { OfflineProvider } from '../src/offline/offline-context';
import { testOffline } from '../src/offline/test-kit';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page offline-new-records.layout.test.ts drives in a real browser (issue #1055, ADR-153): the real Buy stock and Quick add
// forms with the phone offline and one outbox. The lists (categories, units, items, suppliers) are the fabricated retail
// adapter's, as the phone keeps them; the outbox sends to /api, which the test answers from a local server that makes a new
// record once under its temporary id and refuses what names one it has not made. window.goOnline() turns the connection on and
// syncs twice; window.outbox() says what is on the phone. Every name and amount is invented.

Object.assign(retail, createMockRetail());
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
setAccessToken('layout-token');

async function seed() {
  const items = await retail.listProducts({ branchId: branch });
  return { pricesAsOf: new Date(Date.now() - 3_600_000).toISOString(), products: { [branch]: items }, customers: [] };
}

void seed().then((catalogue) => {
  const offline = testOffline(me, {
    online: false,
    catalogue,
    deps: {
      send: async (item) => {
        const r = await fetch(item.entry?.path ?? '/api/v1/retail/sales', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': item.key },
          body: JSON.stringify(item.entry?.body ?? item.request),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      },
    },
  });
  Object.assign(window, {
    branch,
    goOnline: async () => {
      offline?.connectivity.set(true);
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    },
    outbox: () => (offline?.engine.snapshot().items ?? []).map((i) => `${i.entry?.kind ?? 'sale'}:${i.state}`),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root') as HTMLElement).render(
    <RouterContextProvider router={layoutRouter('/staff/retail/restock')}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch }}>
          <OfflineProvider value={offline}>
            <div className="app-shell"><div className="app-content"><main className="rt">
              <h1>Buy stock</h1>
              <RestockForm />
              <h1>Quick add</h1>
              <QuickAddForm />
            </main></div></div>
          </OfflineProvider>
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
});
