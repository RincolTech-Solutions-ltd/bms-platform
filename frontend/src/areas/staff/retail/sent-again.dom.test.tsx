// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lending, type Loan, type LoanScheduleRow } from '../../../api/lending';
import { RetailError, businessToday, daysBefore, retail, type Sale, type SaleReturn } from '../../../api/retail';
import { retailMessage } from '../../../api/retail-errors';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { keepSent, markSent, sentAs } from '../../../api/sent-keys';
import { hearServerTime } from '../../../api/server-time';
import { StaffContext } from '../context';
import { HeldFeePanel } from '../lending/held-fee';
import { WaiveItemSheet } from '../lending/waive-item';
import { AdvanceForm, RepaymentForm } from './advances';
import { BankingForm } from './banking';
import { ExpenseForm } from './expenses';
import { saveDraft } from './idempotency';
import { RestockForm } from './restock';
import { ReturnNewPage } from './return-new';
import { TransferForm } from './transfer';
import { WithdrawalForm } from './withdrawals';

// Issue #1576: "Send it again to check". One key is one entry, so what a form worked out by itself (the day, how a refund is paid) goes again
// as it first went, and what the entry itself changed since (less to give back, less still due) does not stop it. Fabricated people and amounts.

vi.setConfig({ testTimeout: 20000 });

const admin = { ...mockMe('admin'), modules: ['retail', 'lending'], module_capabilities: { retail: ['purchasing', 'returns'] } };
const [BRANCH = '', OTHER = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const ME = admin.user_id ?? '';
const today = businessToday();
const wait = { timeout: 8000 };
const WRONG = 'Something went wrong.';
const lending0 = { ...lending };

beforeEach(() => {
  // The server says its time with every answer, and when it is asked.
  vi.stubGlobal('fetch', async () => new Response('', { headers: { Date: new Date().toUTCString() } }));
  hearServerTime(new Date().toUTCString());
  sessionStorage.clear();
  Object.assign(retail, createMockRetail());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.assign(lending, lending0);
});

function show(node: ReactElement, path = '/', at = path) {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path, component: () => node });
  const rest = createRoute({ getParentRoute: () => root, path: '$', component: () => null });
  const router = createRouter({ routeTree: root.addChildren([page, rest]), history: createMemoryHistory({ initialEntries: [at] }) });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: admin, branch: BRANCH }}>
        <RouterProvider router={router as never} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** What each request carried, and the answers: the first one is lost to a 500, with the entry recorded. */
const sent: unknown[][] = [];
async function answer(key: string, ...what: unknown[]): Promise<never> {
  sent.push([...what, key]);
  const first = sent.length === 1;
  await markSent(key, async () => ({ response: new Response(null, { status: first ? 500 : 200 }) }));
  if (first) throw new RetailError(WRONG, 500);
  return { id: 'x1', executed: true, lines: [] } as never;
}
beforeEach(() => { sent.length = 0; });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

const loan = { id: 'ln-1', loan_no: 'LN-000001', currency: 'UGX', status: 'active' } as Loan;
const category = { id: 'c1', name: 'Test category', active: true, items: [{ id: 'i1', name: 'Test item', active: true }] };

const DATED: { form: string; name: string; draft: unknown; save: RegExp; node: () => ReactElement; server: () => void; field?: string }[] = [
  {
    form: 'an expense', name: `expense:${ME}:${BRANCH}`, save: /^Save expense/, node: () => <ExpenseForm branchId={BRANCH} />,
    draft: { date: today, categoryId: 'c1', itemId: 'i1', partyId: '', amount: '400', explanation: 'Test explanation' },
    server: () => Object.assign(retail, { listExpenseCategories: async () => [category], createExpense: (body: unknown, key: string) => answer(key, body) }),
  },
  { form: 'a withdrawal', name: `withdrawal:${ME}:${BRANCH}`, save: /^Save withdrawal/, node: () => <WithdrawalForm branchId={BRANCH} />, draft: { date: today, amount: '400', purpose: '' }, server: () => Object.assign(retail, { createWithdrawal: (body: unknown, key: string) => answer(key, body) }) },
  { form: 'an advance', name: `advance:${ME}:${BRANCH}`, save: /^Save advance/, node: () => <AdvanceForm branchId={BRANCH} />, draft: { date: today, partyId: 'p1', takenById: '', principal: '400', purpose: '' }, server: () => Object.assign(retail, { createAdvance: (body: unknown, key: string) => answer(key, body) }) },
  {
    form: 'a repayment', name: `repayment:${ME}:${BRANCH}`, save: /^Save repayment/, node: () => <RepaymentForm branchId={BRANCH} />, draft: { date: today, advanceId: 'a1', method: 'cash', amount: '400' },
    server: () => Object.assign(retail, { listAdvances: async () => [{ id: 'a1', advance_no: 'ADV-000001', party_name: 'Test Owner 01', principal_minor: 800, balance_minor: 800 }], createRepayment: (id: string, body: unknown, key: string) => answer(key, id, body) }),
  },
  { form: 'a banking', name: `banking:${ME}:${BRANCH}`, save: /^Save banking/, node: () => <BankingForm branchId={BRANCH} />, draft: { date: today, amount: '400', reference: '' }, server: () => Object.assign(retail, { createBanking: (body: unknown, key: string) => answer(key, body) }) },
  {
    form: 'a stock move', name: `transfer:${ME}:${BRANCH}`, save: /^(Move|Send|Save)/, node: () => <TransferForm fromBranchId={BRANCH} />,
    draft: { toBranchId: OTHER, transferDate: today, note: '', lines: [{ product: { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100 }, qty: '1' }] },
    server: () => Object.assign(retail, { createTransfer: (body: unknown, key: string) => answer(key, body) }),
  },
  {
    form: 'a delivery', name: `restock:${ME}`, save: /^Save the purchase/, node: () => <RestockForm />,
    draft: { supplierId: 's1', purchasedOn: today, method: 'cash', lines: [{ product: { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc' }, cost: '100', sell: '150', qtyByBranch: { [BRANCH]: '5' } }] },
    server: () => Object.assign(retail, { createPurchase: (body: unknown, key: string) => answer(key, body) }),
  },
];

const NOTE = 'If it was not saved before, it is recorded for today.';

describe('sent just before midnight and again after it', () => {
  it.each(DATED)('$form goes again exactly as it first went, and says for which day', async ({ name, draft, save, node, server }) => {
    server();
    saveDraft(sessionStorage, name, { key: `key-${name}`, draft });
    show(node());
    const ready = async () => waitFor(() => expect(screen.getByRole('button', { name: save }).getAttribute('data-not-ready')).not.toBe('true'), wait);
    await screen.findByRole('button', { name: save }, wait);
    await ready();
    press(save);
    await screen.findByText(WRONG);
    expect(screen.getByTestId('maybe-saved').textContent).not.toContain(NOTE);
    cleanup();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 });
    expect(businessToday()).toBe(daysBefore(today, -1));
    show(node());
    expect((await screen.findByTestId('maybe-saved', undefined, wait)).textContent).toContain(NOTE);
    await ready();
    press(save);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
  });

  it('a renewal fee handed back goes again with the day it first had', async () => {
    Object.assign(lending, { refundRenewalFee: (id: string, body: unknown, key: string) => answer(key, id, body) });
    const page = () => show(<HeldFeePanel loan={loan} held={100} />);
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^Hand back/ }, wait));
    await screen.findByText(WRONG);
    cleanup();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 });
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^Hand back/ }, wait));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
  });

  it('changed since, it is another entry and goes as it stands', async () => {
    const { name, draft, save, node, server } = DATED[1]!;
    server();
    saveDraft(sessionStorage, name, { key: 'key-changed', draft });
    show(node());
    fireEvent.click(await screen.findByRole('button', { name: save }, wait));
    await screen.findByText(WRONG);
    fireEvent.change(screen.getByLabelText('Amount withdrawn'), { target: { value: '500' } });
    press(save);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject([{ amount_minor: 500 }, 'key-changed']);
  });
});

describe('changed more than 7 days after its answer was lost (#1740)', () => {
  it.each(DATED.filter((d) => ['a withdrawal', 'an expense', 'a banking'].includes(d.form)))('$form stays in the form, and the person is told', async ({ name, draft, save, node, server }) => {
    server();
    saveDraft(sessionStorage, name, { key: `late-${name}`, draft });
    const ready = async () => waitFor(() => expect(screen.getByRole('button', { name: save }).getAttribute('data-not-ready')).not.toBe('true'), wait);
    show(node());
    await ready();
    press(save);
    await screen.findByText(WRONG);
    cleanup();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 86_400_000 });
    // The server has the first one for good and tells this one from it, so it refuses it as it does inside the 7 days.
    const refuse = async (body: unknown, key: string): Promise<never> => {
      sent.push([body, key]);
      const error = { code: 'idempotency_key_reused' };
      await markSent(key, async () => ({ response: new Response(null, { status: 422 }), error }));
      throw new RetailError(retailMessage(error, 422), 422, error.code);
    };
    Object.assign(retail, { createWithdrawal: refuse, createExpense: refuse, createBanking: refuse });
    show(node());
    const amount = () => screen.getByLabelText(/^Amount/) as HTMLInputElement;
    await ready();
    fireEvent.change(amount(), { target: { value: '500' } });
    // The day the form still holds is an earlier day by now.
    fireEvent.change(screen.getByLabelText('Why an earlier date'), { target: { value: 'Test reason' } });
    await ready();
    press(save);
    expect((await screen.findByText(/^The first entry sent from this form was saved/)).textContent).toContain('it was not saved');
    expect(sent.map(([body, key]) => [(body as { amount_minor: number }).amount_minor, key])).toEqual([[400, `late-${name}`], [500, `late-${name}`]]);
    expect(amount().value).toBe('500');
    cleanup();
    show(node());
    await screen.findByRole('button', { name: save }, wait);
    expect(amount().value).toBe('500');
  });
});

describe('Goods taken back, sent again to check', () => {
  const line = { id: 'l1', line_no: 1, product_id: 'p1', description: 'Test item', qty: '3.000', unit_price_minor: 100, line_total_minor: 300 };
  const sale = (over: Partial<Sale>): Sale => ({ id: 's1', sale_no: 'S-000001', branch_id: BRANCH, sale_date: today, payment_method: 'cash', status: 'completed', total_minor: 300, paid_minor: 300, balance_minor: 0, lines: [line], ...over }) as Sale;
  const page = () => show(<ReturnNewPage />, '/staff/retail/returns/new/$saleId', '/staff/retail/returns/new/s1');
  const given = (over: Partial<SaleReturn>): SaleReturn => ({ id: 'r1', status: 'completed', total_minor: 200, lines: [{ sale_line_id: 'l1', qty: '2.000', line_total_minor: 200 }], ...over }) as SaleReturn;
  const serve = (s: Sale, returns: SaleReturn[]) => Object.assign(retail, { getSale: async () => s, listSaleReturns: async () => returns, createSaleReturn: (id: string, body: unknown, key: string) => answer(key, id, body) });
  const giveBack = async () => {
    page();
    fireEvent.change(await screen.findByLabelText(/^Quantity to return/, undefined, wait), { target: { value: '2' } });
    press(/^Record the return/);
    await screen.findByText(WRONG);
    cleanup();
  };
  const again = async () => {
    page();
    await screen.findByTestId('maybe-saved', undefined, wait);
    expect(document.body.textContent).not.toMatch(/can still be returned\.|no balance to take/);
    press(/^Record the return/);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
  };

  it('really goes, with less left to give back by that very return', async () => {
    serve(sale({}), []);
    await giveBack();
    serve(sale({}), [given({ refund_minor: 200 })]);
    await again();
  });

  it('goes with the refund it first had, though that return settled what was owed', async () => {
    serve(sale({ payment_method: 'credit', paid_minor: 100, balance_minor: 200 }), []);
    await giveBack();
    expect(sent[0]).toMatchObject(['s1', { refund_method: 'account' }, expect.any(String)]);
    serve(sale({ payment_method: 'credit', paid_minor: 300, balance_minor: 0 }), [given({ account_credit_minor: 200 })]);
    page();
    await screen.findByTestId('maybe-saved', undefined, wait);
    expect(within(screen.getByRole('radiogroup', { name: 'Repay by' })).getByRole('radio', { checked: true }).getAttribute('aria-label')).toBe('Take it off what they owe');
    cleanup();
    await again();
  });

  it('is checked as before once the person changes it', async () => {
    serve(sale({}), []);
    await giveBack();
    serve(sale({}), [given({ refund_minor: 200 })]);
    page();
    fireEvent.change(await screen.findByLabelText(/^Quantity to return/, undefined, wait), { target: { value: '3' } });
    press(/^Record the return/);
    expect(await screen.findByText('At most 1 can still be returned.')).toBeTruthy();
    expect(sent).toHaveLength(1);
  });
});

describe('A waiver, sent again to check', () => {
  const row = (due: number) => ({ no: 1, due_date: today, fees_outstanding_minor: due }) as LoanScheduleRow;
  const sheet = (due: number) => show(<WaiveItemSheet loan={loan} row={row(due)} onClose={() => undefined} />);

  it('really goes, with less still due by that very waiver', async () => {
    Object.assign(lending, { waiveItem: (id: string, no: number, body: unknown, key: string) => answer(key, id, no, body) });
    saveDraft(sessionStorage, `lending-waive:${ME}:ln-1:1`, { key: 'key-waive', draft: { component: 'fee', amount: '150', reason: 'Test reason' } });
    sheet(200);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the waiver' }, wait));
    press(/^Send waiver/);
    await screen.findByText(WRONG);
    cleanup();
    sheet(50);
    await screen.findByTestId('maybe-saved', undefined, wait);
    press('Check the waiver');
    expect(document.body.textContent).not.toMatch(/are still due\.|Still due after/);
    press(/^Send waiver/);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
  });
});

describe('what went out under a key', () => {
  it('is kept while it may be recorded, for each state of the form, and no longer', async () => {
    const lost = () => markSent('k1', () => Promise.reject(new TypeError('lost'))).catch(() => undefined);
    keepSent('k1', { a: 1 }, { day: 'first' });
    expect(sentAs('k1', { a: 1 })).toBeNull();
    await lost();
    keepSent('k1', { a: 1 }, { day: 'second' });
    keepSent('k1', { a: 2 }, { day: 'other' });
    expect(sentAs('k1', { a: 1 })).toEqual({ day: 'first' });
    expect(sentAs('k1', { a: 2 })).toEqual({ day: 'other' });
    expect(sentAs('k1', { a: 3 })).toBeNull();
    await markSent('k1', async () => ({ response: new Response(null, { status: 200 }) }));
    expect(sentAs('k1', { a: 1 })).toBeNull();
    expect(JSON.stringify(sessionStorage)).not.toContain('first');
  });
});
