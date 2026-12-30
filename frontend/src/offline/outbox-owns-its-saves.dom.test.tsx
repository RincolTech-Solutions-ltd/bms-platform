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
const { SaveButton, SentEarlier, UnsureEntry, useHeldInOutbox } = await import('../areas/staff/retail/clear-form');
const { RecordSale } = await import('../areas/staff/retail/sale');
const { setAccessToken } = await import('../auth/session');
const { EntryState, SETTLED_WORDS } = await import('./entry-state');
const { KeptOnPhone, useEntrySave } = await import('./keep-entry');
const { ProvisionalReceipt } = await import('./offline-sale');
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
  const show = (form: ReactElement, tab = offline) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={tab}>{form}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
  return { offline, show };
}
const posts = () => network.mock.calls.map(([r]) => r).filter((r) => r.method === 'POST' && /\/retail\/(sales|expenses)$/.test(r.url)).map((r) => r.headers.get('Idempotency-Key'));
const states = (offline: { engine: { snapshot: () => { items: OutboxItem[] } } }) => offline.engine.snapshot().items.map((i) => [i.id, i.state]);
const expense = { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test' } as unknown as NonNullable<OutboxItem['entry']>;

function Form({ name }: { name: string }) {
  const { key, draft, setDraft, discard } = usePersistedDraft(name, { amount: '' });
  const thisEntry = { save: { isPending: false, error: null }, formKey: key, onClear: discard };
  return (
    <>
      <SentEarlier {...thisEntry} />
      <input aria-label="Amount" value={draft.amount} onChange={(e) => setDraft({ amount: e.target.value })} />
      <UnsureEntry {...thisEntry} />
      <SaveButton {...thisEntry} button={<button type="submit">Save expense</button>} />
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

const SALE = `sale:${me.user_id}:${branch}`;
const button = (name: string) => screen.queryByRole('button', { name });
const answer = (status: number, body: object) => network.mockImplementation(async (r) => new Response(JSON.stringify(r.method === 'POST' ? body : { items: [] }), {
  status: r.method === 'POST' ? status : 200, headers: { 'content-type': status < 400 || r.method !== 'POST' ? 'application/json' : 'application/problem+json', 'Bms-Build': 'test' },
}));
const down = () => answer(503, { code: 'internal', detail: 'The server could not take it just now.' });
/** Eight answers that did not take it: the outbox gives it up. */
async function giveUp(offline: Awaited<ReturnType<typeof openedAfter>>['offline']) {
  down();
  for (let n = 0; n < 8; n++) await act(async () => offline.engine.syncNow());
  expect(offline.engine.snapshot().items.find((i) => i.id === 'k-first')).toMatchObject({ state: 'failed', error: { code: 'not_taken_after_retries' } });
}
/** The way to a new entry asks first; the person keeps it as it is. A note goes alone, so it asks only whether they looked. */
function asksFirst(name: string, note = false) {
  fireEvent.click(screen.getByRole('button', { name }));
  if (note) expect(screen.getByTestId('confirm-note').textContent).toBe('Have you checked it?Yes, remove this noteKeep it');
  else expect(screen.getByTestId('confirm-clear').textContent).toContain('Look first whether it was saved.');
  expect(document.querySelector('.btn-danger') === null).toBe(note);
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
}

const OLD_ONE = /^\d+ [A-Z][a-z]+$/;
/** "from 23 Dec": the day the entry was made, by itself. */
const dayIn = (text: string | null) => / from (\d+ [A-Z][a-z]+)\b/.exec(text ?? '')?.[1] ?? '';

it.each([1, 7])('a sale of %s days ago: Sell says that it waits, the outbox sends it once and the next one after it, and Sell is ready for a new sale', async (days) => {
  const { offline, show } = await openedAfter(days, SALE);
  show(<RecordSale />);
  const says = (await screen.findByTestId('maybe-saved')).textContent;
  expect(says).toMatch(/^A sale of UGX 500 from .* is waiting to be sent\.$/);
  expect(dayIn(says)).toMatch(OLD_ONE);
  // Search or Pictures does nothing here, and the way on is the main button.
  expect(screen.queryByText('Pictures')).toBeNull();
  expect(button('Start a new sale')?.className).toBe('rt-primary');
  expect(document.body.textContent).not.toContain(SENT_EARLIER_WORDS);
  expect(document.body.textContent).not.toMatch(/may or may not|check whether/);
  await act(async () => offline.engine.sync());
  expect(posts()).toEqual(['k-first', 'k-second']);
  expect(states(offline)).toEqual([['k-first', 'sent'], ['k-second', 'sent']]);
  if (days < 6) {
    expect(screen.getByRole('status').textContent).toMatch(/^A sale of UGX 500 from .* is sent\. It is recorded\./);
    fireEvent.click(screen.getByRole('button', { name: 'Start a new sale' }));
  }
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Find an item by name, code or category' })).toBeTruthy());
  expect(screen.queryByTestId('confirm-clear')).toBeNull();
  expect(screen.getByText('Pictures')).toBeTruthy();
  expect(sessionStorage.getItem(`retail-draft:${SALE}`)).not.toContain('k-first');
});

it.each([1, 7])('an expense of %s days ago: the form says that it waits, and starts a new entry at one tap', async (days) => {
  const { offline, show } = await openedAfter(days, 'expense:x', expense);
  show(<Form name="expense:x" />);
  expect(screen.getByRole('status').textContent).toMatch(/^An expense of UGX 500 from .* is waiting to be sent\.$/);
  fireEvent.click(screen.getByRole('button', { name: days < 6 ? 'Start again' : 'Remove this note' }));
  expect(screen.queryByTestId('confirm-clear')).toBeNull();
  expect(screen.getByTestId('key').textContent).not.toBe('k-first');
  await act(async () => offline.engine.sync());
  expect(posts()).toEqual(['k-first', 'k-second']);
  expect(states(offline)).toEqual([['k-first', 'sent'], ['k-second', 'sent']]);
});

it.each([1, 7])('a sale of %s days ago that the outbox gave up: it may be recorded, a new sale asks first, and Send again sends the same one', async (days) => {
  const { offline, show } = await openedAfter(days, SALE);
  show(<RecordSale />);
  await giveUp(offline);
  expect((await screen.findByTestId('maybe-saved')).textContent).toMatch(/^A sale of UGX 500 from .*This may already be recorded\. Send again to check; it is never recorded twice\.$/);
  expect(document.body.textContent).not.toContain('Not recorded');
  expect([button('Send again')?.className, button('Start a new sale')?.className]).toEqual(['rt-primary', 'btn-block']);
  asksFirst('Start a new sale', days > 6);
  answer(201, { id: 'made', sale_no: 'RS00000001' });
  network.mockClear();
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send again' })));
  await waitFor(() => expect(states(offline)[0]).toEqual(['k-first', 'sent']));
  await act(async () => offline.engine.syncNow());
  expect(states(offline)[1]).toEqual(['k-second', 'sent']);
  expect(posts()).toEqual(['k-first', 'k-second']);
});

it.each([1, 7])('an expense of %s days ago that the outbox gave up: the same', async (days) => {
  const { offline, show } = await openedAfter(days, 'expense:x', expense);
  show(<Form name="expense:x" />);
  await giveUp(offline);
  expect(screen.getByRole('status').textContent).toBe('This may already be recorded. Send again to check; it is never recorded twice.');
  // One main button: Send again until the person answered, and Save where the form is free for another entry.
  expect([button('Save expense') === null, button('Send again')?.className]).toEqual(days < 6 ? [true, 'rt-primary'] : [false, '']);
  asksFirst(days < 6 ? 'Start again' : 'Remove this note', days > 6);
  expect(button('Send again')).toBeTruthy();
});

it.each([['sale', 1], ['sale', 7], ['expense', 1], ['expense', 7]] as const)('a %s of %s days ago that the server refused: its words, and a new entry asks first', async (kind, days) => {
  answer(422, { code: 'validation_failed', detail: 'Test refusal.' });
  const { offline, show } = await openedAfter(days, kind === 'sale' ? SALE : 'expense:x', kind === 'sale' ? undefined : expense);
  show(kind === 'sale' ? <RecordSale /> : <Form name="expense:x" />);
  await act(async () => offline.engine.sync());
  await waitFor(() => expect(screen.getByTestId('maybe-saved').textContent).toContain('Not recorded: Test refusal.'));
  asksFirst(kind === 'sale' ? 'Start a new sale' : days < 6 ? 'Start again' : 'Remove this note', days > 6);
});

it.each(['sale', 'expense'] as const)('a %s whose key the server has for another entry: no Send again, which would be refused each time', async (kind) => {
  answer(422, { code: 'idempotency_key_reused', detail: 'Test refusal.' });
  const { offline, show } = await openedAfter(1, kind === 'sale' ? SALE : 'expense:x', kind === 'sale' ? undefined : expense);
  show(kind === 'sale' ? <RecordSale /> : <Form name="expense:x" />);
  await act(async () => offline.engine.sync());
  await waitFor(() => expect(offline.engine.snapshot().items.find((i) => i.id === 'k-first')?.state).toBe('failed'));
  expect(button('Send again')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: kind === 'sale' ? 'Start a new sale' : 'Start again' }));
  expect(screen.getByTestId('confirm-clear').textContent).toContain('The first one is saved.');
});

it('fixed or discarded in another tab meanwhile: Send again sends nothing, and neither does Save; the form says to check it', async () => {
  const { offline, show } = await openedAfter(1, 'expense:x', expense);
  show(<Form name="expense:x" />);
  await giveUp(offline);
  await offline.store.deleteItem('k-first');
  network.mockClear();
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send again' })));
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^An expense was sent on \d+ [A-Z][a-z]+\. Check whether it was recorded before you enter it again\.$/));
  expect(button('Save expense')).toBeTruthy();
  expect(posts()).not.toContain('k-first');
  asksFirst('Start again');
});

it('saved again from a form whose given-up entry another tab took off: nothing goes under the old key', async () => {
  const { offline } = await openedAfter(1, 'expense:x', expense);
  await giveUp(offline);
  await offline.store.deleteItem('k-first');
  const { result, send } = saver(offline);
  await expect(result.current.save({ kind: 'expense', body: expense.body, key: 'k-first', branchId: branch, detail: 'Test' } as never, send)).rejects.toThrow(SENT_EARLIER_WORDS);
  expect(send).not.toHaveBeenCalled();
  // From now on the key is only to be checked, so a second Save does not send it either.
  expect(Number(sessionStorage.getItem('bms-key-sent:k-first'))).toBeLessThan(0);
});

it('an entry shown as saved on this phone, put right in another tab: it says so, and offers nothing for the old one', async () => {
  const { offline, tab2, show } = await refusedTwice();
  const item = offline.engine.snapshot().items.find((i) => i.id === 'k-first')!;
  show(<KeptOnPhone item={item} note="Test note" onNew={() => undefined} />);
  expect(button('Send again')).toBeTruthy();
  await tab2.engine.takeBack('k-first', 'fixed');
  await act(async () => offline.engine.syncNow());
  const says = screen.getByTestId('kept-on-phone').textContent;
  expect(says).toContain('Not on this phone any more');
  expect(says).toContain(SETTLED_WORDS.fixed);
  expect(says).not.toMatch(/Saved on this phone|Test note/);
  expect(button('Send again')).toBeNull();
});

/** Refused twice under its key, so it is certain and has Fix and Discard; tab 1 still holds it in its form. */
async function refusedTwice() {
  const phone = await openedAfter(1, 'expense:x', expense);
  answer(422, { code: 'validation_failed', detail: 'Test refusal.' });
  await act(async () => phone.offline.engine.sync());
  await act(async () => phone.offline.engine.sendAgain('k-first'));
  expect(posts().filter((k) => k === 'k-first')).toHaveLength(2);
  const { store, engine } = phone.offline;
  const again = () => testOffline(me, { store, deps: browserServices().engineDeps(store, phone.offline.scope) })!;
  const tab2 = again();
  await tab2.engine.load();
  answer(201, { id: 'made' });
  network.mockClear();
  return { ...phone, engine, tab2, again };
}

it.each([
  ['fixed', 'at once'], ['fixed', 'after this tab read the outbox again'], ['fixed', 'after a restart'],
  ['discarded', 'at once'], ['discarded', 'after this tab read the outbox again'], ['discarded', 'after a restart'],
] as const)('%s in another tab: this one, %s, sends nothing under the old key by Save or Send again, and says what happened', async (how, when) => {
  const { show, offline, tab2, again } = await refusedTwice();
  const mark = sessionStorage.getItem('bms-key-sent:k-first')!;
  expect(Number(mark)).toBeGreaterThan(0);
  expect((await tab2.engine.takeBack('k-first', how))?.id).toBe('k-first');
  // What was fixed is saved from its form there, under a key of its own.
  if (how === 'fixed') await saver(tab2).save('k-fixed');
  const tab1 = when === 'after a restart' ? again() : offline;
  // A tab has a mark of its own, which the other one did not touch. After a restart it may come back after the outbox was read.
  sessionStorage.setItem('bms-key-sent:k-first', mark);
  if (when === 'after a restart') {
    await act(async () => tab1.engine.load());
    sessionStorage.setItem('bms-key-sent:k-first', mark);
  }
  if (when === 'after this tab read the outbox again') await act(async () => tab1.engine.syncNow());
  show(<Form name="expense:x" />, tab1);
  if (when === 'at once') await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send again' })));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(SETTLED_WORDS[how]));
  expect(document.body.textContent).not.toContain('never saved twice');
  expect(button('Send again')).toBeNull();
  await act(async () => tab1.engine.sendAgain('k-first'));
  const { result, send } = saver(tab1);
  await expect(result.current.save({ kind: 'expense', body: expense.body, key: 'k-first', branchId: branch, detail: 'Test' } as never, send)).rejects.toThrow(SETTLED_WORDS[how]);
  expect(send).not.toHaveBeenCalled();
  await act(async () => tab1.engine.syncNow());
  expect(posts()).not.toContain('k-first');
  // The form is free for another entry after its question.
  asksFirst('Start again');
});

it('Fix and Discard on a phone that cannot write it: both say so, and the entry stays', async () => {
  const { offline } = await openedAfter(1, 'expense:x');
  const item = { ...offline.engine.snapshot().items[0]!, id: 'k-fix', key: 'k-fix', state: 'failed', entry: { ...expense, fix: { to: '/staff/retail/expenses/new', draftName: 'expense:y', draft: { amount: '500' } } }, error: { code: 'forbidden', message: 'Test refusal.' } } as OutboxItem;
  await offline.engine.queue(item);
  const { settle } = offline.store;
  offline.store.settle = async () => { throw new Error('The phone is full.'); };
  render(<OfflineProvider value={offline}><EntryState item={item} /></OfflineProvider>);
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Fix' })));
  expect(screen.getByRole('alert').textContent).toBe('This could not be changed. Try again.');
  expect(sessionStorage.getItem('retail-draft:expense:y')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Discard' })));
  expect(screen.getByRole('alert').textContent).toBe('This could not be changed. Try again.');
  expect((await offline.store.outbox(offline.scope)).find((i) => i.id === 'k-fix')?.state).toBe('failed');
  // Tried again it works, and the words go.
  offline.store.settle = settle;
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Discard' })));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(offline.engine.snapshot().settled).toMatchObject({ 'k-fix': 'discarded' });
});

it('Save in this tab, the first to meet that another tab fixed it: nothing goes, and the form says so', async () => {
  const { offline, tab2 } = await refusedTwice();
  await tab2.engine.takeBack('k-first', 'fixed');
  const { result, send } = saver(offline);
  await expect(act(async () => result.current.save({ kind: 'expense', body: expense.body, key: 'k-first', branchId: branch, detail: 'Test' } as never, send))).rejects.toThrow(SETTLED_WORDS.fixed);
  expect(send).not.toHaveBeenCalled();
  expect(posts()).toEqual([]);
});

it.each([['one refusal after a lost answer', 1, 'not_taken_after_retries'], ['a second refusal', 2, 'forbidden']])('a sale after %s: what the manager is told of it, and what its receipt says', async (_, refusals, code) => {
  const { offline, show } = await openedAfter(1, SALE);
  const now = () => offline.engine.snapshot().items.find((i) => i.id === 'k-first')!;
  await offline.store.putItem({ ...now(), lost: true, refusals: refusals - 1, formUntil: undefined });
  await offline.engine.load();
  answer(403, { code: 'forbidden', detail: 'Test refusal.' });
  await act(async () => offline.engine.syncNow());
  const reports = network.mock.calls.map(([r]) => r).filter((r) => r.method === 'POST' && r.url.endsWith('/offline-failures'));
  expect(((await reports[0]!.clone().json().catch(() => null)) as { code?: string } | null)?.code).toBe(code);
  show(<ProvisionalReceipt item={now()} onNew={() => undefined} />);
  const says = screen.getByRole('alert').textContent;
  if (refusals === 1) expect(says).toBe('This may already be recorded, so check whether it was recorded before you enter it again. Test refusal.');
  else expect(says).toBe('The server did not record this sale: Test refusal. A manager can discard it.');
});

it('two notes on Sell: selling again takes two taps, and both are gone', async () => {
  hearServerTime(new Date().toUTCString());
  for (const k of ['k-one', 'k-two']) {
    sessionStorage.setItem(`retail-draft:sent-earlier:${k}:${SALE}`, JSON.stringify({ key: k }));
    sessionStorage.setItem(`bms-key-sent:${k}`, String(-(Date.now() - 7 * DAY)));
  }
  const offline = testOffline(me)!;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}><RecordSale /></OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
  expect((await screen.findAllByText(/^A sale was sent on \d+ [A-Z][a-z]+\. Check whether it was recorded before you enter it again\.$/)).length).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'Start a new sale' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this note' }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Find an item by name, code or category' })).toBeTruthy());
  expect(Object.keys(sessionStorage).join()).not.toContain('sent-earlier');
});

it('the list of what waits says the same of a sale that was given up, and keeps the reason', async () => {
  const { offline, show } = await openedAfter(1, SALE);
  await giveUp(offline);
  const { SyncStatus } = await import('./sync-status');
  show(<SyncStatus />);
  fireEvent.click(screen.getAllByRole('button')[0]!);
  expect((await screen.findAllByText('This may already be recorded. Send again to check; it is never recorded twice.')).length).toBeGreaterThan(0);
  expect(document.body.textContent).not.toContain('A manager can');
  expect(document.body.textContent).toContain('The server did not take this sale after 8 tries');
  expect(document.body.textContent).not.toContain('Not recorded');
});

/** Saves `amount` as a form does, under `key`. */
function saver(offline: Awaited<ReturnType<typeof openedAfter>>['offline']) {
  const { result } = renderHook(() => useEntrySave(), {
    wrapper: ({ children }) => <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}>{children}</OfflineProvider></StaffContext.Provider>,
  });
  const send = vi.fn(async () => ({ id: 'by-the-form' }));
  return { result, send, save: (key: string) => act(async () => void (await result.current.save({ kind: 'expense', body: expense.body, key, branchId: branch, detail: 'Test' } as never, send))) };
}

it('the same amount and details typed again, the form left, the first one answered, and the form opened again: recorded as an entry of its own', async () => {
  const { offline, show } = await openedAfter(7, 'expense:x', expense);
  const first = show(<Form name="expense:x" />);
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '500' } });
  const own = screen.getByTestId('key').textContent!;
  expect(own).not.toBe('k-first');
  first.unmount();
  await act(async () => offline.engine.sync());
  show(<Form name="expense:x" />);
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('500');
  expect(screen.getByTestId('key').textContent).toBe(own);
  expect(screen.queryByTestId('maybe-saved')).toBeNull();
  // Nothing of the first one is kept any more.
  expect(Object.values(localStorage).join()).not.toContain('sent-earlier');
  const { save, send, result } = saver(offline);
  await save(own);
  expect(send).toHaveBeenCalledTimes(1);
  expect(result.current.kept).toBeNull();
});

it('the same amount and details saved while the first one still waits: two entries, each under its key', async () => {
  const { offline, show } = await openedAfter(7, 'expense:x', expense);
  show(<Form name="expense:x" />);
  const { save, send } = saver(offline);
  await save(screen.getByTestId('key').textContent!);
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => offline.engine.sync());
  expect(posts()).toEqual(['k-first', 'k-second']);
});

it('saved again from a form that still has it, too old for the form to send: it is said to wait in the outbox, and the form sends nothing', async () => {
  const { offline } = await openedAfter(1, 'expense:x', expense);
  sessionStorage.setItem('bms-key-sent:k-first', String(Date.now() - 6.5 * DAY));
  const { save, send, result } = saver(offline);
  await save('k-first');
  expect(send).not.toHaveBeenCalled();
  expect(result.current.kept?.id).toBe('k-first');
});

it('saved again from the form after the outbox gave it up: the outbox sends it, so none is left behind that a later Fix would record again', async () => {
  const { offline } = await openedAfter(1, 'expense:x', expense);
  await giveUp(offline);
  answer(201, { id: 'made' });
  network.mockClear();
  const { save, send } = saver(offline);
  await save('k-first');
  expect(send).not.toHaveBeenCalled();
  await waitFor(() => expect(states(offline)[0]).toEqual(['k-first', 'sent']));
  expect(posts()[0]).toBe('k-first');
});

it('a save that the form itself is sending is not said to wait in the outbox', async () => {
  const { offline } = await openedAfter(1, 'expense:x', expense);
  const { result } = renderHook(() => useHeldInOutbox('k-own'), { wrapper: ({ children }) => <OfflineProvider value={offline}>{children}</OfflineProvider> });
  const own = { ...offline.engine.snapshot().items[0]!, id: 'k-own', key: 'k-own' };
  await act(async () => void (await offline.engine.hold(own, 8000)));
  expect(offline.engine.snapshot().items.some((i) => i.id === 'k-own')).toBe(true);
  expect(result.current).toBeUndefined();
  await act(async () => offline.engine.formUnanswered('k-own'));
  expect(result.current?.id).toBe('k-own');
  // Nor one that a manager discarded: the outbox sends it no more, so the form asks as before.
  await act(async () => {
    await offline.store.putItem({ ...own, state: 'discarded', discardedAt: Date.now() });
    await offline.engine.load();
  });
  expect(offline.engine.snapshot().items.some((i) => i.state === 'discarded')).toBe(true);
  expect(result.current).toBeUndefined();
});
