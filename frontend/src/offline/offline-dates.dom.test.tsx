// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { businessToday, daysBefore, type Product } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { StaffContext } from '../areas/staff/context';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { RestockForm } from '../areas/staff/retail/restock';
import { TransferForm } from '../areas/staff/retail/transfer';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { OfflineProvider } from './offline-context';
import type { OutboxItem } from './outbox';
import { testOffline } from './test-kit';

// Issue #1864: with no internet these forms have the date box they have with it, for a person who may choose an earlier date. The chosen day goes with the entry
// and its reason, so the server judges it as one chosen online (ADR-120, ADR-067 decision 13). Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 30_000 });
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactElement }) => <a href="#test">{children}</a>,
  useNavigate: () => () => Promise.resolve(),
  useRouter: () => undefined,
  useRouterState: () => undefined,
}));

const owner = mockMe('admin');
const noDates: Me = { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.entry.backdate') };
const uid = owner.user_id ?? '';
const branch = owner.branches?.[0]?.id ?? '';
const other = owner.branches?.find((b) => b.id !== branch && b.stocks_goods !== false)?.id ?? '';
const today = businessToday();
const day = daysBefore(today, 2);
const item = { id: 'p1', code: 'TST-1', description: 'Test item', category: 'Test', unit: 'pc', qty: '40.000', active: true } as Product;
const WHY = 'Test slip found late';

const FORMS = [
  { on: 'a banking', name: `banking:${uid}:${branch}`, box: 'banking-date', field: 'business_date', draft: { date: day, amount: '30000', reference: '' }, form: <BankingForm branchId={branch} />, save: /^Save banking/ },
  { on: 'a withdrawal', name: `withdrawal:${uid}:${branch}`, box: 'withdrawal-date', field: 'business_date', draft: { date: day, amount: '10000', purpose: '' }, form: <WithdrawalForm branchId={branch} />, save: /^Save withdrawal/ },
  { on: 'an advance', name: `advance:${uid}:${branch}`, box: 'advance-date', field: 'business_date', draft: { date: day, partyId: 'w1', takenById: '', principal: '5000', purpose: '' }, form: <AdvanceForm branchId={branch} />, save: /^Save advance/ },
  { on: 'a repayment', name: `repayment:${uid}:${branch}`, box: 'repay-date', field: 'paid_on', draft: { date: day, advanceId: 'a1', method: 'cash', amount: '400' }, form: <RepaymentForm branchId={branch} />, save: /^Save repayment/ },
  { on: 'a delivery', name: `restock:${uid}`, box: 'bought-on', field: 'purchased_on', draft: { supplierId: 's1', purchasedOn: day, method: 'cash', lines: [{ product: item, cost: '100', sell: '150', qtyByBranch: { [branch]: '5' } }] }, form: <RestockForm />, save: /^Save/ },
  { on: 'a move', name: `transfer:${uid}:${branch}`, box: 'transfer-date', field: 'transfer_date', draft: { toBranchId: other, transferDate: day, note: '', lines: [{ product: item, qty: '2' }] }, form: <TransferForm fromBranchId={branch} />, save: /^(Move|Send|Save)/ },
];
type Form = (typeof FORMS)[number];

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

function open(f: Form, me: Me, reason = WHY) {
  sessionStorage.setItem(`retail-draft:${f.name}`, JSON.stringify({ key: 'k-date', draft: { ...f.draft, dateReason: reason }, opened: { at: Date.now(), day: today } }));
  sessionStorage.setItem(`retail-draft-busy:${f.name}`, '1');
  const sends: OutboxItem[] = [];
  const offline = testOffline(me, { online: false, deps: { send: async (i) => { sends.push(i); return { status: 201, body: { id: 'rec-1' } }; } } })!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'w1', name: 'Test Worker 01', active: true }]);
  client.setQueryData(['retail', 'suppliers'], [{ id: 's1', name: 'Test Supplier 01', active: true, version: 1 }]);
  client.setQueryData(['retail', 'advances', 'open'], [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Worker 01', principal_minor: 500, balance_minor: 500 }]);
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}>{f.form}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
  return { offline, sends };
}
const press = (f: Form) => act(async () => void fireEvent.click(screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit')!));
const box = (f: Form) => document.getElementById(f.box) as HTMLInputElement | null;

describe('the date of an entry made with no internet', () => {
  it.each(FORMS)('$on: who may choose a date has the box, and the chosen day goes with its reason', async (f) => {
    const { offline, sends } = open(f, owner);
    expect(screen.getByTestId('offline-form-note')).toBeTruthy();
    expect(box(f)?.value).toBe(day);
    await press(f);
    await screen.findByTestId('kept-on-phone');
    const body = offline.engine.snapshot().items[0]?.entry?.body as Record<string, unknown>;
    expect(body).toMatchObject({ [f.field]: day, date_reason: WHY, offline: { occurred_at: expect.any(String) as string } });
    offline.connectivity.set(true);
    await act(async () => { await offline.engine.syncNow(); });
    expect(sends[0]?.entry?.body).toMatchObject({ [f.field]: day, date_reason: WHY });
  });

  it.each(FORMS)('$on: an earlier day with no reason is not saved, as with internet', async (f) => {
    const { offline } = open(f, owner, '');
    await press(f);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(offline.engine.snapshot().items).toEqual([]);
  });

  it.each(FORMS)('$on: who may not choose a date has no box, and the entry is of the day it was made', async (f) => {
    const { offline } = open(f, noDates);
    expect(box(f)).toBeNull();
    await press(f);
    await screen.findByTestId('kept-on-phone');
    const body = offline.engine.snapshot().items[0]?.entry?.body as Record<string, unknown>;
    expect(body.date_reason).toBeUndefined();
    expect([undefined, today]).toContain(body[f.field]);
  });
});
