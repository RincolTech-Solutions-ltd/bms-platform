// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Loan } from '../../../api/lending';
import { businessToday } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import type { SavingsAccount } from '../../../api/savings';
import { barButton, later, openedFromElsewhere, tapBar } from '../../../test-utils/bar-press';
import { StaffContext } from '../context';

vi.unmock('../../../app/ui/bar-wait');
vi.setConfig({ testTimeout: 20_000 });

// Two quick taps on a loan or a savings account never move money (issue #1506, ADR-229 point 8): the button that pays out, records
// or confirms comes up where the first tap was, and takes no press until the wait is over. Then one press sends one request, with
// the amount that stood on the button. All names and figures are invented.

const lend = { getSchedule: vi.fn(), listTransactions: vi.fn(), disburse: vi.fn(), repay: vi.fn() };
const save = { deposit: vi.fn(), withdraw: vi.fn() };

vi.mock('../../../api/lending', async (original) => {
  const real = await original<typeof import('../../../api/lending')>();
  return { ...real, lending: new Proxy({}, { get: (_t, name: string) => (name in lend ? lend[name as keyof typeof lend] : (real.lending as never)[name]) }) };
});
vi.mock('../../../api/savings', async (original) => {
  const real = await original<typeof import('../../../api/savings')>();
  return { ...real, savings: new Proxy({}, { get: (_t, name: string) => (name in save ? save[name as keyof typeof save] : (real.savings as never)[name]) }) };
});
vi.mock('./application-view', async (original) => ({ ...(await original<typeof import('./application-view')>()), ApplicationPanel: () => null }));

const { LoanView } = await import('./loan');
const { MoneyForm } = await import('./savings-forms');

const ID = '22222222-2222-4222-8222-222222222222';
const me = { ...mockMe('admin'), full_name: 'Test Cashier 03', modules: ['lending'], permissions: ['lending.loans.read', 'lending.disbursements.request', 'lending.repayments.create'], permission_scopes: undefined };
const loan = (status: string): Loan => ({ id: ID, loan_no: 'LN000031', member_no: 'M-0051', status, currency: 'UGX', approved_principal_minor: 1_250_000, approved_term_count: 1, term_unit: 'month', balances: { total_outstanding_minor: 1_250_000 } });
const account: SavingsAccount = { id: ID, account_no: 'SV000101', member_name: 'Test Saver 01', member_no: 'M000201', currency: 'UGX', balance_minor: 900_000, available_minor: 900_000 } as SavingsAccount;

function show(page: ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
      <StaffContext.Provider value={{ me, branch: null }}>{page}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const amount = (value: string) => fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value } });
/** A repayment draft kept in the tab, so the form opens ready to send. */
const keptRepayment = () => sessionStorage.setItem(`retail-draft:lending-repay:${me.user_id ?? ''}:${ID}`, JSON.stringify({
  key: 'test-key-1506', draft: { amount: '45000', valueDate: businessToday(), method: 'cash', reference: '', startedOn: businessToday() },
}));

const FORMS: { name: string; open: () => void; first: string; then: string; sent: string; post: ReturnType<typeof vi.fn>; body?: Record<string, unknown> }[] = [
  { name: 'Disburse', open: () => show(<LoanView loan={loan('approved')} memberName="Test Borrower 51" />), first: 'Disburse', then: 'Disburse', sent: 'UGX 1,250,000', post: lend.disburse },
  { name: 'Record repayment with a kept draft', open: () => { keptRepayment(); show(<LoanView loan={loan('active')} memberName="Test Borrower 51" />); }, first: 'Record repayment', then: 'Record repayment', sent: 'UGX 45,000', post: lend.repay, body: { amount_minor: 45_000 } },
  { name: 'Deposit', open: () => { show(<MoneyForm account={account} kind="deposit" />); amount('70000'); }, first: 'Review deposit UGX 70,000', then: 'Confirm deposit', sent: 'UGX 70,000', post: save.deposit, body: { amount_minor: 70_000 } },
  { name: 'Withdrawal', open: () => { show(<MoneyForm account={account} kind="withdraw" />); amount('30000'); }, first: 'Review withdrawal UGX 30,000', then: 'Confirm withdrawal', sent: 'UGX 30,000', post: save.withdraw, body: { amount_minor: 30_000 } },
];

beforeEach(() => {
  sessionStorage.clear();
  lend.getSchedule.mockResolvedValue({ currency: 'UGX', items: [] });
  lend.listTransactions.mockResolvedValue([]);
  for (const post of [lend.disburse, lend.repay, save.deposit, save.withdraw]) post.mockImplementation(() => new Promise(() => undefined));
  openedFromElsewhere();
});
afterEach(() => {
  cleanup();
  [...Object.values(lend), ...Object.values(save)].forEach((m) => m.mockReset());
});

describe.each(FORMS)('$name', (f) => {
  it.each([0, 150])('two taps %i ms apart send nothing; one after the wait sends once, for the amount on the button', async (ms) => {
    f.open();
    expect(barButton().textContent).toBe(f.first);
    tapBar();
    if (ms > 0) await later(ms);
    expect(barButton().textContent).toBe(`${f.then} ${f.sent}`);
    tapBar();
    await later(20);
    expect(f.post).not.toHaveBeenCalled();
    await later(650);
    tapBar();
    tapBar();
    await later(20);
    expect(f.post).toHaveBeenCalledTimes(1);
    expect(f.post.mock.calls[0]?.[0]).toBe(ID);
    if (f.body) expect(f.post.mock.calls[0]?.[1]).toMatchObject(f.body);
  });
});
