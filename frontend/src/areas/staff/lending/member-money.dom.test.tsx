// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { investments } from '../../../api/investments';
import { lending, type LoanListItem, type MemberLoanPosition } from '../../../api/lending';
import { LendingApiContext } from '../../../api/lending-context';
import type { MemberRecord } from '../../../api/members';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import { businessToday, daysBefore } from '../../../api/retail';
import { savings } from '../../../api/savings';
import { showDate } from '../../../app/ui/DateField';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { MemberView } from './member-page';
import { memberStep } from './member-state';

// A member's page opens on what they owe and takes a payment where they are (issue #1514). Every name and figure is invented.

const B1 = '00000000-0000-4000-8000-0000000000b1';
const B2 = '00000000-0000-4000-8000-0000000000b2';
const today = businessToday();
const soon = daysBefore(today, -18);
const member: MemberRecord = { id: 'm1', branch_id: B1, member_no: 'M000201', full_name: 'Test Borrower 01', phone_e164: '+256700000021', kyc_status: 'verified', status: 'active', id_type: 'nin', national_id: 'CM000000000001', village: 'Test Village', version: 1, currency: 'UGX' };
const running = (id: string, no: string, more: Partial<LoanListItem> = {}): LoanListItem => ({ id, loan_no: no, branch_id: B1, member_id: 'm1', status: 'active', currency: 'UGX', total_outstanding_minor: 450_000, days_late_now: 0, next_due_date: soon, ...more });
const CASHIER = ['lending.members.read', 'lending.loans.read', 'lending.repayments.create'];

let repay: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(lending, 'getLoan').mockImplementation(async (id) => ({ id, balances: { arrears_minor: id === 'late' ? 120_000 : 0 } }));
  vi.spyOn(lending, 'getSchedule').mockResolvedValue({ currency: 'UGX', items: [{ no: 1, due_date: soon, outstanding_minor: 90_000 }] });
  vi.spyOn(savings, 'listAccounts').mockResolvedValue({ items: [{ id: 's1', account_no: 'SV000101', product_name: 'Test savings', status: 'dormant', balance_minor: 70_000, currency: 'UGX' }] });
  vi.spyOn(investments, 'list').mockResolvedValue({ items: [{ id: 'i1', account_no: 'IV000101', product_name: 'Test investment', status: 'active', principal_minor: 800_000, return_available_minor: 5_000, maturity_date: soon, currency: 'UGX' }] });
  repay = vi.spyOn(lending, 'repay').mockResolvedValue({ loan_status: 'closed', transaction: { txn_type: 'repayment', receipt_no: 'RC-000001', amount_minor: 450_000, value_date: today }, balances: { total_outstanding_minor: 0 } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(items: LoanListItem[], owed: MemberLoanPosition[], permissions = CASHIER, more: { member?: Partial<MemberRecord>; scopes?: Me['permission_scopes'] } = {}) {
  vi.spyOn(lending, 'listLoans').mockResolvedValue({ items });
  vi.spyOn(lending, 'memberPositions').mockResolvedValue(owed);
  return mount(permissions, more);
}
function mount(permissions: string[], more: { member?: Partial<MemberRecord>; scopes?: Me['permission_scopes'] } = {}) {
  const one = { ...member, ...more.member };
  const me = { user_id: 'u1', full_name: 'Test Cashier 01', kind: 'staff', modules: ['lending'], permissions, permission_scopes: more.scopes, branches: [{ id: B1, code: 'BR1', name: 'Test Branch A' }] } as unknown as Me;
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending/members/m1'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members: createMembersMock([one]).api, collateral: createCollateralMock([]).api } as never}>
          <StaffContext.Provider value={{ me, branch: B1 }}><MemberView member={one} /></StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}
const owes = async () => (await screen.findByTestId('member-owes')).textContent;
const primary = () => [...document.querySelectorAll('.action-bar .rt-primary')].map((b) => b.textContent);

describe('what the member owes', () => {
  it('is first on the page, the server\'s own sum, with what is late and the next payment', async () => {
    show([running('late', 'LN000207', { days_late_now: 12 })], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    await waitFor(async () => expect(await owes()).toContain(`Next paymentUGX 90,000 on ${showDate(soon)}`));
    await waitFor(async () => expect(await owes()).toContain('LateUGX 120,000, 12 days late'));
    expect(await owes()).toContain('Still to payUGX 450,000On 1 loan');
    const kin = screen.getByRole('heading', { name: 'Next of kin' });
    expect(screen.getByTestId('member-owes').compareDocumentPosition(kin) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names the loan of each line when several are running, and never adds them up itself', async () => {
    show([running('late', 'LN000207', { days_late_now: 1 }), running('l2', 'LN000209')], [{ member_id: 'm1', currency: 'UGX', loans: 2, owed_minor: 777_000 }]);
    await waitFor(async () => expect(await owes()).toContain('Late, LN000207UGX 120,000, 1 day late'));
    expect(await owes()).toContain('UGX 777,000On 2 loans');
    expect(await owes()).toContain('Next payment, LN000209');
  });

  it('says so when the answer covers only some branches', async () => {
    show([], [], CASHIER, { scopes: Object.fromEntries(CASHIER.map((p) => [p, { all_branches: false, branch_ids: [B1] }])) as Me['permission_scopes'] });
    expect(await owes()).toBe('Still to payUGX 0No loan is running, in the branches you may read');
  });

  it('never says nothing is owed when it could not be read, and offers no loan', async () => {
    vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [] });
    const read = vi.spyOn(lending, 'memberPositions').mockRejectedValueOnce(new Error('no')).mockResolvedValue([]);
    mount([...CASHIER, 'lending.loans.create']);
    expect(await screen.findByText('What this member owes could not be read.')).toBeTruthy();
    expect(screen.queryByTestId('member-owes')).toBeNull();
    expect(primary()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await owes()).toContain('UGX 0');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks nothing about loans for a person who may not read them', async () => {
    show([], [], ['lending.members.read']);
    await screen.findByRole('heading', { name: 'Next of kin' });
    expect(lending.listLoans).not.toHaveBeenCalled();
    expect(lending.memberPositions).not.toHaveBeenCalled();
    expect(screen.queryByText('Still to pay')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Savings' })).toBeNull();
  });
});

describe('the payment', () => {
  it('is one tap from the page, sent once for that loan, and ends on the receipt', async () => {
    show([running('l2', 'LN000209')], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Take a payment' }));
    const box = screen.getByTestId('take-payment');
    expect(document.activeElement?.textContent).toBe('Payment on loan LN000209');
    expect(primary()).toHaveLength(1);
    fireEvent.change(within(box).getByLabelText('Amount (UGX)'), { target: { value: '450,000' } });
    const form = within(box).getByRole('form', { name: 'Record a repayment' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(await within(box).findByText('RC-000001')).toBeTruthy();
    expect(repay).toHaveBeenCalledTimes(1);
    expect(repay.mock.calls[0]?.[0]).toBe('l2');
    expect(box.textContent).toContain(showDate(today));
    // The loan is paid off: no other payment is offered on it.
    expect(within(box).queryByRole('button', { name: 'Record another payment' })).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('take-payment')).toBeNull();
  });

  it('asks which loan when several are running, and keeps what was typed when it is closed', async () => {
    show([running('l1', 'LN000207'), running('l2', 'LN000209'), running('l9', 'LN000300', { branch_id: B2 })], [{ member_id: 'm1', currency: 'UGX', loans: 3, owed_minor: 900_000 }],
      CASHIER, { scopes: { ...Object.fromEntries(CASHIER.map((p) => [p, { all_branches: true, branch_ids: [] }])), 'lending.repayments.create': { all_branches: false, branch_ids: [B1] } } as Me['permission_scopes'] });
    const pay = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Take a payment' }));
      const sheet = await screen.findByRole('dialog', { name: 'Which loan is being paid?' });
      // Only the loans of a branch where this person may take a payment.
      expect(within(sheet).getAllByRole('button', { name: /^Loan / })).toHaveLength(2);
      fireEvent.click(within(sheet).getByRole('button', { name: /LN000209/ }));
      return screen.findByLabelText('Amount (UGX)') as Promise<HTMLInputElement>;
    };
    fireEvent.change(await pay(), { target: { value: '30000' } });
    fireEvent.click(within(screen.getByTestId('take-payment')).getByRole('button', { name: 'Close' }));
    expect((await pay()).value).toBe('30000');
  });

  it('is not offered to a person who may not take one', async () => {
    show([running('l2', 'LN000209')], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }], ['lending.members.read', 'lending.loans.read']);
    await owes();
    expect(primary()).toEqual([]);
  });
});

describe('the lists of the member', () => {
  it('keeps ended loans one tap away, and drafts on top', async () => {
    show([running('l2', 'LN000209'), { id: 'd', loan_no: 'LN000300', status: 'draft', currency: 'UGX', requested_principal_minor: 1 }, { id: 'c', loan_no: 'LN000100', status: 'closed', currency: 'UGX', approved_principal_minor: 5 }], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    const list = await screen.findByRole('list', { name: 'Loans' });
    expect(within(list).getAllByRole('link').map((a) => a.querySelector('.list-row-title')?.textContent)).toEqual(['Loan LN000300', 'Loan LN000209']);
    fireEvent.click(within(list).getByRole('button', { name: 'Show ended loans' }));
    expect(within(list).getByRole('link', { name: /LN000100/ }).textContent).toContain('Closed');
  });

  it('shows savings and investments with their amounts, to whoever may read them', async () => {
    show([], [], [...CASHIER, 'lending.savings.read', 'lending.investments.read']);
    const account = await screen.findByRole('link', { name: /SV000101/ });
    expect(account.textContent).toContain('UGX 70,000');
    expect(account.textContent).toContain('dormant');
    const investment = await screen.findByRole('link', { name: /IV000101/ });
    expect(investment.textContent).toContain(`ends ${showDate(soon)}`);
    expect(investment.textContent).toContain('Return due');
    expect(screen.getByRole('link', { name: 'All savings' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All investments' })).toBeTruthy();
  });
});

describe('the one main button', () => {
  it('starts an application where no loan is running, and says it once', async () => {
    show([], [], [...CASHIER, 'lending.loans.create']);
    await waitFor(() => expect(primary()).toEqual(['Start a loan application']));
    expect(screen.getAllByRole('link', { name: 'Start a loan application' })).toHaveLength(1);
  });

  it('adds the next of kin that is missing, whose form then has the bar', async () => {
    show([], [], [...CASHIER, 'lending.members.update'], { member: { kyc_status: 'incomplete' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Add the next of kin' }));
    expect(screen.getByRole('form', { name: 'Add a next of kin' })).toBeTruthy();
    expect(primary()).toEqual(['Save']);
  });

  const state = { loans: 'known', couldPay: true, mayPay: false, mayCheck: false, toComplete: false, begun: false, mayApply: false } as const;
  it.each([
    [{ ...state, loans: 'reading', mayCheck: true, mayApply: true } as const, 'wait'],
    // Someone who may not record a payment does not wait for the loans.
    [{ ...state, loans: 'reading', couldPay: false, mayCheck: true, mayApply: true } as const, 'check'],
    [{ ...state, loans: 'reading', couldPay: false, mayApply: true } as const, 'none'],
    [{ ...state, mayPay: true, mayCheck: true, toComplete: true, begun: true, mayApply: true }, 'pay'],
    [{ ...state, mayCheck: true, begun: true, mayApply: true }, 'check'],
    [{ ...state, toComplete: true, begun: true, mayApply: true }, 'complete'],
    [{ ...state, begun: true, mayApply: true }, 'application'],
    [{ ...state, mayApply: true }, 'apply'],
    [{ ...state, loans: 'unread', mayApply: true } as const, 'none'],
    [{ ...state, loans: 'none', mayCheck: true } as const, 'check'],
    [state, 'none'],
  ] as const)('%o is %s', (s, step) => expect(memberStep(s)).toBe(step));
});
