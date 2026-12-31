// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a href="#top">{children}</a>,
}));

import type { Me } from '../api/client';
import { businessToday, daysBefore, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { StaffContext } from '../areas/staff/context';
import { AdvanceForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { COUNT_FIX_DRAFT } from '../areas/staff/retail/count-save-state';
import { ExpenseForm } from '../areas/staff/retail/expenses';
import { RestockForm } from '../areas/staff/retail/restock';
import { StocktakePage } from '../areas/staff/retail/stocktake';
import { TransferForm } from '../areas/staff/retail/transfer';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { rememberOnline } from './connectivity';
import { offlineEntry, type EntrySpec } from './entries';
import { EntryState } from './entry-state';
import { OfflineProvider, useOutbox } from './offline-context';
import type { OutboxItem } from './outbox';
import { SignOutWarning } from './sign-out-warning';
import { memoryStore } from './store';
import { SyncStatus } from './sync-status';
import { testOffline } from './test-kit';

// Review of #1806 (issue #1741): an entry that waits on the phone is changed in its form. It keeps the day and the time at which it was made, it stays in
// the list and is not sent until the change is saved, and what is said of it stands under it. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

const admin = mockMe('admin');
const seller = { ...mockMe('sales'), user_id: '00000000-0000-4000-8000-0000000000b9' } as Me;
const [branch = '', other = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const uid = admin.user_id ?? '';
const today = businessToday();
const yesterday = daysBefore(today, 1);
/** When the entries here were made: yesterday, with the phone last online some hours before. */
const MADE = new Date(`${yesterday}T15:00:00Z`);
const ONLINE_AS_OF = `${yesterday}T09:00:00.000Z`;
const line = { product: { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100 }, qty: '1' };
const online = vi.fn(async () => ({ id: 'x1' }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  sessionStorage.clear();
  localStorage.clear();
  online.mockClear();
  Object.assign(retail, createMockRetail(), {
    createExpense: online, createWithdrawal: online, createBanking: online, createAdvance: online, createTransfer: online, createPurchase: online, createStocktake: online,
    bankingExpected: async () => ({ business_date: today, cash_expected_minor: 400, banked_so_far_minor: 0 }), cashDaily: async () => ({ items: [] }), listOpenStocktakes: async () => [],
  });
});
afterEach(cleanup);

function phoneOf(me: Me = admin, options: Parameters<typeof testOffline>[1] = {}) {
  const sent: OutboxItem[] = [];
  const phone = testOffline(me, { online: false, ...options, deps: { send: async (i) => { sent.push(i); return { status: 201, body: { id: `made-${i.id}` } }; }, ...options.deps } });
  if (!phone) throw new Error('they work offline');
  return Object.assign(phone, { sent, items: () => phone.engine.snapshot().items });
}
type Phone = ReturnType<typeof phoneOf>;
/** What waits, as the list draws it. */
const Waiting = () => <div data-testid="rows">{useOutbox().items.map((i) => <EntryState key={i.id} item={i} />)}</div>;
function show(phone: Phone, node: ReactElement, me: Me = admin) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'o1', name: 'Test Owner 01', kind: 'owner', active: true }]);
  client.setQueryData(['retail', 'stock', branch, '', false], [{ product_id: 'p1', code: 'TST-1', description: 'Test Soap', unit: 'pc', qty: '10' }]);
  return render(
    <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch }}><OfflineProvider value={phone}>{node}</OfflineProvider></StaffContext.Provider></QueryClientProvider>,
  );
}
const entryOf = (phone: Phone, spec: Partial<EntrySpec>, now = MADE): OutboxItem =>
  offlineEntry({ kind: 'expense', key: 'k-1', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', body: { branch_id: branch, amount_minor: 400 }, now, onlineAsOf: ONLINE_AS_OF, ...spec });
const expense = (phone: Phone, key = 'k-1', now = MADE, day = yesterday) => entryOf(phone, {
  key, detail: 'Test Fuel', amountMinor: 400, fix: { to: '/staff/retail/expenses/new', draftName: `expense:${uid}:${branch}`, draft: { date: day, categoryId: 'c1', itemId: 'i1', partyId: '', amount: '400', explanation: '' } },
}, now);
const rows = () => within(screen.getByTestId('rows'));
const tap = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const save = (name: RegExp) => act(async () => void fireEvent.click(screen.getAllByRole('button', { name }).find((b) => b.getAttribute('type') === 'submit')!));
const typeAmount = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const FORMS: { form: string; kind: EntrySpec['kind']; name: string; draft: Record<string, unknown>; node: () => ReactElement; label: RegExp; button: RegExp; of: string }[] = [
  { form: 'a banking', kind: 'banking', name: `banking:${uid}:${branch}`, draft: { date: yesterday, amount: '400', reference: '' }, node: () => <BankingForm branchId={branch} />, label: /^Amount banked/, button: /^Save banking/, of: 'amount_minor' },
  { form: 'a withdrawal', kind: 'withdrawal', name: `withdrawal:${uid}:${branch}`, draft: { date: yesterday, amount: '400', purpose: '' }, node: () => <WithdrawalForm branchId={branch} />, label: /^Amount/, button: /^Save withdrawal/, of: 'amount_minor' },
  { form: 'an expense', kind: 'expense', name: `expense:${uid}:${branch}`, draft: { date: yesterday, categoryId: 'c1', itemId: 'i1', partyId: '', amount: '400', explanation: '' }, node: () => <ExpenseForm branchId={branch} />, label: /^Amount/, button: /^Save expense/, of: 'amount_minor' },
  { form: 'an advance', kind: 'advance', name: `advance:${uid}:${branch}`, draft: { date: yesterday, partyId: 'o1', takenById: '', principal: '400', purpose: '', clientRef: 'ref-1' }, node: () => <AdvanceForm branchId={branch} />, label: /^Amount/, button: /^Save advance/, of: 'principal_minor' },
];

describe('an entry of yesterday whose amount is put right today', () => {
  it.each(FORMS.flatMap((f) => [{ ...f, net: 'offline' }, { ...f, net: 'online' }]))('$form, $net: it keeps its day and its time, asks no reason, and goes once', async ({ kind, name, draft, node, label, button, of, net }) => {
    const phone = phoneOf();
    await phone.engine.queue(entryOf(phone, { kind, body: { branch_id: branch, [of]: 400 }, amountMinor: 400, fix: { to: '/staff/retail', draftName: name, draft } }));
    // Nothing goes before the test says so.
    const sync = phone.engine.sync.bind(phone.engine);
    vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
    if (net === 'online') phone.connectivity.set(true);
    show(phone, <><Waiting />{node()}</>);
    await act(async () => void fireEvent.click(rows().getByRole('button', { name: 'Fix' })));
    await waitFor(() => expect((screen.getByLabelText(label) as HTMLInputElement).value.replace(/\D/g, '')).toBe('400'));
    typeAmount(label, '40');
    await save(button);
    await screen.findByTestId('kept-on-phone');
    expect(online).not.toHaveBeenCalled();
    const [item, ...more] = phone.items();
    expect(more).toEqual([]);
    expect(item?.id).not.toBe('k-1');
    expect(item?.occurredAt).toBe(MADE.toISOString());
    expect(item?.entry?.body).toMatchObject({ [of]: 40, offline: { occurred_at: MADE.toISOString(), online_as_of: ONLINE_AS_OF } });
    // As the first one: dated by when it was made.
    for (const day of ['business_date', 'date_reason', 'paid_on']) expect(item?.entry?.body).not.toHaveProperty(day);
    await act(() => sync());
    expect(phone.sent.map((i) => i.id)).toEqual([item?.id]);
  });

  it('gets a new time when another day is chosen for it', async () => {
    const phone = phoneOf();
    await phone.engine.queue(expense(phone));
    show(phone, <><Waiting /><ExpenseForm branchId={branch} /></>);
    await tap('Fix');
    await waitFor(() => expect((document.getElementById('expense-date') as HTMLInputElement).value).toBe(yesterday));
    const before = Date.now();
    fireEvent.change(document.getElementById('expense-date') as HTMLInputElement, { target: { value: today } });
    await save(/^Save expense/);
    await screen.findByTestId('kept-on-phone');
    const [item] = phone.items();
    expect(phone.items()).toHaveLength(1);
    expect(Date.parse(item?.occurredAt ?? '')).toBeGreaterThanOrEqual(before);
  });

  it('a stock move keeps its time too', async () => {
    const phone = phoneOf();
    const name = `transfer:${uid}:${branch}`;
    await phone.engine.queue(entryOf(phone, { kind: 'transfer', body: { from_branch_id: branch, to_branch_id: other, lines: [{ product_id: 'p1', qty: '1' }] }, fix: { to: '/staff/retail/transfers', draftName: name, draft: { toBranchId: other, transferDate: yesterday, note: '', lines: [line] } } }));
    show(phone, <><Waiting /><TransferForm fromBranchId={branch} /></>);
    await tap('Fix');
    await save(/^(Move|Send|Save)/);
    await screen.findByTestId('kept-on-phone');
    expect(phone.items().map((i) => i.occurredAt)).toEqual([MADE.toISOString()]);
  });
});

it('a delivery put right after its goods were sold goes before the sale, with the time it came', async () => {
  const phone = phoneOf();
  const name = `restock:${uid}`;
  const draft = { supplierId: 's1', purchasedOn: yesterday, method: 'cash', lines: [{ product: line.product, cost: '100', sell: '150', qtyByBranch: { [branch]: '5' } }] };
  await phone.engine.queue(entryOf(phone, { kind: 'purchase', body: { supplier_id: 's1', purchased_on: yesterday, lines: [{ product_id: 'p1', branch_id: branch, qty: '5' }] }, fix: { to: '/staff/retail/restock', draftName: name, draft } }));
  const sale = { ...entryOf(phone, { key: 'sale-1' }, new Date(MADE.getTime() + 60_000)), entry: undefined, method: 'cash', request: { branch_id: branch, payment_method: 'cash', client_sale_id: 'sale-1', lines: [{ product_id: 'p1', qty: '1' }] } } as OutboxItem;
  await phone.engine.queue(sale);
  show(phone, <><Waiting /><RestockForm /></>);
  await tap('Fix');
  await save(/^Save the purchase/);
  await screen.findByTestId('kept-on-phone');
  await act(() => phone.engine.syncNow());
  expect(phone.sent.map((i) => i.entry?.kind ?? 'sale')).toEqual(['purchase', 'sale']);
  expect(phone.sent[0]).toMatchObject({ occurredAt: MADE.toISOString(), entry: { body: { purchased_on: yesterday, offline: { occurred_at: MADE.toISOString() } } } });
});

describe('while it is being changed', () => {
  const LATE = 'It was already on its way, so it was not changed. When it is recorded, you can change it in its list.';
  const SAYS = 'You are changing this entry. It is not sent until you save the change.';

  it('it stands in the list as unfinished, also when the draft is gone, and only for its maker', async () => {
    const store = memoryStore();
    const phone = phoneOf(admin, { store });
    await phone.engine.queue(expense(phone));
    show(phone, <Waiting />);
    await tap('Fix');
    expect(screen.getByText(SAYS)).toBeTruthy();
    // Signed out, a day later, the app closed: nothing of the draft is left.
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
    const theirs = phoneOf(seller, { store });
    await theirs.engine.load();
    expect(theirs.items()).toEqual([]);
    const again = phoneOf(admin, { store, online: true });
    await again.engine.load();
    await again.engine.sync();
    expect(again.sent).toEqual([]);
    show(again, <><SyncStatus /><ExpenseForm branchId={branch} /></>);
    fireEvent.click(screen.getByRole('button', { name: /1 needs attention/ }));
    const list = within(screen.getByRole('list', { name: 'Waiting to sync' }));
    expect(list.getByText(SAYS)).toBeTruthy();
    await act(async () => void fireEvent.click(list.getByRole('button', { name: 'Fix' })));
    await waitFor(() => expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value.replace(/\D/g, '')).toBe('400'));
    expect(screen.getByTestId('being-changed').textContent).toContain('that waits on this phone. It is not sent until you save the change.');
  });

  it('Fix again keeps what was typed since', async () => {
    const phone = phoneOf();
    await phone.engine.queue(expense(phone));
    show(phone, <><Waiting /><ExpenseForm branchId={branch} /></>);
    await tap('Fix');
    typeAmount(/^Amount/, '40');
    await tap('Fix');
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value.replace(/\D/g, '')).toBe('40');
  });

  it.each(['the list', 'the form'])('Send as it was, in %s: it goes as it was, and its form is empty again', async (where) => {
    const phone = phoneOf();
    await phone.engine.queue(expense(phone));
    show(phone, <><Waiting /><ExpenseForm branchId={branch} /></>);
    await tap('Fix');
    typeAmount(/^Amount/, '40');
    const place = where === 'the list' ? rows() : within(screen.getByTestId('being-changed'));
    await act(async () => void fireEvent.click(place.getByRole('button', { name: 'Send as it was' })));
    await waitFor(() => expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe(''));
    expect(screen.queryByTestId('being-changed')).toBeNull();
    await act(() => phone.engine.syncNow());
    expect(phone.sent.map((i) => [i.id, i.entry?.body.amount_minor])).toEqual([['k-1', 400]]);
  });

  it.each(['offline', 'online'])('%s, when an older tab sent it as it was meanwhile: nothing more goes, the form says so and keeps what was typed', async (net) => {
    const phone = phoneOf();
    await phone.engine.queue(expense(phone));
    vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
    if (net === 'online') phone.connectivity.set(true);
    const [copy] = await phone.store.outbox(phone.scope);
    show(phone, <><Waiting /><ExpenseForm branchId={branch} /></>);
    await tap('Fix');
    typeAmount(/^Amount/, '40');
    // The older engine writes the copy that it read before, and with it the mark is gone.
    await phone.store.putItem({ ...copy!, state: 'sending' });
    for (let tries = 0; tries < 2; tries += 1) {
      await save(/^Save expense/);
      expect(await screen.findByText(LATE)).toBeTruthy();
    }
    expect(online).not.toHaveBeenCalled();
    expect((await phone.store.outbox(phone.scope)).map((i) => i.id)).toEqual(['k-1']);
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value.replace(/\D/g, '')).toBe('40');
    // The way on: a new entry, asked first.
    await tap('This is a new expense');
    await tap('Clear it');
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('');
  });

  it('it is marked before its form has the draft, so an app that dies in between leaves no filled form beside an entry that goes', async () => {
    const phone = phoneOf();
    await phone.engine.queue(expense(phone));
    show(phone, <Waiting />);
    vi.spyOn(phone.engine, 'change').mockReturnValue(new Promise(() => undefined));
    await tap('Fix');
    expect(phone.engine.change).toHaveBeenCalled();
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('retail-draft:'))).toEqual([]);
  });

  it('with no room for the draft it is not left marked, and goes as it was', async () => {
    const phone = phoneOf();
    await phone.engine.queue(expense(phone));
    show(phone, <Waiting />);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
    try {
      await tap('Fix');
    } finally {
      full.mockRestore();
    }
    expect(screen.getByRole('alert').textContent).toBe('This could not be changed. Try again.');
    await act(() => phone.engine.syncNow());
    expect(phone.sent.map((i) => i.id)).toEqual(['k-1']);
  });

  it.each([
    ['all that waits', 1, 'If you sign out, it stays on this phone.'],
    ['one of two', 2, 'If you sign out, they stay on this phone. What is not being changed is sent when you sign in here again.'],
  ])('a sign-out does not say that it is sent at the next sign-in: %s', async (_, count, words) => {
    const phone = phoneOf(admin, { online: true });
    await phone.engine.queue(expense(phone));
    if (count > 1) await phone.engine.queue(expense(phone, 'k-2', new Date(MADE.getTime() + 60_000)));
    await phone.engine.change('k-1', 'form-1');
    show(phone, <SignOutWarning ask={1} onSignOut={() => undefined} />);
    expect(screen.getByText(/^If you sign out/).textContent).toBe(words);
  });

  it('a sign-out says which entry is not finished', async () => {
    const phone = phoneOf(admin, { online: true });
    await phone.engine.queue(expense(phone));
    await phone.engine.change('k-1', 'form-1');
    show(phone, <SignOutWarning ask={1} onSignOut={() => undefined} />);
    expect(screen.getByTestId('sign-out-changing').textContent).toMatch(/^An expense of UGX 400 from .* is still being changed\. It is not sent until you finish the change: open the list of what waits, then tap Fix\.$/);
    expect(screen.getByRole('button', { name: /Sync now/, hidden: true })).toHaveProperty('disabled', true);
  });
});

it('a waiting count is changed without words of a refusal, and the changed one takes its place', async () => {
  rememberOnline(new Date(Date.now() - 3_600_000).toUTCString());
  const phone = phoneOf();
  await phone.engine.queue(entryOf(phone, { kind: 'stocktake', body: { branch_id: branch, commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] }, fix: { to: '/staff/retail/stocktake', draftName: COUNT_FIX_DRAFT, draft: { branchId: branch, counts: { p1: '8' }, packCounts: {}, listed: ['p1'], done: ['p1'] } } }));
  show(phone, <Waiting />);
  await tap('Fix');
  expect(JSON.parse(sessionStorage.getItem(`retail-draft:${COUNT_FIX_DRAFT}`) ?? '{}').draft).not.toHaveProperty('why');
  cleanup();
  show(phone, <StocktakePage />);
  const box = await screen.findByLabelText('Test Soap (pc)');
  expect((box as HTMLInputElement).value).toBe('8');
  expect(screen.getByTestId('being-changed')).toBeTruthy();
  expect(screen.queryByTestId('count-fix')).toBeNull();
  fireEvent.change(box, { target: { value: '9' } });
  fireEvent.blur(box);
  await tap(/Review the count/);
  await screen.findByTestId('count-phone-review');
  await tap('Save the count');
  await screen.findByTestId('kept-on-phone');
  expect(phone.items().map((i) => i.entry?.body.lines)).toEqual([[expect.objectContaining({ product_id: 'p1', counted_qty: '9.000' })]]);
});

it('a form whose person was discarded in another tab says so, sends nothing, and saves with another one', async () => {
  const phone = phoneOf(admin, { online: true });
  await phone.engine.queue(entryOf(phone, { kind: 'party', key: 'party-1', body: { client_ref: 'ref-1', name: 'Test Person' }, newRecord: { id: 'ref-1', name: 'Test Person', kind: 'staff' } }));
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  sessionStorage.setItem(`retail-draft:expense:${uid}:${branch}`, JSON.stringify({ key: 'k-form', draft: { date: today, categoryId: 'c1', itemId: 'i1', partyId: 'ref-1', amount: '400', explanation: '' } }));
  show(phone, <ExpenseForm branchId={branch} />);
  // Another tab of the phone: this one hears nothing of it.
  const tabB = phoneOf(admin, { store: phone.store });
  await tabB.engine.load();
  await tabB.engine.takeBack('party-1', 'discarded');
  await save(/^Save expense/);
  expect(await screen.findByText(/was added on this phone and then discarded\. Choose another one, then save again\./)).toBeTruthy();
  expect(online).not.toHaveBeenCalled();
  expect(await phone.store.outbox(phone.scope)).toEqual([]);
});

describe('the open list', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: /waiting to sync|need/ }));
  const list = () => within(screen.getByRole('list', { name: 'Waiting to sync' }));

  it('keeps each row in its place while they are sent, and moves what was sent when it is opened again', async () => {
    const phone = phoneOf();
    for (const [n, key] of ['k-1', 'k-2', 'k-3'].entries()) await phone.engine.queue(expense(phone, key, new Date(MADE.getTime() + n * 60_000)));
    show(phone, <SyncStatus />);
    open();
    expect(list().getAllByRole('listitem')).toHaveLength(3);
    await act(() => phone.engine.syncNow());
    expect(list().getAllByRole('listitem')).toHaveLength(3);
    expect(list().getAllByText('Sent. It is recorded.')).toHaveLength(3);
    expect(screen.queryByRole('list', { name: 'Sent in the last day' })).toBeNull();
  });

  it('says that a change came too late under its own entry alone', async () => {
    const store = memoryStore();
    const phone = phoneOf(admin, { store });
    await phone.engine.queue(expense(phone, 'k-1'));
    await phone.engine.queue(expense(phone, 'k-2', new Date(MADE.getTime() + 60_000)));
    show(phone, <SyncStatus />);
    open();
    const tabB = phoneOf(admin, { store });
    await tabB.engine.load();
    await store.changeItem(phone.scope, 'k-1', (i) => ({ ...i, state: 'sending' }));
    const [first] = list().getAllByRole('listitem');
    await act(async () => void fireEvent.click(within(first!).getByRole('button', { name: 'Fix' })));
    const words = await screen.findAllByText(/It was already on its way, so it was not changed\./);
    expect(words).toHaveLength(1);
    const now = list().getAllByRole('listitem');
    expect(now).toHaveLength(2);
    expect(now[0]?.contains(words[0]!)).toBe(true);
  });

  it.each([
    ['who may change sales', admin, /A sale cannot: change it in Sales once it is sent\./],
    ['who may not', { ...seller, permissions: (seller.permissions ?? []).filter((p) => p !== 'retail.sale.void') } as Me, /A sale cannot: once it is sent, ask a manager to change it\./],
  ])('tells a person %s where a waiting sale is changed', async (_, me, words) => {
    const phone = phoneOf(me);
    await phone.engine.queue({ ...expense(phone, 's-1'), entry: undefined, method: 'cash', request: { branch_id: branch, payment_method: 'cash', lines: [], client_sale_id: 's-1' } } as unknown as OutboxItem);
    show(phone, <SyncStatus />, me);
    open();
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('says of one that may have gone what to do next', async () => {
    const phone = phoneOf();
    await phone.engine.queue({ ...expense(phone), attempts: 1, lost: true, error: { message: 'No connection to the server.' } });
    show(phone, <Waiting />);
    expect(screen.getByTestId('why-not-changed').textContent).toBe('It may already be recorded, so it cannot be changed here. Once it is sent, you can change it in its list.');
  });
});
