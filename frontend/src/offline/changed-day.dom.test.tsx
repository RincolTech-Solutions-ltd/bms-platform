// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a href="#top">{children}</a>,
}));

import { markDropped } from '../api/client';
import { businessToday, daysBefore, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { markSent } from '../api/sent-keys';
import { StaffContext } from '../areas/staff/context';
import { AdvanceForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { ExpenseForm } from '../areas/staff/retail/expenses';
import { loadDraft, saveDraft } from '../areas/staff/retail/idempotency';
import { SavingsForm } from '../areas/staff/retail/savings';
import { TransferForm } from '../areas/staff/retail/transfer';
import { UsageForm } from '../areas/staff/retail/usage';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { OfflineProvider } from './offline-context';
import { offlineEntry } from './entries';
import type { OutboxItem } from './outbox';
import { memoryStore } from './store';
import { testOffline } from './test-kit';

// Issue #1737: the day of an entry already on the phone is changed in its form. That is another entry: the form says so, the first one stays as
// it is, and what was typed can be saved on purpose. It is never taken for the first one without a word. The stand-in server keeps the
// server's rule that a key covers the request without its offline block. Fabricated people and amounts.

vi.setConfig({ testTimeout: 20000 });

const admin = mockMe('admin');
const [branch = '', other = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const uid = admin.user_id ?? '';
const today = businessToday();
const yesterday = daysBefore(today, 1);
const line = { product: { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100 }, qty: '1' };

const FORMS: { form: string; name: string; draft: Record<string, unknown>; day?: string; node: () => ReactElement }[] = [
  { form: 'an expense', name: `expense:${uid}:${branch}`, draft: { categoryId: 'c1', itemId: 'i1', partyId: '', amount: '400', explanation: '' }, node: () => <ExpenseForm branchId={branch} /> },
  { form: 'a withdrawal', name: `withdrawal:${uid}:${branch}`, draft: { amount: '400', purpose: '' }, node: () => <WithdrawalForm branchId={branch} /> },
  { form: 'a banking', name: `banking:${uid}:${branch}`, draft: { amount: '400', reference: '' }, node: () => <BankingForm branchId={branch} /> },
  { form: 'an advance', name: `advance:${uid}:${branch}`, draft: { partyId: 'p1', takenById: '', principal: '400', purpose: '' }, node: () => <AdvanceForm branchId={branch} /> },
  { form: 'a stock move', name: `transfer:${uid}:${branch}`, draft: { toBranchId: other, note: '', lines: [line] }, day: 'transferDate', node: () => <TransferForm fromBranchId={branch} /> },
  { form: 'savings', name: `savings:${uid}:${branch}`, draft: { amount: '', reason: '', other: '' }, node: () => <SavingsForm branchId={branch} /> },
];

let reads = 0;
/** What the figures of the day suggest to save, for a person who may see it. */
let suggests: { suggested_minor?: number; available_minor?: number };
/** What the server has recorded: once for each key, and an advance once for each temporary id. The key leaves the place out (ADR-122). */
let rows: { key: string; body: string; ref?: unknown }[];
const record = (key: string, { offline: _offline, location: _location, ...body }: Record<string, unknown>) => {
  const sent = JSON.stringify(Object.entries(body).sort());
  const was = rows.find((r) => r.key === key);
  if (was) return was.body === sent ? { status: 201, body: { id: 'x1' } } : { status: 422, body: { code: 'idempotency_key_reused' } };
  if (body.client_ref !== undefined && rows.some((r) => r.ref === body.client_ref)) return { status: 200, body: { id: 'x1' } };
  rows.push({ key, body: sent, ref: body.client_ref });
  return { status: 201, body: { id: 'x1' } };
};
/** What a request from the form does: it never answers, or its connection drops. It has reached the server first, or not. */
let ends: 'never' | 'drops';
let reaches: boolean;
const online = (body: unknown, key: string) => markSent(key, () => {
  if (reaches) record(key, body as Record<string, unknown>);
  return ends === 'never' ? new Promise<never>(() => undefined) : Promise.reject(markDropped(new TypeError('Failed to fetch')));
});

beforeEach(() => {
  rows = [];
  suggests = {};
  ends = 'never';
  reaches = false;
  sessionStorage.clear();
  Object.assign(retail, createMockRetail(), {
    createExpense: online, createWithdrawal: online, createBanking: online, createAdvance: online, createTransfer: online, createSavings: online, createUsage: online,
    // As the server's (ADR-130): the token holds the minute the figures were read, so another read gives another one.
    savingsSuggestion: async ({ date }: { date: string }) => ({ business_date: date, suggestion_token: `tok-${date}.${(reads += 1)}`, total_sold_minor: 0, ...suggests }),
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** The app as it starts, on what the phone holds, so much later: a form that waits for its answer keeps the entry from being sent for some seconds. */
async function started(store = memoryStore(), later = 0) {
  const phone = testOffline(admin, { store, deps: { now: () => Date.now() + later, send: async (i: OutboxItem) => record(i.key, i.entry?.body ?? {}) } });
  if (!phone) throw new Error('the mock admin works offline');
  await phone.engine.load();
  // Nothing is sent from the phone until the test says so.
  const sync = phone.engine.sync.bind(phone.engine);
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  return { ...phone, send: () => act(async () => { phone.connectivity.set(true); await sync(); }) };
}

type Phone = Awaited<ReturnType<typeof started>>;

function show(phone: Phone, node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  for (const day of [today, yesterday]) client.setQueryData(['retail', 'banking-expected', branch, day], { business_date: day, cash_expected_minor: 400, banked_so_far_minor: 0 });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}><OfflineProvider value={phone}>{node}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}
async function save() {
  const button = () => document.querySelector('button[type="submit"]') as HTMLButtonElement;
  await waitFor(() => {
    expect(button()).toBeTruthy();
    expect(button().getAttribute('data-not-ready')).not.toBe('true');
    expect(button().disabled).toBe(false);
  });
  fireEvent.click(button());
}
const items = (phone: Phone) => phone.engine.snapshot().items;

/** Saved for `first`, and the app is reloaded while the request is on its way: the entry is on the phone, and the form comes back as it was. */
async function reloaded({ name, draft, day = 'date', node }: (typeof FORMS)[number], key: string, first: string, store = memoryStore()) {
  saveDraft(sessionStorage, name, { key, draft: { ...draft, [day]: first, dateReason: 'Test reason' } });
  const before = await started(store);
  show(before, node());
  await save();
  await waitFor(() => expect(items(before).some((i) => i.key === key)).toBe(true));
  await waitFor(() => expect(rows).toHaveLength(reaches ? 1 : 0));
  cleanup();
  ends = 'drops';
  reaches = false;
  const phone = await started(before.store, 60_000);
  show(phone, node());
  await screen.findByTestId('maybe-saved');
  return phone;
}

const CASES = FORMS.flatMap((f) => [
  { ...f, net: 'the connection drops again', offline: false, first: yesterday, then: today, reached: false },
  { ...f, net: 'the connection drops again and the first had reached the server', offline: false, first: today, then: yesterday, reached: true },
  { ...f, net: 'there is no internet', offline: true, first: yesterday, then: today, reached: true },
  { ...f, net: 'there is no internet and the first never left', offline: true, first: today, then: yesterday, reached: false },
]);

describe('the day of an entry on the phone, changed in its form after a reload', () => {
  it.each(CASES)('$form, when $net: it says so, and both can be recorded, each once', async ({ offline, first, then, reached, net, ...form }) => {
    const key = `key-${form.form}-${net}`;
    reaches = reached;
    const phone = await reloaded(form, key, first);
    fireEvent.change(document.querySelector('input[type="date"]') as HTMLInputElement, { target: { value: then } });
    // Another day has another amount to bank, so a banking asks for it again.
    if (form.form === 'a banking') fireEvent.change(screen.getByLabelText('Amount banked'), { target: { value: '400' } });
    if (offline) act(() => phone.connectivity.set(false));
    await save();
    await screen.findByText(/^Not saved\. This form already saved another entry on this phone: .*Check it first\. If this is one more, save it again\.$/);
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
    expect(items(phone).map((i) => i.key)).toEqual([key]);
    // What was typed is still there, with the new day, under a key of its own.
    const typed = loadDraft<Record<string, unknown> | null>(sessionStorage, form.name, null);
    expect(typed.draft).toMatchObject({ [form.day ?? 'date']: then });
    expect(typed.key).not.toBe(key);
    // Saved again on purpose it is one more, and the server gets each of the two once.
    await save();
    await screen.findByTestId('kept-on-phone');
    expect(items(phone).map((i) => i.key).sort()).toEqual([key, typed.key].sort());
    await phone.send();
    expect(items(phone).map((i) => i.state)).toEqual(['sent', 'sent']);
    expect(rows.map((r) => r.key).sort()).toEqual([key, typed.key].sort());
  });

  it.each(CASES)('$form saved again with its day, when $net, stays one entry', async ({ offline, first, reached, net, then: _then, ...form }) => {
    const key = `same-${form.form}-${net}`;
    reaches = reached;
    const phone = await reloaded(form, key, first);
    if (offline) act(() => phone.connectivity.set(false));
    await save();
    await screen.findByTestId('kept-on-phone');
    expect(items(phone).map((i) => i.key)).toEqual([key]);
    await phone.send();
    expect(items(phone)[0]?.state).toBe('sent');
    expect(rows).toHaveLength(1);
  });
});

const formOf = (name: string) => FORMS.find((f) => f.form === name)!;

it('savings whose suggested amount changed meanwhile are never taken for the first ones', async () => {
  suggests = { suggested_minor: 400, available_minor: 900 };
  const phone = await reloaded(formOf('savings'), 'key-suggested', today);
  cleanup();
  suggests = { suggested_minor: 600, available_minor: 900 };
  show(phone, formOf('savings').node());
  await screen.findByRole('button', { name: /^Save savings.*600/ });
  await save();
  await screen.findByText(/^Not saved\. This form already saved another entry on this phone/);
  expect(screen.queryByTestId('kept-on-phone')).toBeNull();
});

it.each([true, false])('an advance put back by Fix, saved for another day as one more, has a temporary id of its own (offline: %s)', async (offline) => {
  const form = formOf('an advance');
  const name = form.name;
  const phone = await started();
  // Refused once: it stays on the phone while it is fixed, under the id a repayment kept after it names.
  const made = offlineEntry({ kind: 'advance', body: { branch_id: branch, party_id: 'p1', principal_minor: 300, client_ref: 'ref-1' }, key: 'refused', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), lost: false });
  await phone.store.putItem({ ...made, state: 'failed', error: { message: 'Refused.' } });
  const again = await reloaded({ ...form, draft: { ...form.draft, clientRef: 'ref-1' } }, 'fixed', yesterday, phone.store);
  expect(items(again).map((i) => [i.key, i.state])).toEqual(expect.arrayContaining([['refused', 'failed']]));
  fireEvent.change(document.querySelector('input[type="date"]') as HTMLInputElement, { target: { value: today } });
  if (offline) act(() => again.connectivity.set(false));
  await save();
  await screen.findByText(/^Not saved\. This form already saved another entry on this phone/);
  // The fixed one is on the phone, so the refused one is done with.
  await waitFor(() => expect(items(again).map((i) => i.key)).toEqual(['fixed']));
  await save();
  await screen.findByTestId('kept-on-phone');
  const { key } = items(again).find((i) => i.key !== 'fixed')!;
  expect(items(again).map((i) => i.entry?.body.client_ref)).toEqual(['ref-1', key]);
  await again.send();
  expect(rows.map((r) => r.key)).toEqual(['fixed', key]);
  expect(loadDraft<Record<string, unknown> | null>(sessionStorage, name, null).draft?.clientRef).toBeUndefined();
});

// ADR-122: where the phone is, read again at each save, is no part of the entry.
it.each([true, false])('a usage entry saved again from a few steps away stays one entry (offline: %s)', async (offline) => {
  localStorage.setItem('bms.entry-location', 'yes');
  let steps = 0;
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator, { onLine: { value: true } }) as Navigator, {
    geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => ok({ coords: { latitude: 0.3 + (steps += 1) / 10_000, longitude: 32.5, accuracy: 10 } }) },
  }));
  const usage = { form: 'usage', name: `usage:${uid}:${branch}`, draft: { kind: 'used', reason: 'Test fitting', lines: [line] }, node: () => <UsageForm branchId={branch} /> };
  const phone = await reloaded(usage, 'key-usage', today);
  expect(items(phone)[0]?.entry?.body.location).toBeTruthy();
  if (offline) act(() => phone.connectivity.set(false));
  await save();
  await screen.findByTestId('kept-on-phone');
  expect(items(phone).map((i) => i.key)).toEqual(['key-usage']);
  await phone.send();
  expect(rows).toHaveLength(1);
});
