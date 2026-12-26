// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetailError, businessToday, daysBefore, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { keepSent, markSent } from '../api/sent-keys';
import { showDate } from '../app/ui/PeriodPicker';
import { StaffContext } from '../areas/staff/context';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { loadDraft, saveDraft } from '../areas/staff/retail/idempotency';
import { TransferForm } from '../areas/staff/retail/transfer';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { offlineEntry } from './entries';
import { EntryState } from './entry-state';
import { OfflineProvider, useOutbox } from './offline-context';
import type { OutboxItem } from './outbox';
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
  const chosen = body.business_date ?? body.paid_on ?? body.transfer_date;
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
    createWithdrawal: online, createBanking: online, createAdvance: online, createTransfer: online,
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
const FORMS: { form: string; name: string; draft: Record<string, unknown>; save: RegExp; node: () => ReactElement }[] = [
  { form: 'a withdrawal', name: `withdrawal:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, amount: '400', purpose: '' }, save: /^Save withdrawal/, node: () => <WithdrawalForm branchId={branch} /> },
  { form: 'a banking', name: `banking:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, amount: '400', reference: '' }, save: /^Save banking/, node: () => <BankingForm branchId={branch} /> },
  { form: 'an advance', name: `advance:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, partyId: 'p1', takenById: '', principal: '400', purpose: '' }, save: /^Save advance/, node: () => <AdvanceForm branchId={branch} /> },
  { form: 'a repayment', name: `repayment:${uid}:${branch}`, draft: { date: yesterday, dateReason: WHY, advanceId: 'a1', method: 'cash', amount: '400' }, save: /^Save repayment/, node: () => <RepaymentForm branchId={branch} /> },
  { form: 'a stock move', name: `transfer:${uid}:${branch}`, draft: { toBranchId: other, transferDate: yesterday, dateReason: WHY, note: '', lines: [line] }, save: /^(Move|Send|Save)/, node: () => <TransferForm fromBranchId={branch} /> },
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
});
