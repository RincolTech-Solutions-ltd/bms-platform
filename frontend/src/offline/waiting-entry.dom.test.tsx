// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { offlineEntry } from './entries';
import type { OutboxItem } from './outbox';

// Issue #1741: what a person sees and can do with an entry that waits on the phone: Fix and Discard while it was never sent, else why not. And of issue
// #1803: a sale that was recorded without its customer says so. Every name and figure is invented.

vi.setConfig({ testTimeout: 20000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));

const { businessToday } = await import('../api/retail');
const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { ExpenseForm } = await import('../areas/staff/retail/expenses');
const { EntryState, GOING_WORDS, LATE_WORDS, MAY_HAVE_GONE_WORDS, NO_CUSTOMER_WORDS } = await import('./entry-state');
const { keepSale } = await import('./keep-entry');
const { ProvisionalReceipt } = await import('./offline-sale');
const { OfflineProvider, useOutbox } = await import('./offline-context');
const { SyncStatus } = await import('./sync-status');
const { testOffline } = await import('./test-kit');

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const DRAFT = `expense:${admin.user_id ?? ''}:${branch}`;
const typed = { date: businessToday(), categoryId: 'c1', itemId: 'i1', partyId: '', amount: '20000', explanation: '' };

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

function mount(ui: ReactNode, offline: ReturnType<typeof testOffline>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [
    { id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] },
  ]);
  client.setQueryData(['retail', 'cash-parties'], []);
  return render(
    <QueryClientProvider client={client}><StaffContext.Provider value={{ me: admin, branch }}><OfflineProvider value={offline}>{ui}</OfflineProvider></StaffContext.Provider></QueryClientProvider>,
  );
}
function phone(send = vi.fn(async (i: OutboxItem) => ({ status: 201, body: { id: `made-${i.id}` } }))) {
  const offline = testOffline(admin, { online: false, deps: { send } });
  if (!offline) throw new Error('an administrator works offline');
  return { offline, send, ids: () => offline.engine.snapshot().items.map((i) => i.id) };
}
const expense = (scope: string, key = 'k-1', patch: Partial<OutboxItem> = {}): OutboxItem => ({
  ...offlineEntry({ kind: 'expense', key, scope, branchId: branch, branchName: 'Test Shop A', body: { amount_minor: 20000 }, detail: 'Test Fuel', amountMinor: 20000, now: new Date(), fix: { to: '/staff/retail/expenses/new', draftName: DRAFT, draft: typed } }),
  ...patch,
});
const soap = (scope: string): OutboxItem => offlineEntry({
  kind: 'item', key: 'soap', scope, branchId: branch, branchName: 'Test Shop A', body: { description: 'Test Soap', sell_minor: 1500, cost_minor: 1000, client_ref: 'soap' }, detail: 'Test Soap', now: new Date(),
  newItem: { id: 'soap', description: 'Test Soap', sell_minor: 1500 } as never,
});
const saleOf = (scope: string, product = 'soap'): OutboxItem => ({
  ...expense(scope, 'sale-1'), entry: undefined, method: 'cash', lines: [{ description: 'Test Soap', qty: '1', unitPriceMinor: 1500, totalMinor: 1500 }],
  request: { branch_id: branch, payment_method: 'cash', client_sale_id: 'sale-1', lines: [{ product_id: product, qty: '1', unit_price_minor: 1500 }] } as OutboxItem['request'],
});
/** The entry as the outbox has it now, as the list draws it. */
function Row({ id }: { id: string }) {
  const item = useOutbox().items.find((i) => i.id === id);
  return item ? <EntryState item={item} /> : <p>gone</p>;
}
const button = (name: string) => screen.queryByRole('button', { name });
const tap = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

it('a wrong amount is put right in the form at once, and only the right one is sent', async () => {
  const { offline, send, ids } = phone();
  sessionStorage.setItem(`retail-draft:${DRAFT}`, JSON.stringify({ key: 'k-first', draft: typed }));
  mount(<ExpenseForm branchId={branch} />, offline);
  const save = () => act(async () => void fireEvent.click(screen.getAllByRole('button', { name: /^Save expense/ }).find((b) => b.getAttribute('type') === 'submit')!));
  await save();
  await screen.findByTestId('kept-on-phone');
  expect(ids()).toEqual(['k-first']);
  await tap('Fix');
  // The form stands where Saved on this phone stood, with what was typed.
  await waitFor(() => expect(screen.queryByTestId('kept-on-phone')).toBeNull());
  // It stays on the phone while the form holds the change, and does not go.
  expect(ids()).toEqual(['k-first']);
  await act(async () => offline.engine.syncNow());
  expect(send).not.toHaveBeenCalled();
  const amount = screen.getByLabelText(/^Amount/) as HTMLInputElement;
  expect(amount.value.replace(/\D/g, '')).toBe('20000');
  fireEvent.change(amount, { target: { value: '2000' } });
  await save();
  await screen.findByTestId('kept-on-phone');
  expect(ids()).toHaveLength(1);
  expect(ids()).not.toContain('k-first');
  await act(async () => offline.engine.syncNow());
  expect(send.mock.calls.map(([i]) => i.entry?.body.amount_minor)).toEqual([2000]);
});

it('Discard asks first, says that nothing is recorded, and then nothing is sent', async () => {
  const { offline, send, ids } = phone();
  await offline.engine.queue(expense(offline.scope));
  mount(<Row id="k-1" />, offline);
  expect(screen.getByText('Waiting to be sent')).toBeTruthy();
  expect(button('Send again')).toBeNull();
  await tap('Discard');
  expect(screen.getByText('Discard this entry? It was not sent yet, so it is not recorded.')).toBeTruthy();
  await tap('Keep it');
  expect(ids()).toEqual(['k-1']);
  await tap('Discard');
  await tap('Discard');
  expect(ids()).toEqual([]);
  await act(async () => offline.engine.syncNow());
  expect(send).not.toHaveBeenCalled();
});

it('Fix never writes over a form with other work in it, and the entry stays', async () => {
  const { offline, ids } = phone();
  await offline.engine.queue(expense(offline.scope));
  sessionStorage.setItem(`retail-draft:${DRAFT}`, JSON.stringify({ key: 'k-other', draft: { ...typed, amount: '5' } }));
  sessionStorage.setItem(`retail-draft-busy:${DRAFT}`, '1');
  mount(<Row id="k-1" />, offline);
  await tap('Fix');
  expect(screen.getByRole('alert').textContent).toContain('That form has other work in it.');
  expect(ids()).toEqual(['k-1']);
  expect(sessionStorage.getItem(`retail-draft:${DRAFT}`)).toContain('k-other');
});

it('Fix on a phone with no room for the draft leaves the entry where it is, and says so', async () => {
  const { offline, ids } = phone();
  await offline.engine.queue(expense(offline.scope));
  mount(<Row id="k-1" />, offline);
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  try {
    await tap('Fix');
  } finally {
    full.mockRestore();
  }
  expect(ids()).toEqual(['k-1']);
  expect(screen.getByRole('alert').textContent).toBe('This could not be changed. Try again.');
});

it.each([
  ['one whose answer was lost', { attempts: 1, lost: true, error: { message: 'No connection to the server.' } }, MAY_HAVE_GONE_WORDS],
  ['one on its way', { state: 'sending' as const }, GOING_WORDS],
])('%s says why it cannot be changed', async (_, patch, why) => {
  const { offline } = phone();
  await offline.engine.queue(expense(offline.scope, 'k-1', patch));
  mount(<Row id="k-1" />, offline);
  expect(screen.getByTestId('why-not-changed').textContent).toBe(why);
  for (const name of ['Fix', 'Discard', 'Send again']) expect(button(name)).toBeNull();
});

it('sent by another tab just before Discard: it stays recorded, and the list says so', async () => {
  const { offline, send } = phone();
  await offline.engine.queue(expense(offline.scope));
  const other = testOffline(admin, { store: offline.store, deps: { send } })!;
  mount(<SyncStatus />, offline);
  fireEvent.click(screen.getByRole('button', { name: /waiting to sync/ }));
  await tap('Discard');
  await other.engine.load();
  await other.engine.sync();
  await tap('Discard');
  expect(send).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(LATE_WORDS)).toBeTruthy();
  // It stays where it stood while the list is open.
  expect(within(screen.getByRole('list', { name: 'Waiting to sync' })).getByText('Sent. It is recorded.')).toBeTruthy();
});

it('a new item that a waiting sale uses: its name is put right here, and it cannot be discarded', async () => {
  const { offline, send } = phone();
  await offline.engine.queue(soap(offline.scope));
  await offline.engine.queue({ ...saleOf(offline.scope), occurredAt: new Date(Date.now() + 1000).toISOString() });
  mount(<Row id="soap" />, offline);
  expect(screen.getByTestId('in-use').textContent).toBe('1 sale or entry on this phone uses this item, so it cannot be discarded before it is sent.');
  expect(button('Discard')).toBeNull();
  await tap('Fix');
  fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Test Soap Blue' } });
  expect(button('Send it again')).toBeNull();
  await tap('Save');
  expect(send).not.toHaveBeenCalled();
  await act(async () => offline.engine.syncNow());
  expect(send.mock.calls.map(([i]) => [i.id, i.entry?.body.description])).toEqual([['soap', 'Test Soap Blue'], ['sale-1', undefined]]);
});

it('an entry that waits for a new record can be fixed or discarded too', async () => {
  const { offline } = phone();
  await offline.engine.queue(soap(offline.scope));
  const usage = expense(offline.scope, 'k-usage');
  await offline.engine.queue({ ...usage, entry: { ...usage.entry!, kind: 'usage', body: { lines: [{ product_id: 'soap', qty: '1' }] } } });
  mount(<Row id="k-usage" />, offline);
  expect(screen.getByTestId('waits-on').textContent).toBe('Waits for the new item Test Soap to be sent first.');
  expect([button('Fix'), button('Discard')].every(Boolean)).toBe(true);
});

it('a sale of a new item that was discarded meanwhile is not kept, and says which item', async () => {
  const { offline, ids } = phone();
  await offline.engine.queue(soap(offline.scope));
  await offline.engine.takeBack('soap', 'discarded');
  await expect(keepSale(offline.engine, saleOf(offline.scope))).rejects.toThrow('Not saved. Test Soap was discarded on this phone. Take it off, then save again.');
  expect(ids()).toEqual([]);
});

it('a sale has no Fix and no Discard, and the list says where it is changed', async () => {
  const { offline } = phone();
  await offline.engine.queue(saleOf(offline.scope, 'p1'));
  mount(<SyncStatus />, offline);
  fireEvent.click(screen.getByRole('button', { name: /waiting to sync/ }));
  expect([button('Fix'), button('Discard')]).toEqual([null, null]);
  expect(screen.getByText(/A sale cannot: change it in Sales once it is sent\./)).toBeTruthy();
});

it('a sale recorded without its customer says so on its receipt and in the list (issue #1803)', async () => {
  const { offline } = phone(vi.fn(async () => ({ status: 201, body: { id: 'made', sale_no: 'RS00000001' } })));
  const item = saleOf(offline.scope, 'p1');
  const named = { ...item, request: { ...item.request, customer_id: 'c1' } as OutboxItem['request'] };
  await offline.engine.queue(named);
  mount(<><ProvisionalReceipt item={named} onNew={() => {}} /><SyncStatus /></>, offline);
  expect(screen.queryByTestId('no-customer')).toBeNull();
  await act(async () => offline.engine.sync());
  expect(screen.getByTestId('no-customer').textContent).toBe(NO_CUSTOMER_WORDS);
  fireEvent.click(screen.getByRole('button', { name: /^Offline/ }));
  expect(within(screen.getByRole('list', { name: 'Sent in the last day' })).getByText(`Sent as receipt RS00000001. ${NO_CUSTOMER_WORDS}`)).toBeTruthy();
});
