// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Issue #1734 (ADR-251): the app dies while a save is being sent, so the phone has it twice under one key, in the outbox and in the form, and is opened
// again days later. The outbox is the owner: it sends it once, however old it is, and the form asks nobody to check it or to enter it again. The
// real engine with the real client; only the network is a stand-in. Every name and figure is invented.

vi.setConfig({ testTimeout: 20000 });
const network = vi.fn<(request: Request) => Promise<Response>>();
vi.stubGlobal('fetch', (request: Request) => network(request));
// The real client builds a Request from a relative address, which Node cannot.
const BaseRequest = globalThis.Request;
globalThis.Request = class extends BaseRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
  }
} as typeof Request;

const { mockMe } = await import('../api/retail-mock');
const { SENT_EARLIER_WORDS } = await import('../api/sent-keys');
const { hearServerTime } = await import('../api/server-time');
const { settleTab } = await import('../app/tab-work');
const { StaffContext } = await import('../areas/staff/context');
const { usePersistedDraft } = await import('../areas/staff/retail/idempotency');
const { UnsureEntry } = await import('../areas/staff/retail/clear-form');
const { RecordSale } = await import('../areas/staff/retail/sale');
const { setAccessToken } = await import('../auth/session');
const { useEntrySave } = await import('./keep-entry');
const { OfflineProvider, browserServices } = await import('./offline-context');
const { memoryStore, scopeOf } = await import('./store');
const { testOffline } = await import('./test-kit');
type OutboxItem = import('./outbox').OutboxItem;

const DAY = 86_400_000;
const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';
let person = 0;
/** Every lock is free. */
const locks = { query: async () => ({ held: [] }), request: async (name: string, _options: object, run: (lock: object) => unknown) => run({ name }) };

/** The phone as the app left it `days` ago, opened again now: the form's copy under `name`, and the outbox with that save and a second one behind it. */
async function openedAfter(days: number, name: string, entry?: OutboxItem['entry']) {
  const who = `person-${++person}`;
  const then = Date.now() - days * DAY;
  const kept = { key: 'k-first', draft: { sent: { body: {}, at: new Date(then).toISOString() }, amount: '500', method: 'cash', newBuyerName: '', newBuyerContact: '', customerId: '', lines: [] } };
  localStorage.setItem(`bms-tab-work:${who}|gone`, JSON.stringify({ items: [{ name, key: 'k-first', draft: JSON.stringify(kept), busy: true, at: then, sent: [{ key: 'k-first', mark: String(then) }] }] }));
  const scope = scopeOf('test.example', me.user_id ?? 'nobody');
  const store = memoryStore();
  const item = (id: string, at: number): OutboxItem => ({
    id, key: id, scope, request: { payment_method: 'cash', lines: [] }, occurredAt: new Date(at).toISOString(), branchId: branch, branchName: 'Test Branch A', method: 'cash', totalMinor: 500, lines: [],
    provisionalNo: `OFF-${id}`, state: 'queued', attempts: 0, nextAttemptAt: 0, ...(entry ? { entry } : {}),
  });
  await store.putItem({ ...item('k-first', then), formUntil: then + 10_000 });
  await store.putItem(item('k-second', then + 1000));
  const offline = testOffline(me, { store, deps: browserServices().engineDeps(store, scope) })!;
  await offline.engine.load();
  hearServerTime(new Date().toUTCString());
  await settleTab(who);
  expect(sessionStorage.getItem('bms-key-sent:k-first')).toBe(String(days < 6 ? then : -then));
  const show = (form: ReactElement) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}>{form}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
  return { offline, show };
}
const posts = () => network.mock.calls.map(([r]) => r).filter((r) => r.method === 'POST' && /\/retail\/(sales|expenses)$/.test(r.url)).map((r) => r.headers.get('Idempotency-Key'));
const states = (offline: { engine: { snapshot: () => { items: OutboxItem[] } } }) => offline.engine.snapshot().items.map((i) => [i.id, i.state]);
const expense = { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test' } as unknown as NonNullable<OutboxItem['entry']>;

function Form({ name }: { name: string }) {
  const { key, draft, setDraft, discard } = usePersistedDraft(name, { amount: '' });
  return (
    <>
      <input aria-label="Amount" value={draft.amount} onChange={(e) => setDraft({ amount: e.target.value })} />
      <UnsureEntry save={{ isPending: false, error: null }} formKey={key} onClear={discard} />
      <p data-testid="key">{key}</p>
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setAccessToken('test-access-token');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  network.mockImplementation(async (r) => (r.method === 'POST'
    ? new Response('{"id":"made","sale_no":"RS00000001"}', { status: 201, headers: { 'content-type': 'application/json', 'Bms-Build': 'test' } })
    : new Response('{"items":[]}', { status: 200, headers: { 'content-type': 'application/json', 'Bms-Build': 'test' } })));
});
afterEach(() => {
  cleanup();
  network.mockReset();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
});

it.each([1, 7])('a sale of %s days ago: Sell says that it waits, the outbox sends it once and the next one after it, and Sell is ready for a new sale', async (days) => {
  const { offline, show } = await openedAfter(days, `sale:${me.user_id}:${branch}`);
  show(<RecordSale />);
  expect(await screen.findByText('Waiting to be sent')).toBeTruthy();
  expect(document.body.textContent).not.toContain(SENT_EARLIER_WORDS);
  expect(document.body.textContent).not.toMatch(/may or may not|check whether/);
  await act(async () => offline.engine.sync());
  expect(posts()).toEqual(['k-first', 'k-second']);
  expect(states(offline)).toEqual([['k-first', 'sent'], ['k-second', 'sent']]);
  if (days < 6) fireEvent.click(screen.getByRole('button', { name: 'Start a new sale' }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Find an item by name, code or category' })).toBeTruthy());
  expect(screen.queryByTestId('confirm-clear')).toBeNull();
  expect(sessionStorage.getItem(`retail-draft:sale:${me.user_id}:${branch}`)).not.toContain('k-first');
});

it.each([1, 7])('an expense of %s days ago: the same, and what is typed meanwhile goes on under a key of its own', async (days) => {
  const { offline, show } = await openedAfter(days, 'expense:x', expense);
  show(<Form name="expense:x" />);
  expect(screen.getByRole('status').textContent).toBe('Waiting to be sent');
  if (days > 6) fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '700' } });
  await act(async () => offline.engine.sync());
  expect(posts()).toEqual(['k-first', 'k-second']);
  expect(states(offline)).toEqual([['k-first', 'sent'], ['k-second', 'sent']]);
  if (days > 6) {
    await waitFor(() => expect(screen.getByTestId('key').textContent).not.toBe('k-first'));
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('700');
  }
});

it('sent while its form is closed: the form opens as a new one, and not under the key that is used', async () => {
  const { offline, show } = await openedAfter(7, 'expense:x', expense);
  await act(async () => offline.engine.sync());
  show(<Form name="expense:x" />);
  expect(screen.getByTestId('key').textContent).not.toBe('k-first');
  expect(screen.queryByTestId('maybe-saved')).toBeNull();
});

it('starts a new entry at one tap: the one that waits stays in the outbox and is sent', async () => {
  const { offline, show } = await openedAfter(7, 'expense:x', expense);
  show(<Form name="expense:x" />);
  fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
  expect(screen.getByTestId('key').textContent).not.toBe('k-first');
  await act(async () => offline.engine.sync());
  expect(posts()).toEqual(['k-first', 'k-second']);
});

it('saved again from a form that still has it, too old for the form to send: it is said to wait in the outbox, and the form sends nothing', async () => {
  const { offline } = await openedAfter(1, 'expense:x', expense);
  sessionStorage.setItem('bms-key-sent:k-first', String(Date.now() - 6.5 * DAY));
  const { result } = renderHook(() => useEntrySave(), {
    wrapper: ({ children }) => <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}>{children}</OfflineProvider></StaffContext.Provider>,
  });
  const send = vi.fn();
  await act(async () => void (await result.current.save({ kind: 'expense', body: expense.body, key: 'k-first', branchId: branch, detail: 'Test' } as never, send)));
  expect(send).not.toHaveBeenCalled();
  expect(result.current.kept?.id).toBe('k-first');
});
