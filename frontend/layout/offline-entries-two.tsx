import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, retail, type Advance, type Product, type Sale } from '../src/api/retail';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { setAccessToken } from '../src/auth/session';
import { StaffContext } from '../src/areas/staff/context';
import { AdvanceForm, RepaymentForm } from '../src/areas/staff/retail/advances';
import { PriceForm } from '../src/areas/staff/retail/catalogue-products';
import { PaySaleAction } from '../src/areas/staff/retail/sale-actions';
import { OfflineProvider } from '../src/offline/offline-context';
import { testOffline } from '../src/offline/test-kit';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page offline-entries-two.layout.test.ts drives in a real browser (issue #1055, ADR-152): the real New advance, Repay,
// Change price and Record payment forms with the phone offline and one outbox. The advance and repayment drafts are put in
// the tab as a form leaves them; the open advance and the people are the lists the phone keeps. The outbox sends to /api with
// each entry's own headers (a price change's If-Match), which the test answers from a local server that records each key once.
// window.goOnline() turns the connection on and syncs three times; window.outbox() says what is on the phone. Invented names.

Object.assign(retail, createMockRetail());
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const uid = me.user_id ?? '';
const today = businessToday();
setAccessToken('layout-token');

const draft = (name: string, key: string, value: unknown) => {
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key, draft: value }));
  // Typed in, not only looked at: a payment form keeps nothing of a draft nobody changed (issue #1551).
  sessionStorage.setItem(`retail-draft-busy:${name}`, '1');
};
draft(`advance:${uid}:${branch}`, 'k-advance-1055', { date: today, partyId: 'o-1055', takenById: '', principal: '50000', purpose: 'Test float' });
draft(`repayment:${uid}:${branch}`, 'k-repayment-1055', { date: today, advanceId: 'a-1055', method: 'cash', amount: '20000' });
draft(`sale-pay:${uid}:s-1055:part`, 'k-pay-1055', { amount: '1000', method: 'cash', paidOn: today });

const soap = { id: 'p-1055', code: 'TST-1055', description: 'Test Offline Soap', category: 'Test Soaps', unit: 'pc', sell_minor: 1500, cost_minor: 1000, version: 3, active: true } as Product;
const advance = { id: 'a-1055', advance_no: 'RA00001055', party_name: 'Test Owner 1055', branch_id: branch, principal_minor: 50000, balance_minor: 50000, business_date: today } as Advance;
const sale = { id: 's-1055', sale_no: 'RS-1055', branch_id: branch, payment_method: 'credit', status: 'completed', total_minor: 3000, paid_minor: 0, balance_minor: 3000, sale_date: daysBefore(today, 1) } as Sale;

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
// The lists as the phone keeps them, never fetched again here (the fabricated adapter has no such advance).
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'cash-parties'], [{ id: 'o-1055', name: 'Test Owner 1055', kind: 'owner', active: true }]);
client.setQueryData(['retail', 'advances', 'open'], [advance]);
client.setQueryData(['retail', 'price-history', soap.id], []);
createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/advances')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={offline}>
          <div className="app-shell"><div className="app-content"><main className="rt">
            <h1>New advance</h1>
            <section id="advance"><AdvanceForm branchId={branch} /></section>
            <h1>Repay</h1>
            <section id="repay"><RepaymentForm branchId={branch} /></section>
            <h1>Items</h1>
            <section id="price"><PriceForm product={soap} onSaved={() => undefined} onCancel={() => undefined} /></section>
            <h1>Sale</h1>
            <section id="pay"><PaySaleAction sale={sale} read={{ data: undefined, dataUpdatedAt: 0 }} /></section>
          </main></div></div>
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
