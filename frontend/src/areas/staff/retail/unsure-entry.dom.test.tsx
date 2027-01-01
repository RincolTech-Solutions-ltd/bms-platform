// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Investment, InvestmentTransaction } from '../../../api/investments';
import type { Loan, LoanScheduleRow, LoanTransaction } from '../../../api/lending';
import { RetailError, businessToday, daysBefore, retail, type Advance, type Expense, type Purchase, type Sale } from '../../../api/retail';
import { retailMessage } from '../../../api/retail-errors';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import type { SavingsAccount, SavingsTransaction } from '../../../api/savings';
import { markSent } from '../../../api/sent-keys';
import { showDate } from '../../../app/ui/PeriodPicker';
import { StaffContext } from '../context';
import { DisburseForm, ReverseForm as ReversePayment, WriteOffForm } from '../lending/actions';
import { CollectForm, type CollectTarget } from '../lending/collect';
import { HeldFeePanel } from '../lending/held-fee';
import { EarlyWithdrawalForm, FundForm, PayForm, ReverseForm as ReverseInvestment, RolloverForm } from '../lending/investment-actions';
import { RenewPanel } from '../lending/renew';
import { CloseForm, ReverseSavingsForm } from '../lending/savings-forms';
import { WaiveItemSheet } from '../lending/waive-item';
import { AdvanceForm, RepayAdvanceScreen, RepaymentForm } from './advances';
import { AddBankingScreen, BankingForm } from './banking';
import { ExpenseForm } from './expenses';
import { ReceiveAgainstOrderPage } from './goods-receive';
import { loadDraft, saveDraft } from './idempotency';
import { CorrectPanel } from './restocks';
import { ReturnNewPage } from './return-new';
import { SavingsForm } from './savings';
import { WithdrawalForm } from './withdrawals';

// Issue #1576: a money form with no Clear of its own keeps an entry whose answer never came, with its key. It says so, and offers a new
// entry, which asks first. Without the words a second, genuine entry of the same amount went under the old key, was answered with the first
// one, and was lost. Fabricated people and amounts.

vi.setConfig({ testTimeout: 20000 });

const admin = { ...mockMe('admin'), modules: ['retail', 'lending'], module_capabilities: { retail: ['purchasing', 'returns'] } };
const BRANCH = admin.branches?.[0]?.id ?? '';
const ME = admin.user_id ?? '';
const today = businessToday();
const wait = { timeout: 8000 };
const WRONG = 'Something went wrong.';
const answered = (status: number, code?: string) => async () => ({ response: new Response(null, { status }), error: { code } });

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(retail, createMockRetail());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(node: ReactElement, path = '/', at = path, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path, component: () => node });
  const rest = createRoute({ getParentRoute: () => root, path: '$', component: () => null });
  const router = createRouter({ routeTree: root.addChildren([page, rest]), history: createMemoryHistory({ initialEntries: [at] }) });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch: BRANCH }}>
        <RouterProvider router={router as never} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** A server that keeps one entry for each key, answers a key it knows with its first entry, and whose first answer is an error. */
function keyedServer<B>(saved: (body: B) => unknown) {
  const kept = new Map<string, B>();
  let failed = false;
  const write = async (body: B, key: string) => {
    if (!kept.has(key)) kept.set(key, body);
    if (!failed) {
      failed = true;
      await markSent(key, answered(500));
      throw new RetailError(WRONG, 500);
    }
    await markSent(key, answered(200));
    return saved(kept.get(key) as B) as never;
  };
  return { kept, write };
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const loan = { id: 'ln-1', loan_no: 'LN-000001', currency: 'UGX', status: 'active', approved_principal_minor: 1000, approved_term_count: 3 } as Loan;
const inv = { id: 'iv-1', account_no: 'IV-000001', currency: 'UGX', principal_minor: 1000, principal_held_minor: 1000, return_available_minor: 100, return_accrued_minor: 100 } as Investment;
const account = { id: 'sa-1', account_no: 'SV-000001', currency: 'UGX', balance_minor: 800, available_minor: 800, status: 'active' } as SavingsAccount;
const collect = { kind: 'loan', id: 'ln-1', currency: 'UGX', suggested: null, amountHint: '', intro: 'the loan', start: async () => ({}), invalidate: [], receiptKey: ['x'], receipts: async () => [] } as unknown as CollectTarget;
const sale = { id: 's1', sale_no: 'S-000001', branch_id: BRANCH, sale_date: today, payment_method: 'cash', status: 'completed', total_minor: 1200, paid_minor: 1200, balance_minor: 0, lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test item', qty: '1.000', unit_price_minor: 1200, line_total_minor: 1200 }] } as Sale;
const old = { id: 'e1', branch_id: BRANCH, business_date: today, amount_minor: 500 } as Expense;

const FORMS: { form: string; name: string; button?: string; draft: unknown; node: () => ReactElement; path?: string; at?: string; before?: () => void }[] = [
  { form: 'an advance', name: `advance:${ME}:${BRANCH}`, button: 'This is a new advance', draft: { date: today, partyId: '', takenById: '', principal: '400', purpose: '' }, node: () => <AdvanceForm branchId={BRANCH} /> },
  { form: 'a repayment of an advance', name: `repayment:${ME}:${BRANCH}`, button: 'This is a new repayment', draft: { date: today, advanceId: 'a1', method: 'cash', amount: '400' }, node: () => <RepaymentForm branchId={BRANCH} /> },
  { form: 'an expense', name: `expense:${ME}:${BRANCH}`, button: 'This is a new expense', draft: { date: today, categoryId: '', itemId: '', partyId: '', amount: '400', explanation: '' }, node: () => <ExpenseForm branchId={BRANCH} /> },
  { form: 'an edited expense', name: `expense-edit:${ME}:e1`, draft: { date: today, categoryId: '', itemId: '', partyId: '', amount: '400', explanation: '' }, node: () => <ExpenseForm branchId={BRANCH} replaces={old} /> },
  { form: 'a banking', name: `banking:${ME}:${BRANCH}`, button: 'This is a new banking', draft: { date: today, amount: '400', reference: '' }, node: () => <BankingForm branchId={BRANCH} /> },
  { form: 'savings', name: `savings:${ME}:${BRANCH}`, draft: { date: today, amount: '400', reason: '', other: '' }, node: () => <SavingsForm branchId={BRANCH} /> },
  { form: 'a withdrawal', name: `withdrawal:${ME}:${BRANCH}`, button: 'This is a new withdrawal', draft: { date: today, amount: '400', purpose: '' }, node: () => <WithdrawalForm branchId={BRANCH} /> },
  { form: 'the void of a purchase', name: `restock-void:${ME}:p1`, draft: { reason: 'Wrong quantity' }, node: () => <CorrectPanel purchase={{ id: 'p1' } as Purchase} onDone={() => undefined} onCancel={() => undefined} /> },
  {
    form: 'goods taken back', name: `sale-return:${ME}:s1`, draft: { rows: {}, refund: '', moneyMethod: '', refundBranchId: '', note: 'Test note' }, node: () => <ReturnNewPage />, path: '/staff/retail/returns/new/$saleId', at: '/staff/retail/returns/new/s1',
    before: () => Object.assign(retail, { getSale: async () => sale, listSaleReturns: async () => [] }),
  },
  {
    form: 'goods received against an order', name: `goods-received:${ME}:o1`, draft: { branchId: BRANCH, supplierId: '', receivedOn: today, note: 'Test note', lines: [] }, node: () => <ReceiveAgainstOrderPage />,
    path: '/staff/retail/purchase-orders/$orderId/receive', at: '/staff/retail/purchase-orders/o1/receive',
    before: () => Object.assign(retail, { getPurchaseOrder: async () => ({ id: 'o1', order_no: 'PO-000001', status: 'sent', branch_id: BRANCH, lines: [] }) }),
  },
  { form: 'a payment link', name: `lending-collect:${ME}:ln-1`, button: 'This is a new payment link', draft: { amount: '400', phone: '0700000000' }, node: () => <CollectForm target={collect} /> },
  { form: 'a waiver', name: `lending-waive:${ME}:ln-1:1`, draft: { component: 'fee', amount: '100', reason: 'Test reason' }, node: () => <WaiveItemSheet loan={loan} row={{ no: 1, due_date: today, fees_outstanding_minor: 200 } as LoanScheduleRow} onClose={() => undefined} /> },
  { form: 'a fee handed back', name: `lending-fee-back:${ME}:ln-1`, draft: { method: 'bank' }, node: () => <HeldFeePanel loan={loan} held={100} /> },
  { form: 'a renewal', name: `lending-renew:${ME}:ln-1`, draft: { valueDate: today, collect: '100', method: 'cash', term: '3', rate: '', reason: '', startedOn: today }, node: () => <RenewPanel loan={loan} held={0} onClose={() => undefined} /> },
  { form: 'a disbursement', name: `lending-disburse:${ME}:ln-1`, draft: { date: today, method: 'bank', reference: '', startedOn: today }, node: () => <DisburseForm loan={loan} /> },
  { form: 'the reversal of a loan payment', name: `lending-reverse:${ME}:t1`, draft: 'Test reason', node: () => <ReversePayment loanId="ln-1" txn={{ id: 't1' } as LoanTransaction} /> },
  { form: 'a loan written off', name: `lending-write-off:${ME}:ln-1`, draft: 'Test reason', node: () => <WriteOffForm loan={loan} /> },
  { form: 'the closing of a savings account', name: `savings-close:${ME}:sa-1`, draft: { method: 'bank', reason: '' }, node: () => <CloseForm account={account} /> },
  { form: 'the reversal of a savings entry', name: `savings-reverse:${ME}:t1`, draft: 'Test reason', node: () => <ReverseSavingsForm account={account} txn={{ id: 't1' } as SavingsTransaction} /> },
  { form: 'the funding of an investment', name: `invest-fund:${ME}:iv-1`, draft: { date: today, method: 'bank', reference: '', startedOn: today }, node: () => <FundForm inv={inv} /> },
  { form: 'a return paid', name: `invest-pay_return:${ME}:iv-1`, button: 'This is a new payment', draft: { method: 'bank', reference: '' }, node: () => <PayForm inv={inv} kind="pay_return" /> },
  { form: 'a rollover', name: `invest-rollover:${ME}:iv-1`, draft: 'rollover_principal', node: () => <RolloverForm inv={inv} onDone={() => undefined} /> },
  { form: 'an early withdrawal', name: `invest-early:${ME}:iv-1`, draft: { method: 'cash', reason: 'Test reason' }, node: () => <EarlyWithdrawalForm inv={inv} /> },
  { form: 'the reversal of an investment entry', name: `invest-reverse:${ME}:t1`, draft: 'Test reason', node: () => <ReverseInvestment inv={inv} txn={{ id: 't1' } as InvestmentTransaction} /> },
];

describe('a money form without Clear', () => {
  it.each(FORMS)('$form: says that what was sent may be saved, and asks before it starts a new one', async ({ name, button = 'Start again', draft, node, path, at, before }) => {
    before?.();
    saveDraft(sessionStorage, name, { key: 'key-1', draft });
    await markSent('key-1', () => Promise.reject(new TypeError('lost'))).catch(() => undefined);
    show(node(), path, at);
    expect((await screen.findByTestId('maybe-saved', undefined, wait)).textContent).toContain('This may already be saved. Send it again to check: it is never saved twice.');
    press(button);
    expect(screen.getByTestId('confirm-clear')).toBeTruthy();
    press('Keep it');
    expect(loadDraft(sessionStorage, name, null)).toMatchObject({ key: 'key-1', draft });
    press(button);
    press('Clear it');
    await waitFor(() => expect(loadDraft(sessionStorage, name, null).key).not.toBe('key-1'));
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    expect(screen.queryByRole('button', { name: button })).toBeNull();
  });

  it.each(FORMS)('$form: sent more than 6 days ago, with nothing typed left on the phone: it says what to check (#1734)', async ({ name, node, path, at, before }) => {
    before?.();
    sessionStorage.setItem(`retail-draft:sent-earlier:key-1:${name}`, JSON.stringify({ key: 'key-1' }));
    sessionStorage.setItem('bms-key-sent:key-1', String(-Date.now()));
    show(node(), path, at);
    expect((await screen.findByTestId('maybe-saved', undefined, wait)).textContent).toMatch(/^An? [a-z -]+ was sent on \d+ [A-Z][a-z]+\. Check whether it was recorded before you enter it again\./);
    press('Remove this note');
    press('Yes, remove this note');
    await waitFor(() => expect(screen.queryByTestId('maybe-saved')).toBeNull());
    expect(sessionStorage.getItem('bms-key-sent:key-1')).toBeNull();
    expect(Object.keys(sessionStorage).filter((k) => k.includes('sent-earlier'))).toEqual([]);
  });

  it('says nothing while nothing was sent', async () => {
    saveDraft(sessionStorage, `withdrawal:${ME}:${BRANCH}`, { key: 'key-never-sent', draft: { date: today, amount: '400', purpose: '' } });
    show(<WithdrawalForm branchId={BRANCH} />);
    await screen.findByLabelText('Amount withdrawn');
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    expect(screen.queryByRole('button', { name: 'This is a new withdrawal' })).toBeNull();
  });

  it('on a key the server says was used: says the first one is saved, and asks before it starts another', async () => {
    const write = vi.fn(async () => { throw new RetailError(retailMessage({ code: 'idempotency_key_reused' }, 422), 422, 'idempotency_key_reused'); });
    Object.assign(retail, { createWithdrawal: write });
    show(<WithdrawalForm branchId={BRANCH} />);
    await screen.findByLabelText('Amount withdrawn');
    type('Amount withdrawn', '400');
    press(/^Save withdrawal/);
    expect((await screen.findByText(/^The first entry sent from this form was saved/)).textContent).toContain('Look at the first one before you enter another.');
    expect(document.body.textContent).not.toMatch(/enter it again|This may already be saved/);
    press('This is a new withdrawal');
    expect(screen.getByTestId('confirm-clear').textContent).toContain('The first one is saved.');
    expect((screen.getByLabelText('Amount withdrawn') as HTMLInputElement).value).toBe('400');
    press('Clear it');
    expect((screen.getByLabelText('Amount withdrawn') as HTMLInputElement).value).toBe('');
  });
});

const owing: Advance = { id: 'a1', advance_no: 'ADV-000001', party_name: 'Test Owner 01', principal_minor: 800, balance_minor: 800 };

describe('a second real entry of the same amount', () => {
  it('on Repay an advance is recorded too, once the person says it is a new one', async () => {
    const { kept, write } = keyedServer<{ amount_minor?: number }>((body) => ({ id: 'r1', amount_minor: body.amount_minor }));
    Object.assign(retail, { listAdvances: async () => [owing], createRepayment: (_id: string, body: { amount_minor?: number }, key: string) => write(body, key) });
    show(<RepaymentForm branchId={BRANCH} />);
    await screen.findByRole('option', { name: /ADV-000001/ }, wait);
    const fill = () => { type('Advance being repaid', 'a1'); type('Amount repaid', '400'); };
    fill();
    press(/^Save repayment/);
    await screen.findByText(WRONG);
    press('This is a new repayment');
    press('Clear it');
    fill();
    press(/^Save repayment/);
    await waitFor(() => expect([...kept.values()].map((b) => b.amount_minor)).toEqual([400, 400]));
  });

  it('on Repay an advance: sent again to check, also when that repayment took the advance off the list', async () => {
    const { kept, write } = keyedServer<{ amount_minor?: number }>((body) => ({ id: 'r1', amount_minor: body.amount_minor, balance_minor: 0 }));
    Object.assign(retail, { listAdvances: async () => [], createRepayment: (_id: string, body: { amount_minor?: number }, key: string) => write(body, key) });
    saveDraft(sessionStorage, `repayment:${ME}:${BRANCH}`, { key: 'key-1', draft: { date: today, advanceId: 'a1', method: 'cash', amount: '800' } });
    await write({ amount_minor: 800 }, 'key-1').catch(() => undefined);
    show(<RepayAdvanceScreen />);
    await screen.findByTestId('maybe-saved', undefined, wait);
    expect((screen.getByLabelText('Advance being repaid') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('The advance you chose');
    press(/^Save repayment/);
    expect(await screen.findByText('Repayment recorded')).toBeTruthy();
    expect(kept.size).toBe(1);
    expect(document.body.textContent).toContain('repaid on the advance.');
  });
});

describe('Add banking sent again', () => {
  // Nobody chose the day, so none is kept (issue #1842).
  const banking = { date: '', amount: null, reference: '' };

  it('sends the amount it filled in the first time, whatever the figures say since', async () => {
    let expected = 700;
    const { kept, write } = keyedServer<{ amount_minor?: number }>((body) => ({ id: 'b1', business_date: today, amount_minor: body.amount_minor }));
    const createBanking = vi.fn(write);
    Object.assign(retail, { bankingExpected: async () => ({ cash_expected_minor: expected, banked_so_far_minor: 0 }), createBanking });
    show(<BankingForm branchId={BRANCH} />);
    await waitFor(() => expect((screen.getByLabelText('Amount banked') as HTMLInputElement).value).toBe('700'), wait);
    press(/^Save banking/);
    await screen.findByText(WRONG);
    cleanup();
    expected = 0;
    show(<BankingForm branchId={BRANCH} />);
    await screen.findByTestId('maybe-saved', undefined, wait);
    await screen.findByText('Cash expected');
    press(/^Save banking/);
    await waitFor(() => expect(createBanking).toHaveBeenCalledTimes(2));
    expect(createBanking.mock.calls[1]).toEqual(createBanking.mock.calls[0]);
    expect(kept.size).toBe(1);
  });

  it('fills the amount in anew after a clear refusal', async () => {
    Object.assign(retail, {
      bankingExpected: async () => ({ cash_expected_minor: 700, banked_so_far_minor: 0 }),
      createBanking: async () => { throw new RetailError('Refused.', 422, 'validation_failed'); },
    });
    show(<BankingForm branchId={BRANCH} />);
    await waitFor(() => expect((screen.getByLabelText('Amount banked') as HTMLInputElement).value).toBe('700'), wait);
    press(/^Save banking/);
    await screen.findByText('Refused.');
    await waitFor(() => expect(loadDraft(sessionStorage, `banking:${ME}:${BRANCH}`, null).draft).toEqual(banking));
  });

  it('fills the amount in anew when the form was left before the refusal came', async () => {
    let refuse: () => void = () => undefined;
    Object.assign(retail, {
      bankingExpected: async () => ({ cash_expected_minor: 700, banked_so_far_minor: 0 }),
      createBanking: () => new Promise((_, no) => { refuse = () => no(new RetailError('Refused.', 422, 'validation_failed')); }),
    });
    const stored = () => loadDraft<{ amount?: string | null } | null>(sessionStorage, `banking:${ME}:${BRANCH}`, null).draft;
    show(<BankingForm branchId={BRANCH} />);
    await waitFor(() => expect((screen.getByLabelText('Amount banked') as HTMLInputElement).value).toBe('700'), wait);
    press(/^Save banking/);
    await waitFor(() => expect(stored()?.amount).toBe('700'));
    cleanup();
    refuse();
    await waitFor(() => expect(stored()).toEqual(banking));
  });

  it.each([['today', false], ['earlier days', true]])('started anew for the cash of %s, fills in nothing until figures read after that are in', async (_of, ofEarlier) => {
    let left = 700;
    let held: (() => void)[] | null = null;
    const answer = async <T,>(make: () => T): Promise<T> => {
      const made = make();
      await new Promise<void>((done) => { if (held) held.push(done); else done(); });
      return made;
    };
    const { kept, write } = keyedServer<{ amount_minor?: number }>((body) => ({ id: 'b1', business_date: today, amount_minor: body.amount_minor }));
    Object.assign(retail, {
      createBanking: write,
      bankingExpected: () => answer(() => ({ cash_expected_minor: left, banked_so_far_minor: 0 })),
      cashDaily: () => answer(() => ({ items: [{ branch_id: BRANCH, business_date: daysBefore(today, 1), unbanked_running_minor: left }, { branch_id: BRANCH, business_date: today, unbanked_running_minor: left }] })),
    });
    const amount = () => (screen.getByLabelText('Amount banked') as HTMLInputElement).value;
    show(<BankingForm branchId={BRANCH} earlier={ofEarlier ? daysBefore(today, 1) : undefined} />);
    await waitFor(() => expect(amount()).toBe('700'), wait);
    press(/^Save banking/);
    await screen.findByText(WRONG);
    left = 50;
    held = [];
    press('This is a new banking');
    press('Clear it');
    expect(amount()).toBe('');
    await waitFor(() => expect(held?.length).toBe(ofEarlier ? 2 : 1));
    expect(amount()).toBe('');
    press(/^Save banking/);
    expect(kept.size).toBe(1);
    held.forEach((done) => done());
    held = null;
    await waitFor(() => expect(amount()).toBe('50'));
  });

  it('started anew and the app loaded again, does not fill in from the figures the phone kept before that', async () => {
    const figures = { cash_expected_minor: 700, banked_so_far_minor: 0 };
    let down = false;
    Object.assign(retail, { bankingExpected: () => (down ? new Promise(() => undefined) : Promise.resolve(figures)), createBanking: keyedServer(() => ({})).write });
    show(<BankingForm branchId={BRANCH} />);
    await waitFor(() => expect((screen.getByLabelText('Amount banked') as HTMLInputElement).value).toBe('700'), wait);
    press(/^Save banking/);
    await screen.findByText(WRONG);
    down = true;
    press('This is a new banking');
    press('Clear it');
    cleanup();
    const client = new QueryClient();
    client.setQueryData(['retail', 'banking-expected', BRANCH, today], figures, { updatedAt: Date.now() - 60_000 });
    show(<BankingForm branchId={BRANCH} />, '/', '/', client);
    await screen.findByText('Cash expected', undefined, wait);
    expect((screen.getByLabelText('Amount banked') as HTMLInputElement).value).toBe('');
  });

  // Issue #1575: the read of the cash book holds Save back only while it still has an amount to give.
  it('from Close the day can be saved with a typed amount while the cash book is still being read', async () => {
    const createBanking = vi.fn(async () => ({ id: 'b1', business_date: today, amount_minor: 300 }));
    Object.assign(retail, { bankingExpected: async () => ({ cash_expected_minor: 700, banked_so_far_minor: 0 }), cashDaily: () => new Promise(() => undefined), createBanking });
    window.history.replaceState(null, '', `/?earlier=${daysBefore(today, 1)}`);
    show(<AddBankingScreen />);
    await screen.findByText('Cash expected', undefined, wait);
    expect((screen.getByLabelText('Amount banked') as HTMLInputElement).value).toBe('');
    press(/^Save banking/);
    expect(createBanking).not.toHaveBeenCalled();
    type('Amount banked', '300');
    press(/^Save banking/);
    await waitFor(() => expect(createBanking).toHaveBeenCalledTimes(1));
    window.history.replaceState(null, '', '/');
  });
});

describe('Goods received against an order', () => {
  it('sends again exactly what it sent, also when less is still to come since', async () => {
    let received = '0.000';
    const { kept, write } = keyedServer<object>(() => ({ id: 'g1', lines: [] }));
    const createGoodsReceipt = vi.fn(write);
    Object.assign(retail, {
      createGoodsReceipt,
      getPurchaseOrder: async () => ({ id: 'o1', order_no: 'PO-000001', status: 'partly_received', branch_id: BRANCH, supplier_id: 's1', lines: [{ id: 'ol1', line_no: 1, product_id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '5.000', received_qty: received, unit_cost_minor: 100 }] }),
    });
    const page = () => show(<ReceiveAgainstOrderPage />, '/staff/retail/purchase-orders/$orderId/receive', '/staff/retail/purchase-orders/o1/receive');
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^(Save|Record|Receive)/ }, wait));
    await screen.findByText(WRONG);
    cleanup();
    received = '3.000';
    page();
    await screen.findByTestId('maybe-saved', undefined, wait);
    press(/^(Save|Record|Receive)/);
    await waitFor(() => expect(createGoodsReceipt).toHaveBeenCalledTimes(2));
    expect(createGoodsReceipt.mock.calls[1]).toEqual(createGoodsReceipt.mock.calls[0]);
    expect(kept.size).toBe(1);
  });
});

describe('Goods received against an order, after the first try', () => {
  const lines = (received: string) => [{ id: 'ol1', line_no: 1, product_id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '5.000', received_qty: received, unit_cost_minor: 100 }];
  const page = () => show(<ReceiveAgainstOrderPage />, '/staff/retail/purchase-orders/$orderId/receive', '/staff/retail/purchase-orders/o1/receive');
  const order = (status: string, received: string) => ({ getPurchaseOrder: async () => ({ id: 'o1', order_no: 'PO-000001', status, branch_id: BRANCH, supplier_id: 's1', lines: lines(received) }) });

  it('can still be checked when that delivery completed the order, and a new one can be started', async () => {
    const { kept, write } = keyedServer<object>(() => ({ id: 'g1', lines: [] }));
    const createGoodsReceipt = vi.fn(write);
    Object.assign(retail, { createGoodsReceipt, ...order('sent', '0.000') });
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^(Save|Record|Receive)/ }, wait));
    await screen.findByText(WRONG);
    cleanup();
    Object.assign(retail, order('received', '5.000'));
    page();
    expect((await screen.findByText(/^This order takes no more goods/, undefined, wait)).textContent).toContain('may already be in it');
    expect(screen.getByRole('button', { name: 'Start again' })).toBeTruthy();
    press(/^(Save|Record|Receive)/);
    await waitFor(() => expect(createGoodsReceipt).toHaveBeenCalledTimes(2));
    expect(createGoodsReceipt.mock.calls[1]).toEqual(createGoodsReceipt.mock.calls[0]);
    expect(kept.size).toBe(1);
  });

  it('fills in what is still to come anew after a clear refusal, also when the form was left before it came', async () => {
    let refuse: () => void = () => undefined;
    Object.assign(retail, { createGoodsReceipt: () => new Promise((_, no) => { refuse = () => no(new RetailError('Refused.', 422, 'validation_failed')); }), ...order('sent', '0.000') });
    const stored = () => (loadDraft(sessionStorage, `goods-received:${ME}:o1`, null) as { draft: { lines: unknown[] } | null }).draft?.lines.length;
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^(Save|Record|Receive)/ }, wait));
    await waitFor(() => expect(stored()).toBe(1));
    cleanup();
    refuse();
    await waitFor(() => expect(stored()).toBe(0));
  });
});

describe('Add savings', () => {
  const name = `savings:${ME}:${BRANCH}`;
  const yesterday = daysBefore(today, 1);
  const before = daysBefore(today, 2);
  const choose = (day: string) => fireEvent.change(document.getElementById('savings-date') as HTMLInputElement, { target: { value: day } });
  let recorded: string[] = [];
  const open = async () => {
    recorded = [];
    Object.assign(retail, {
      savingsSuggestion: async ({ date }: { date?: string }) => ({ suggestion_token: 't', business_date: date, total_sold_minor: 900, suggested_minor: 100, daily_profit_minor: 300, ...(recorded.includes(date ?? '') ? { existing_id: 'x', existing_amount_minor: 100 } : {}) }),
      createSavings: async (_body: unknown, key: string) => { await markSent(key, answered(500)); throw new RetailError(WRONG, 500); },
    });
    show(<SavingsForm branchId={BRANCH} />);
    await screen.findByText('Suggested savings', undefined, wait);
    press(/^Save savings/);
    await screen.findByText(WRONG);
    const { key } = loadDraft(sessionStorage, name, null);
    cleanup();
    return key;
  };

  it('starts a new entry under a new key for another day, once the day it was sent for is recorded', async () => {
    const key = await open();
    recorded = [today];
    show(<SavingsForm branchId={BRANCH} />);
    await screen.findByText(/Savings are already recorded for this shop on this day/, undefined, wait);
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    choose(yesterday);
    await waitFor(() => expect(loadDraft(sessionStorage, name, null)).toMatchObject({ draft: { date: yesterday } }));
    expect(loadDraft(sessionStorage, name, null).key).not.toBe(key);
  });

  it('goes on saying it, for the day it was sent for, when only another day is recorded', async () => {
    const key = await open();
    recorded = [yesterday];
    show(<SavingsForm branchId={BRANCH} />);
    await screen.findByText('Suggested savings', undefined, wait);
    choose(yesterday);
    await screen.findByText(/Savings are already recorded for this shop on this day/, undefined, wait);
    expect(screen.getByTestId('maybe-saved').textContent).toContain(`It was sent for ${showDate(today)}.`);
    choose(before);
    await waitFor(() => expect(loadDraft(sessionStorage, name, null)).toMatchObject({ draft: { date: before } }));
    expect(loadDraft(sessionStorage, name, null).key).toBe(key);
  });
});
