import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, type ExpenseCategory, type Sale } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { setAccessToken } from '../src/auth/session';
import { StaffContext } from '../src/areas/staff/context';
import { ExpenseForm } from '../src/areas/staff/retail/expenses';
import { PayPanel, PaySaleAction, payDraftOf } from '../src/areas/staff/retail/sale-actions';
import { SavingsForm } from '../src/areas/staff/retail/savings';
import { offlineEntry } from '../src/offline/entries';
import { OfflineProvider } from '../src/offline/offline-context';
import { SyncStatus } from '../src/offline/sync-status';
import { testOffline } from '../src/offline/test-kit';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page offline-forms.layout.test.ts opens in a real browser (issue #812): the expense form of
// an administrator, `?mode=offline` with the phone offline (the offline note, then Saved on this phone; with `&done` as on its own page, which has Done), `?mode=online` with the
// real API client posting to /api (the test answers it through a throttled network), and `?mode=sheet` with the sync sheet
// holding a refused expense and one waiting; with `&changing` two more wait
// behind them, and the first of those that wait is being changed; with `&elsewhere` another shop is in use, and Sell holds it; with `&gone`
// too the shop of the entries is not one of this owner's any more.
// `?mode=payment` and `?mode=savings`: the form of an entry of yesterday, or of another suggestion, that is being changed (issue #1815). With `&staff` the person
// may not enter earlier days, with `&refused` it was refused, and with `&old` the payment is of three days ago. The lists are in the query cache. Every name and amount is invented.
// `?mode=closed`: the page of a sale, beside the list, with a refused payment that has no form (issue #1829): the sale owes nothing, with `&covered` another
// payment that waits covers it, and with `&marked` it is being changed in another tab. `&font=1.5`: larger text.

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'offline';
const all = mockMe('admin');
const me = {
  ...all, tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  ...(params.has('gone') ? { is_owner: true, branches: all.branches?.slice(1) } : {}),
  ...(params.has('staff') ? { permissions: all.permissions?.filter((p) => p !== 'retail.entry.backdate') } : {}),
} as unknown as Me;
const branch = all.branches?.[0]?.id ?? '';
const categories: ExpenseCategory[] = [
  { id: 'c1', name: 'Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Fuel', requires_explanation: false, active: true, version: 1 }] },
];
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'expense-categories', true], categories);
client.setQueryData(['retail', 'cash-parties'], []);
setAccessToken('layout-token');
sessionStorage.setItem(`retail-draft:expense:${me.user_id ?? ''}:${branch}`, JSON.stringify({
  key: '00000000-0000-4000-8000-000000000812',
  // Today's date: an earlier day would ask the owner why (ADR-120) and hold the save.
  draft: { date: businessToday(), categoryId: 'c1', itemId: 'i1', partyId: '', amount: '20000', explanation: '' },
}));

const offline = testOffline(me, {
  online: mode !== 'offline',
  deps: {
    send: async (item) => {
      const r = await fetch(item.entry?.path ?? '', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': item.key }, body: JSON.stringify(item.entry?.body) });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    },
  },
});

if (mode === 'sheet' && offline) {
  const at = new Date();
  const made = (key: string, minutes: number, detail: string) => offlineEntry({
    kind: 'expense', key, scope: offline.scope, branchId: branch, branchName: 'Test Shop A', body: { branch_id: branch, amount_minor: 20000 },
    detail, amountMinor: 20000, now: new Date(at.getTime() - minutes * 60_000),
    fix: { to: '/staff/retail/expenses', draftName: `expense:${me.user_id ?? ''}:${branch}`, draft: {} },
  });
  const refused = { ...made('k-refused', 30, 'Transport, Fuel'), state: 'failed' as const, attempts: 1, error: { code: 'validation_failed', message: 'This item is switched off. Choose another one.' } };
  void offline.store.putItem(refused).then(() => offline.store.putItem(made('k-waiting', 10, 'Cleaning, Soap'))).then(async () => {
    if (params.has('changing')) {
      await offline.store.putItem({ ...made('k-waiting', 10, 'Cleaning, Soap'), fixing: ['form-1'] });
      for (const [n, detail] of ['Transport, Boda', 'Rent, Test Shop A'].entries()) await offline.store.putItem(made(`k-more-${n}`, 8 - n, detail));
    }
    await offline.engine.load();
  });
}

document.documentElement.style.fontSize = `${16 * Number(params.get('font') ?? '1')}px`;
const daysAgo = params.has('old') ? 3 : 1;
const takenOn = daysBefore(businessToday(), daysAgo);
const sale = { id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: takenOn, status: 'completed', payment_method: 'credit', total_minor: 90000, balance_minor: 90000, paid_minor: 0, counted_when_paid: true, lines: [] } as unknown as Sale;
const changed = mode === 'payment'
  ? { kind: 'sale-payment' as const, path: '/api/v1/retail/sales/sale-1/payments', name: payDraftOf(me.user_id, 'sale-1', 'part'), body: { amount_minor: 30000, method: 'cash', paid_on: takenOn }, amountMinor: 30000, draft: { amount: '30000', method: 'cash', paidOn: takenOn } }
  : mode === 'savings'
    ? { kind: 'savings' as const, name: `savings:${me.user_id ?? ''}:${branch}`, body: { branch_id: branch, suggestion_token: 't-1' }, draft: { date: businessToday(), amount: '', reason: '', other: '', suggested: 4000 } }
    : null;
const refusal = { state: 'failed' as const, attempts: 1, error: { code: 'validation_failed', message: 'The amount is more than what this sale owes.' } };
if (changed && offline) {
  const { name, draft, ...rest } = changed;
  client.setQueryData(['retail', 'savings-suggestion', branch, businessToday()], { branch_id: branch, business_date: businessToday(), suggestion_token: 't-2', suggested_minor: 9000, available_minor: 40000, daily_profit_minor: 45000, day_expenses_minor: 5000, total_sold_minor: 120000, may_change_amount: true });
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key: 'form-1', draft }));
  sessionStorage.setItem(`retail-draft-busy:${name}`, '1');
  const entry = offlineEntry({ ...rest, key: 'k-1', scope: offline.scope, branchId: branch, branchName: 'Test Shop A', now: new Date(Date.now() - (mode === 'payment' ? daysAgo * 86_400_000 : 0)), fix: { to: '/staff/retail/expenses', draftName: name, draft } });
  void offline.store.putItem({ ...entry, ...(params.has('refused') ? refusal : {}), fixing: ['form-1'] }).then(() => offline.engine.load());
}

if (mode === 'closed' && offline) {
  const paid = (key: string, way: 'part' | 'full', amount: number) => offlineEntry({
    kind: 'sale-payment', path: '/api/v1/retail/sales/sale-1/payments', key, scope: offline.scope, branchId: branch, branchName: 'Test Shop A', now: new Date(), detail: 'sale T-1', amountMinor: amount,
    body: { amount_minor: amount, method: 'mobile_money' }, fix: { to: '/staff/retail/sales/sale-1', draftName: payDraftOf(me.user_id, 'sale-1', way), draft: { amount: String(amount), method: 'mobile_money' } },
  });
  void offline.store.putItem({ ...paid('k-refused', 'part', 30000), ...refusal, ...(params.has('marked') ? { fixing: ['form-of-another-tab'] } : {}) })
    .then(() => (params.has('covered') ? offline.store.putItem(paid('k-waits', 'full', 90000)) : undefined))
    .then(() => offline.engine.load());
}

function Page() {
  const [saved, setSaved] = useState(false);
  return (
    <div className="app-shell"><div className="app-content"><main>
      {mode === 'sheet' ? <SyncStatus /> : mode === 'closed' ? (
        <><SyncStatus /><PaySaleAction sale={params.has('covered') || params.has('marked') ? sale : { ...sale, balance_minor: 0 }} read={{ dataUpdatedAt: Date.now() } as never} /></>
      ) : mode === 'payment' ? <PayPanel sale={sale} full={false} onDone={() => undefined} /> : mode === 'savings' ? <SavingsForm branchId={branch} /> : saved ? <p data-testid="saved-online">Expense saved</p> : <ExpenseForm branchId={branch} onSaved={() => setSaved(true)} onDone={params.has('done') ? () => undefined : undefined} />}
    </main></div></div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/expenses')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: params.has('elsewhere') ? all.branches?.[1]?.id ?? '' : branch, chooseBranch: () => false, branchHeld: () => true }}>
        <OfflineProvider value={offline}>
          <Page />
        </OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
