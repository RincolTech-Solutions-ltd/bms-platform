import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { keyMayBeRecorded, markSent } from '../src/api/sent-keys';
import { mockMe } from '../src/api/retail-mock';
import { saveDraft } from '../src/areas/staff/retail/idempotency';
import { settleTab, signedOutOfTab, tabWork, unansweredInOtherTab } from '../src/app/tab-work';
import { OfflineProvider } from '../src/offline/offline-context';
import { provisionalNumber, type OutboxItem } from '../src/offline/outbox';
import { SignOutWarning } from '../src/offline/sign-out-warning';
import { indexedDbStore } from '../src/offline/store';
import { testOffline } from '../src/offline/test-kit';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page of tab-work-checks.ts (issue #1734): a tab with its drafts and saves, driven from the test through `window.tab`, and with `?ask=` the
// question of sign-out, `alone` or with sales that wait (`both`). `?font=` scales the root font size; `?theme=dark`. All of it is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme')) document.documentElement.dataset.theme = query.get('theme')!;

const type = (name: string, key: string) => {
  saveDraft(tabWork, name, { key, draft: { amount: '500' } });
  tabWork.setItem(`retail-draft-busy:${name}`, '1');
};
const tab = {
  settle: settleTab,
  signOut: signedOutOfTab,
  unansweredElsewhere: unansweredInOtherTab,
  mayBeRecorded: keyMayBeRecorded,
  type,
  /** Types a draft under `name` and sends it with no answer. */
  lose: async (name: string, key: string) => {
    type(name, key);
    await markSent(key, () => Promise.reject(new TypeError('lost'))).catch(() => undefined);
  },
  keys: () =>
    Object.keys(sessionStorage)
      .filter((k) => k.startsWith('retail-draft:'))
      .map((k) => (JSON.parse(sessionStorage.getItem(k) ?? '{}') as { key: string }).key),
};
/** The phone's own outbox (IndexedDB), as every tab of it has it: a refused and a waiting entry, taken off with its sign or on its way, and what is left. */
const store = indexedDbStore();
const add = (item: object) => store.addItem({ scope: 'here|a', state: 'queued', attempts: 0, occurredAt: '2026-12-01T08:00:00Z', lines: [], ...item } as unknown as OutboxItem).then(() => true, () => false);
const outbox = {
  refused: (id: string) => store.putItem({ id, scope: 'here|a', state: 'failed', entry: { kind: 'expense' } } as unknown as OutboxItem),
  waiting: (id: string) => store.addItem({ id, scope: 'here|a', state: 'queued', attempts: 0, entry: { kind: 'expense', path: '/api/v1/retail/expenses', body: {} } } as unknown as OutboxItem).then(() => true, () => false),
  /** What the engine does first with an entry it is about to send. */
  claim: async (id: string) => (await store.changeItem('here|a', id, (i) => (i.state === 'queued' ? { ...i, state: 'sending' } : undefined)))?.state,
  settle: async (id: string, at?: number) => (await store.settle('here|a', id, { how: 'fixed', at }))?.id,
  /** A new item, and a sale of one: added in the store's one step, as the engine does. */
  newItem: (id: string) => add({ id, entry: { kind: 'item', path: '/api/v1/retail/products', body: { client_ref: `ref-${id}` } } }),
  saleOf: (id: string) => add({ id: `sale-${id}`, request: { payment_method: 'cash', lines: [{ product_id: `ref-${id}`, qty: '1' }] } }),
  discard: async (id: string) => (await store.settle('here|a', id, { how: 'discarded', at: 500 }))?.id,
  /** An older tab writes back the copy that it read before, which has no mark. */
  olderWrite: (copy: OutboxItem) => store.putItem({ ...copy, state: 'sending' }),
  read: async (id: string) => (await store.outbox('here|a')).find((i) => i.id === id)!,
  /** Its maker changes it in the form with `key`, and saves it there. */
  change: async (id: string, key: string) => (await store.changeItem('here|a', id, (i) => ({ ...i, fixing: [...(i.fixing ?? []), key] })))?.id,
  sweep: (now: number) => store.sweepSettled(now, 1000),
  left: async () => ({ items: (await store.outbox('here|a')).map((i) => i.id), signs: await store.settled('here|a') }),
};
export type Tab = typeof tab;
export type PhoneOutbox = typeof outbox;
Object.assign(window, { tab, outbox });

const seller = mockMe('sales');
const offline = testOffline(seller, { online: true });
const waits = {
  id: 's1', scope: offline?.scope, key: 'key-s1', request: { payment_method: 'cash', lines: [] }, occurredAt: '2026-12-01T08:00:00Z', branchId: 'b1', branchName: 'Test Branch A',
  method: 'cash', totalMinor: 25000, lines: [], provisionalNo: provisionalNumber('s1000000'), state: 'queued', attempts: 1, nextAttemptAt: Date.now() + 600_000,
} as unknown as OutboxItem;
const ask = query.get('ask');
if (ask === 'both') await offline?.engine.queue(waits);
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <OfflineProvider value={offline}>
      <main data-testid="ready">Test page</main>
      {ask && <SignOutWarning ask={1} noAnswer onSignOut={() => undefined} />}
    </OfflineProvider>
  </QueryClientProvider>,
);
