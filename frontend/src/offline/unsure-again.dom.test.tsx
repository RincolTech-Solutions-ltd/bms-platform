// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markDropped } from '../api/client';
import { RetailError, businessToday, daysBefore, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { keepSent, markSent } from '../api/sent-keys';
import { showDate } from '../app/ui/PeriodPicker';
import { StaffContext } from '../areas/staff/context';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { loadDraft, saveDraft } from '../areas/staff/retail/idempotency';
import { RestockForm, buildPurchase, type RestockLine } from '../areas/staff/retail/restock';
import { RECEIPT_KEPT } from '../areas/staff/retail/receipt-photo';
import { DoneToast } from '../areas/staff/retail/toast';
import { TransferForm } from '../areas/staff/retail/transfer';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { ITEMS_SKIPPED_CODE, offlineEntry } from './entries';
import { ADD_NEEDS_COST_CODE, EntryState, KEY_REUSED_CODE } from './entry-state';
import { OfflineProvider, useOutbox } from './offline-context';
import { GAVE_UP_CODE, IN_PROGRESS_CODES, STALE_PRICE_WORDS, VERSION_CONFLICT, type EntryKind, type OutboxItem } from './outbox';
import { testOffline } from './test-kit';

// Issue #1576: an entry whose answer never came, sent again with no internet. The server may have it under its key, so it goes with the body it
// first had: else the server calls it another entry, or dates it the day it was sent again. The stand-in server keeps the server's own rules:
// a key covers the request without its offline block (JdbcIdempotency, forKey), and an earlier day is kept when it has a reason
// (OfflineEntry.unlessChosen), else the day it was made. Fabricated people and amounts.

vi.setConfig({ testTimeout: 20000 });

const admin = mockMe('admin');
const [branch = '', other = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const uid = admin.user_id ?? '';
const today = businessToday();
const yesterday = daysBefore(today, 1);
const WHY = 'Test reason';

interface Row { key: string; hash: string; day: string; body: Record<string, unknown> }
let rows: Row[] = [];
function record(key: string, sent: Record<string, unknown>) {
  const { offline, ...body } = sent;
  const hash = JSON.stringify(Object.entries(body).sort());
  const was = rows.find((r) => r.key === key);
  if (was) return was.hash === hash ? { status: 201, body: { id: 'x1' } } : { status: 422, body: { code: 'idempotency_key_reused', detail: 'This Idempotency-Key was used for a different request.' } };
  const chosen = body.business_date ?? body.paid_on ?? body.transfer_date ?? body.purchased_on;
  rows.push({ key, hash, body, day: String(chosen !== undefined && (!offline || body.date_reason) ? chosen : today) });
  return { status: 201, body: { id: 'x1' } };
}

/** The first try: its answer is lost to a 500, with the entry recorded or not. */
let firstSaved = true;
const online = async (body: unknown, key: string): Promise<never> => {
  if (firstSaved) record(key, body as Record<string, unknown>);
  await markSent(key, async () => ({ response: new Response(null, { status: 500 }) }));
  throw new RetailError('Something went wrong.', 500);
};

beforeEach(() => {
  rows = [];
  sessionStorage.clear();
  Object.assign(retail, createMockRetail(), {
    createWithdrawal: online, createBanking: online, createAdvance: online, createTransfer: online, createPurchase: online,
    createRepayment: (_id: string, body: unknown, key: string) => online(body, key),
    listAdvances: async () => [{ id: 'a1', advance_no: 'ADV-000001', party_name: 'Test Owner 01', principal_minor: 800, balance_minor: 800 }],
  });
});
afterEach(cleanup);

const newPhone = () => {
  const phone = testOffline(admin, { deps: { send: async (i: OutboxItem) => record(i.key, i.entry?.body ?? {}) } });
  if (!phone) throw new Error('the mock admin works offline');
  return phone;
};
type Phone = ReturnType<typeof newPhone>;
const Kept = () => <>{useOutbox().items.map((i) => <EntryState key={i.id} item={i} />)}</>;
const show = (phone: Phone, node: ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <StaffContext.Provider value={{ me: admin, branch }}><OfflineProvider value={phone}>{node}</OfflineProvider></StaffContext.Provider>
  </QueryClientProvider>,
);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

const line = { product: { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100 }, qty: '1' };
const bought = (over: object, qtyByBranch: Record<string, string> = { [branch]: '5' }) => ({ supplierId: 's1', purchasedOn: yesterday, dateReason: WHY, method: 'cash', lines: [{ product: line.product, cost: '100', sell: '150', qtyByBranch }], ...over });
const FORMS: { form: string; name: string; draft: Record<string, unknown>; save: RegExp; node: () => ReactElement }[] = [
  { form: 'a withdrawal', name: `withdrawal:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, amount: '400', purpose: '' }, save: /^Save withdrawal/, node: () => <WithdrawalForm branchId={branch} /> },
  { form: 'a banking', name: `banking:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, amount: '400', reference: '' }, save: /^Save banking/, node: () => <BankingForm branchId={branch} /> },
  { form: 'an advance', name: `advance:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, partyId: 'p1', takenById: '', principal: '400', purpose: '' }, save: /^Save advance/, node: () => <AdvanceForm branchId={branch} /> },
  { form: 'a repayment', name: `repayment:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, advanceId: 'a1', method: 'cash', amount: '400' }, save: /^Save repayment/, node: () => <RepaymentForm branchId={branch} /> },
  { form: 'a stock move', name: `transfer:${uid}:${branch}`, draft: { toBranchId: other, transferDate: yesterday, dateReason: WHY, note: '', lines: [line] }, save: /^(Move|Send|Save)/, node: () => <TransferForm fromBranchId={branch} /> },
  { form: 'a delivery', name: `restock:${uid}`, draft: bought({}), save: /^Save the purchase/, node: () => <RestockForm /> },
  { form: 'a delivery to two shops on credit', name: `restock:${uid}`, draft: bought({ method: 'credit' }, { [branch]: '5', [other]: '2' }), save: /^Save the purchase/, node: () => <RestockForm /> },
  { form: 'a delivery entered again', name: `restock-again:${uid}:r1`, draft: bought({}), save: /^Save the purchase/, node: () => <RestockForm draftName={`restock-again:${uid}:r1`} fixSearch={{ again: 'r1' }} again /> },
];

/** Sent online with its answer lost, then the form opened again with no internet. */
async function unsureThenOffline({ name, draft, save, node }: (typeof FORMS)[number], key: string): Promise<Phone> {
  saveDraft(sessionStorage, name, { key, draft });
  const phone = newPhone();
  show(phone, node());
  await screen.findByRole('button', { name: save });
  await waitFor(() => expect(screen.getByRole('button', { name: save }).getAttribute('data-not-ready')).not.toBe('true'));
  press(save);
  await screen.findByTestId('maybe-saved');
  cleanup();
  phone.connectivity.set(false);
  show(phone, node());
  await screen.findByTestId('maybe-saved');
  return phone;
}
async function backOnline(phone: Phone): Promise<OutboxItem | undefined> {
  phone.connectivity.set(true);
  await act(() => phone.engine.sync());
  return phone.engine.snapshot().items[0];
}

describe('an unsure entry of an earlier day, sent again with no internet', () => {
  it.each(FORMS.flatMap((f) => [{ ...f, was: 'saved', saved: true }, { ...f, was: 'not saved', saved: false }]))('$form, the first one $was: is recorded once, on its own day', async ({ was, saved, ...form }) => {
    firstSaved = saved;
    const phone = await unsureThenOffline(form, `key-${form.name}-${was}`);
    // The day box is not shown offline, so the day is said.
    expect(screen.getByTestId('maybe-saved').textContent).toContain(`It is for ${showDate(yesterday)}.`);
    press(form.save);
    await screen.findByTestId('kept-on-phone');
    expect((await backOnline(phone))?.state).toBe('sent');
    expect(rows.map((r) => r.day)).toEqual([yesterday]);
  });

  it('a delivery already on the phone with its day is the same one, saved from the form offline without it', async () => {
    const phone = newPhone();
    const draft = bought({});
    const body = buildPurchase({ supplierId: 's1', purchasedOn: yesterday, dateReason: WHY, method: 'cash', lines: draft.lines as unknown as RestockLine[] });
    phone.connectivity.set(false);
    await phone.engine.queue(offlineEntry({ kind: 'purchase', body: { ...body }, key: 'k-two-tabs', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), lost: true }));
    saveDraft(sessionStorage, `restock:${uid}`, { key: 'k-two-tabs', draft });
    show(phone, <RestockForm />);
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await screen.findByTestId('kept-on-phone');
    expect((await backOnline(phone))?.state).toBe('sent');
    expect(rows.map((r) => r.day)).toEqual([yesterday]);
  });

  it('a delivery kept with no day, saved again after midnight with the day it was for, is the same one', async () => {
    // Kept yesterday, when its day was today, so no day went with it. After midnight the form, unchanged, asks why and sends the day.
    Object.assign(retail, { createPurchase: () => Promise.reject(markDropped(new TypeError('Failed to fetch'))) });
    const draft = bought({});
    const body = buildPurchase({ supplierId: 's1', method: 'cash', lines: draft.lines as unknown as RestockLine[] });
    const phone = newPhone();
    phone.connectivity.set(false);
    await phone.engine.queue(offlineEntry({
      kind: 'purchase', body: { ...body }, key: 'k-midnight', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), lost: true,
      fix: { to: '/staff/retail/restock', draftName: `restock:${uid}`, draft: { ...draft, dateReason: undefined } },
    }));
    saveDraft(sessionStorage, `restock:${uid}`, { key: 'k-midnight', draft });
    vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
    phone.connectivity.set(true);
    show(phone, <RestockForm />);
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await screen.findByTestId('kept-on-phone');
    expect(phone.engine.snapshot().items.map((i) => i.key)).toEqual(['k-midnight']);
  });

  // Review of #1606: the first save is still on its way when the app is reloaded, and only the day is put right.
  it.each([
    { how: 'today to yesterday', first: today, then: yesterday },
    { how: 'yesterday to today', first: yesterday, then: today },
  ])('a delivery whose day is changed from $how is another entry: it is said, and nothing typed is lost', async ({ how, first, then }) => {
    const name = `restock:${uid}`;
    const key = `key-day-${how}`;
    // On its way, and never answered: as the API client does, the key is marked when it goes.
    Object.assign(retail, { createPurchase: (_body: unknown, k: string) => markSent(k, () => new Promise<never>(() => undefined)) });
    saveDraft(sessionStorage, name, { key, draft: bought({ purchasedOn: first, dateReason: first === today ? undefined : WHY }) });
    const phone = newPhone();
    show(phone, <RestockForm />);
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
    cleanup();
    show(phone, <RestockForm />);
    await screen.findByTestId('maybe-saved');
    fireEvent.change(document.getElementById('bought-on') as HTMLInputElement, { target: { value: then } });
    if (then !== today) fireEvent.change(document.getElementById('bought-on-reason') as HTMLElement, { target: { value: WHY } });
    press(/^Save the purchase/);
    await screen.findByText(/^Not saved\. This form already saved another entry on this phone/);
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
    const kept = loadDraft<{ purchasedOn: string } | null>(sessionStorage, name, null);
    expect(kept.draft?.purchasedOn).toBe(then);
    expect(kept.key).not.toBe(key);
    // The first one is on the phone as it was. Saved again, the changed one is an entry of its own, on the day chosen.
    expect(phone.engine.snapshot().items.map((i) => i.key)).toEqual([key]);
    const second = vi.fn(async (_body: Record<string, unknown>, _key: string) => ({ id: 'x2' }));
    Object.assign(retail, { createPurchase: second });
    press(/^Save the purchase/);
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(second.mock.calls[0]?.[0].purchased_on).toBe(then === today ? undefined : then);
    expect(second.mock.calls[0]?.[1]).toBe(kept.key);
  });

  // Issue #1605: the first was for yesterday and sent no day, as it was made that day. Changed to today it sends none either.
  it.each([
    { what: 'a delivery', kind: 'purchase' as EntryKind, form: FORMS.find((f) => f.form === 'a delivery')!, day: 'purchasedOn', path: undefined },
    { what: 'a repayment', kind: 'repayment' as EntryKind, form: FORMS.find((f) => f.form === 'a repayment')!, day: 'date', path: '/api/v1/retail/advances/a1/repayments' },
  ])('$what still on the phone from yesterday, changed to today, is another entry: it is said, and nothing typed is lost', async ({ kind, form, day, path }) => {
    const key = `key-new-day-${kind}`;
    const lost = () => Promise.reject(markDropped(new TypeError('Failed to fetch')));
    let sent: Record<string, unknown> = {};
    Object.assign(retail, { createPurchase: (b: Record<string, unknown>) => { sent = b; return lost(); }, createRepayment: (_id: string, b: Record<string, unknown>) => { sent = b; return lost(); } });
    const changed = { ...form.draft, [day]: today, dateReason: undefined };
    saveDraft(sessionStorage, form.name, { key, draft: changed });
    const phone = newPhone();
    vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
    show(phone, form.node());
    await screen.findByRole('button', { name: form.save });
    await waitFor(() => expect(screen.getByRole('button', { name: form.save }).getAttribute('data-not-ready')).not.toBe('true'));
    // What the phone holds since yesterday: the same but for the day in its form.
    const body = kind === 'purchase'
      ? buildPurchase({ supplierId: 's1', method: 'cash', lines: form.draft.lines as RestockLine[] })
      : { branch_id: branch, amount_minor: 400, method: 'cash' };
    await phone.engine.queue(offlineEntry({ kind, body: { ...body }, ...(path ? { path } : {}), key, branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), lost: true, fix: { to: '/staff/retail/restock', draftName: form.name, draft: form.draft } }));
    press(form.save);
    await screen.findByText(/^Not saved\. This form already saved another entry on this phone/);
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
    expect(sent).toEqual({});
    expect(loadDraft<Record<string, unknown> | null>(sessionStorage, form.name, null).draft?.[day]).toBe(today);
  });

  it('a delivery changed since goes with the day chosen for it and its reason, and the form says so (issue #1864)', async () => {
    firstSaved = false;
    const form = FORMS.find((f) => f.form === 'a delivery')!;
    const phone = await unsureThenOffline(form, 'key-delivery-changed');
    fireEvent.change(screen.getByDisplayValue('5'), { target: { value: '6' } });
    await waitFor(() => expect(screen.getByTestId('maybe-saved').textContent).not.toContain('it is recorded for today'));
    press(form.save);
    await screen.findByTestId('kept-on-phone');
    expect((await backOnline(phone))?.state).toBe('sent');
    expect(rows.map((r) => r.day)).toEqual([form.draft.purchasedOn]);
  });

  // Issue #1604: no photo is kept on the phone (ADR-124), so it is never dropped without a word.
  it.each([
    { how: 'the network goes after the unsure answer', drops: false },
    { how: 'the network goes during the save', drops: true },
  ])('a delivery kept on the phone without the receipt photo chosen for it says to add it later: $how', async ({ drops }) => {
    const form = FORMS.find((f) => f.form === 'a delivery')!;
    if (drops) Object.assign(retail, { createPurchase: () => Promise.reject(markDropped(new TypeError('Failed to fetch'))) });
    saveDraft(sessionStorage, form.name, { key: `key-photo-${drops}`, draft: form.draft });
    const phone = newPhone();
    show(phone, <>{form.node()}<DoneToast /></>);
    fireEvent.click(await screen.findByRole('button', { name: /^Receipt photo/ }));
    fireEvent.change(screen.getByLabelText('Add receipt photo'), { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' })] } });
    press(form.save);
    if (!drops) {
      await screen.findByTestId('maybe-saved');
      act(() => phone.connectivity.set(false));
      await screen.findByTestId('restock-receipt-offline');
      expect(screen.getByRole('button', { name: 'Receipt photo Chosen, needs the internet' })).toBeTruthy();
      press(form.save);
    }
    await screen.findByTestId('kept-on-phone');
    // Issue #1739: on the panel that stays, not only in the short toast.
    expect(screen.getByTestId('kept-photo-note').textContent).toBe('The photo was not kept on this phone. Add the photo from the record once it is sent.');
    await waitFor(() => expect(document.querySelector('.toast-success')?.textContent).toBe(RECEIPT_KEPT));
  });

  it('a delivery kept on the phone without a receipt photo says nothing of one (issue #1746)', async () => {
    const form = FORMS.find((f) => f.form === 'a delivery')!;
    saveDraft(sessionStorage, form.name, { key: 'key-no-photo', draft: form.draft });
    const phone = newPhone();
    phone.connectivity.set(false);
    show(phone, form.node());
    fireEvent.click(await screen.findByRole('button', { name: form.save }));
    expect((await screen.findByTestId('kept-on-phone')).textContent).not.toContain('photo');
  });

  // Issue #1605: the form holds the photo while the network is away, so it still goes. An edited delivery that had a photo gets the new one,
  // not the old one with words that send the person to a record where none can be added.
  it.each([
    { what: 'a delivery', replaces: undefined },
    { what: 'an edited delivery that had a photo', replaces: { id: 'old1', purchase_no: 'PUR-0', has_receipt_photo: true } },
  ])('$what saved online after a moment without network takes the photo chosen before with it', async ({ what, replaces }) => {
    const photos = vi.fn(async (..._a: unknown[]) => ({}));
    const old = vi.fn(async () => new Blob());
    const made = async () => ({ id: 'x1', purchase_no: 'PUR-1' });
    Object.assign(retail, { createPurchase: made, replacePurchase: made, addReceiptPhoto: photos, receiptPhoto: old });
    const form = FORMS.find((f) => f.form === 'a delivery')!;
    saveDraft(sessionStorage, form.name, { key: `key-photo-moment-${what}`, draft: form.draft });
    const phone = newPhone();
    const picture = new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' });
    show(phone, <RestockForm replaces={replaces as never} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Receipt photo/ }));
    fireEvent.change(screen.getByLabelText('Add receipt photo'), { target: { files: [picture] } });
    act(() => phone.connectivity.set(false));
    await screen.findByTestId('restock-receipt-offline');
    act(() => phone.connectivity.set(true));
    await screen.findByLabelText('Change receipt photo');
    fireEvent.click(document.querySelector('button[type="submit"]') as HTMLButtonElement);
    await waitFor(() => expect(photos).toHaveBeenCalledTimes(1));
    expect(photos.mock.calls[0]?.slice(0, 3)).toEqual(['delivery', 'x1', picture]);
    expect(old).not.toHaveBeenCalled();
  });

  it('with no reason in it, says before it is sent that the server will date it today', async () => {
    firstSaved = false;
    const form = FORMS[0]!;
    const draft = { ...form.draft, dateReason: undefined };
    const key = 'key-no-reason';
    saveDraft(sessionStorage, form.name, { key, draft });
    keepSent(key, draft, { branch_id: branch, business_date: yesterday, amount_minor: 400 });
    await markSent(key, () => Promise.reject(new TypeError('lost'))).catch(() => undefined);
    const phone = newPhone();
    phone.connectivity.set(false);
    show(phone, form.node());
    expect((await screen.findByTestId('maybe-saved')).textContent).toContain('If it was not saved before, it is recorded for today.');
    press(form.save);
    await screen.findByTestId('kept-on-phone');
    expect((await backOnline(phone))?.state).toBe('sent');
    expect(rows.map((r) => r.day)).toEqual([today]);
  });
});

describe('an entry on the phone whose key the server has used for another', () => {
  const form = FORMS[0]!;

  it('says the first one is saved, in plain words, and opens as a new entry only after a question', async () => {
    firstSaved = true;
    const phone = await unsureThenOffline(form, 'key-changed-offline');
    fireEvent.change(screen.getByLabelText('Amount withdrawn'), { target: { value: '500' } });
    press(form.save);
    await screen.findByTestId('kept-on-phone');
    expect((await backOnline(phone))?.state).toBe('failed');
    cleanup();
    show(phone, <Kept />);
    expect(screen.getByText(/^The first entry sent from this form was saved/).textContent).toContain('Look at the first one before you enter another.');
    expect(document.body.textContent).not.toMatch(/Idempotency|Not recorded|may already be recorded/);
    expect(screen.queryByRole('button', { name: 'Fix' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    press('This is a new entry');
    expect(screen.getByTestId('confirm-new').textContent).toContain('If this is the same one, it is recorded twice.');
    expect(phone.engine.snapshot().items).toHaveLength(1);
    press('Keep it here');
    expect(screen.queryByTestId('confirm-new')).toBeNull();
    press('This is a new entry');
    press('Open it as new');
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(0));
    const back = loadDraft<{ amount?: string } | null>(sessionStorage, form.name, null);
    expect(back.draft?.amount).toBe('500');
    expect(back.key).not.toBe('key-changed-offline');
    expect(rows).toHaveLength(1);
  });

  it('a new advance does not keep the temporary id the first one was saved under', async () => {
    const phone = newPhone();
    await phone.engine.queue(offlineEntry({
      kind: 'advance', body: { branch_id: branch, principal_minor: 500, client_ref: 'k-adv' }, key: 'k-adv', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(),
      fix: { to: '/staff/retail/advances/new', draftName: 'advance:test', draft: { principal: '500', clientRef: 'k-adv' } },
    }));
    record('k-adv', { principal_minor: 400 });
    await phone.engine.sync();
    show(phone, <Kept />);
    press('This is a new entry');
    press('Open it as new');
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(0));
    expect(loadDraft(sessionStorage, 'advance:test', null).draft).toEqual({ principal: '500' });
  });

  it('says which button to tap again when its form holds other work', async () => {
    const phone = newPhone();
    await phone.engine.queue(offlineEntry({ kind: 'withdrawal', body: { amount_minor: 500 }, key: 'k-busy', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), fix: { to: '/staff/retail/withdrawals', draftName: 'withdrawal:busy', draft: { amount: '500' } } }));
    record('k-busy', { amount_minor: 400 });
    await phone.engine.sync();
    saveDraft(sessionStorage, 'withdrawal:busy', { key: 'k-other', draft: { amount: '5' } });
    sessionStorage.setItem('retail-draft-busy:withdrawal:busy', '1');
    show(phone, <Kept />);
    press('This is a new entry');
    press('Open it as new');
    expect(await screen.findByText("That form has other work in it. Save or clear it first, then tap This is a new entry again.")).toBeTruthy();
  });

  it('a stock count opened as new carries the plain words, not the server\'s', async () => {
    const phone = newPhone();
    await phone.engine.queue(offlineEntry({ kind: 'stocktake', body: { lines: [2] }, key: 'k-count', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), fix: { to: '/staff/retail/stocktake', draftName: 'count:test', draft: { counts: {} } } }));
    record('k-count', { lines: [1] });
    await phone.engine.sync();
    show(phone, <Kept />);
    press('This is a new entry');
    press('Open it as new');
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(0));
    expect(loadDraft<{ why?: string } | null>(sessionStorage, 'count:test', null).draft?.why).toMatch(/^The first entry sent from this form was saved/);
  });
});

describe('an entry the server refused always has a way on', () => {
  it.each([
    { what: 'a price someone else changed', kind: 'price' as const, status: 409, code: VERSION_CONFLICT, after: ['Fix', 'Discard'] },
    { what: 'an item of someone who may not see profit', kind: 'quick-add' as const, status: 403, code: ADD_NEEDS_COST_CODE, after: ['Discard'] },
  ])('$what, that may be recorded: Send again, and the second refusal brings the rest back', async ({ kind, status, code, after }) => {
    const phone = testOffline(admin, { deps: { send: async () => ({ status, body: { code, detail: 'Test refusal.' } }) } });
    if (!phone) throw new Error('the mock admin works offline');
    await phone.engine.queue(offlineEntry({ kind, body: { client_ref: 'k-stuck' }, key: 'k-stuck', branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), lost: true, fix: { to: '/staff/retail/catalogue', draftName: 'stuck:test', draft: {} } }));
    await phone.engine.sync();
    show(phone, <Kept />);
    const names = () => screen.getAllByRole('button').map((b) => b.textContent);
    expect(names()).toEqual(['Send again']);
    expect(document.body.textContent).not.toMatch(/tap Fix|Discard it/i);
    press('Send again');
    await waitFor(() => expect(names()).toEqual(after));
  });

  // Every kind and every code the screen treats in its own way: a new kind fails the type check, and a new code the first test below.
  const KINDS = Object.keys({
    expense: 1, savings: 1, banking: 1, withdrawal: 1, purchase: 1, transfer: 1, usage: 1, items: 1, item: 1, 'sale-payment': 1, 'account-payment': 1,
    'payment-reversal': 1, price: 1, advance: 1, repayment: 1, 'quick-add': 1, category: 1, unit: 1, party: 1, supplier: 1, customer: 1, stocktake: 1,
  } satisfies Record<EntryKind, 1>) as EntryKind[];
  const CODES: Record<string, (string | undefined)[]> = {
    GAVE_UP_CODE: [GAVE_UP_CODE], IN_PROGRESS_CODES, KEY_REUSED_CODE: [KEY_REUSED_CODE], VERSION_CONFLICT: [VERSION_CONFLICT], ADD_NEEDS_COST_CODE: [ADD_NEEDS_COST_CODE],
    "'duplicate_product_name'": ['duplicate_product_name'], other: ['validation_failed', ITEMS_SKIPPED_CODE, undefined],
  };

  it('the walk below knows every code the screen looks at', () => {
    const source = readFileSync('src/offline/entry-state.tsx', 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    // The refusal is read as `item.error?.code` or `item.error?.message` and no other way: under another name a new code would not be seen here.
    // `error=` is a field's own.
    const read = [...source.matchAll(/(\S*)\berror\b(\S*)/g)].filter((m) => !/^=/.test(m[2] ?? ''));
    expect(read.filter((m) => !/item\.$/.test(m[1] ?? '') || !/^\?\.(code|message)\b/.test(m[2] ?? '')).map((m) => m[0])).toEqual([]);
    expect([...source.matchAll(/(\S*)\bcode\b(?!:)/g)].filter((m) => !/item\.error\?\.$/.test(m[1] ?? '')).map((m) => m[0])).toEqual([]);
    const looked = [...source.matchAll(/code === ('[^']+'|\w+)|(\w+)\.includes\(item\.error\?\.code/g)].map((m) => m[1] ?? m[2] ?? '');
    expect(looked.length).toBe([...source.matchAll(/item\.error\?\.code/g)].length);
    expect(looked.filter((c) => !(c in CODES))).toEqual([]);
  });

  it.each([true, false])('for every kind, refusal and state (internet: %s)', (connected) => {
    const phone = newPhone();
    phone.connectivity.set(connected);
    const cases = KINDS.flatMap((kind) => Object.values(CODES).flat().flatMap((code) => [false, true].flatMap((lost) => [0, 1, 2].flatMap((refusals) => [false, true].map((fix) => {
      const key = [kind, code, lost ? 'may be recorded' : 'made offline', `${refusals} refusals`, fix ? 'has a form' : 'no form'].join(', ');
      const made = offlineEntry({ kind, body: { client_ref: key }, key, branchId: branch, branchName: 'Test Shop', scope: phone.scope, now: new Date(), lost, ...(fix ? { fix: { to: '/staff', draftName: 'walk', draft: {} } } : {}) });
      const message = code === VERSION_CONFLICT && kind === 'price' ? STALE_PRICE_WORDS : 'Test refusal.';
      const unsure = code !== KEY_REUSED_CODE && (code === GAVE_UP_CODE || IN_PROGRESS_CODES.includes(code ?? '') || (lost && refusals < 2));
      return { key, unsure, item: { ...made, state: 'failed' as const, refusals, error: { code, message } } };
    })))));
    show(phone, <>{cases.map((c) => <div key={c.key} data-testid="case"><EntryState item={c.item} /></div>)}</>);
    const drawn = screen.getAllByTestId('case');
    expect(drawn).toHaveLength(cases.length);
    const wrong = cases.filter((c, i) => {
      const box = drawn[i]!;
      const on = [...box.querySelectorAll('button')].filter((b) => !b.disabled).map((b) => b.textContent ?? '');
      const words = [...box.querySelectorAll('p')].map((p) => p.textContent).join(' ');
      // While it may be recorded only Send again leads on (ADR-067 decision 13(e)); after that any of these does.
      const leadsOn = c.unsure ? on.join() === 'Send again' : on.some((b) => ['Fix', 'Send again', 'Discard', 'This is a new entry'].includes(b));
      // Certainly not recorded and with a form to open: Fix, whatever its kind, but for the two refusals Fix cannot help (a price that moved on is
      // read again online only, and an item is added by someone who may see profit).
      const fixHelps = c.item.entry?.fix !== undefined && !c.unsure && ![KEY_REUSED_CODE, ADD_NEEDS_COST_CODE].includes(c.item.error.code ?? '')
        && (connected || c.item.entry.kind !== 'price' || c.item.error.code !== VERSION_CONFLICT);
      const noFix = on.includes('Fix') !== fixHelps && (fixHelps || c.unsure);
      const namesNoButton = (/tap Fix/i.test(words) && !on.includes('Fix') && connected && c.item.entry?.fix) || (/Discard it/.test(words) && !on.includes('Discard'));
      return !leadsOn || noFix || namesNoButton;
    });
    expect(wrong.map((c) => c.key)).toEqual([]);
  });
});
