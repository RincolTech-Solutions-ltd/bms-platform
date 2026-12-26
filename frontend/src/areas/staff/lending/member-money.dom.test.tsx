// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { MemberView, Route } from './member-page';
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
  vi.spyOn(lending, 'getLoan').mockImplementation(async (id) => ({ id, balances: { arrears_minor: id === 'late' ? 120_000 : 0, days_past_due: id === 'late' ? 12 : 0 } }));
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

  it('says the day a late amount was worked out when that is not today, and that it is not known when it is not', async () => {
    const one: MemberLoanPosition[] = [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }];
    // Stored at 12 days late, now 14: the nightly run was two days ago.
    show([running('late', 'LN000207', { days_late_now: 14 })], one);
    await waitFor(async () => expect(await owes()).toContain(`LateUGX 120,000 as of ${showDate(daysBefore(today, 2))}, 14 days late`));
    cleanup();
    // The first day late, before the run that works the amount out.
    show([running('l2', 'LN000209', { days_late_now: 1 })], one);
    await waitFor(async () => expect(await owes()).toContain('LateAmount not worked out yet, 1 day late'));
    cleanup();
    vi.spyOn(lending, 'getLoan').mockRejectedValue(new Error('no'));
    show([running('late', 'LN000207', { days_late_now: 14 })], one);
    await waitFor(async () => expect(await owes()).toContain('LateAmount not known now, 14 days late'));
  });

  it('says the next payment is not known when the payments could not be read', async () => {
    vi.spyOn(lending, 'getSchedule').mockRejectedValue(new Error('no'));
    show([running('l2', 'LN000209', { next_due_date: undefined })], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    await waitFor(async () => expect(await owes()).toContain('Next paymentNot known now'));
  });

  it('reads a loan itself only when it is late', async () => {
    show([running('l2', 'LN000209')], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    await waitFor(async () => expect(await owes()).toContain('LateNothing is late'));
    expect(lending.getLoan).not.toHaveBeenCalled();
  });

  it('names a penalty that is all that is left, and never says nothing is late', async () => {
    vi.spyOn(lending, 'getSchedule').mockResolvedValue({ currency: 'UGX', items: [{ no: 1, due_date: daysBefore(today, 30), outstanding_minor: 0 }] });
    vi.spyOn(lending, 'getLoan').mockResolvedValue({ id: 'l2', balances: { arrears_minor: 0, penalties_outstanding_minor: 15_000 } });
    show([running('l2', 'LN000209', { total_outstanding_minor: 15_000, next_due_date: undefined })], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 15_000 }]);
    await waitFor(async () => expect(await owes()).toContain('PenaltyUGX 15,000 not paid'));
    expect(await owes()).not.toContain('Nothing is late');
  });

  it('gives each currency its own figure with its own loans', async () => {
    show([running('l1', 'LN000207'), running('l2', 'LN000209', { currency: 'USD' })], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }, { member_id: 'm1', currency: 'USD', loans: 1, owed_minor: 70_000 }]);
    await waitFor(async () => expect(await owes()).toContain('Next payment, LN000209'));
    const [ugx, usd] = [...screen.getByTestId('member-owes').querySelectorAll('.key-figure')].map((f) => f.textContent);
    expect(ugx).toContain('UGX 450,000');
    expect(ugx).toContain('Next payment, LN000207');
    expect(ugx).not.toContain('LN000209');
    expect(usd).toContain('USD 700');
    expect(usd).not.toContain('LN000207');
  });

  it('never reads a written off loan as nothing owed, keeps its row in sight and takes a recovery on it', async () => {
    const off: LoanListItem = { id: 'w', loan_no: 'LN000100', branch_id: B1, status: 'written_off', currency: 'UGX', approved_principal_minor: 5 };
    show([off], [], [...CASHIER, 'lending.loans.create']);
    expect(await owes()).toBe('Loan LN000100Written offNo loan is running');
    expect(primary()).toEqual(['Take a payment']);
    fireEvent.click(screen.getByRole('button', { name: 'Take a payment' }));
    expect(screen.getByText(/recorded as a recovery/)).toBeTruthy();
    cleanup();
    show([running('l2', 'LN000209'), off, { id: 'c', loan_no: 'LN000090', status: 'closed', currency: 'UGX', approved_principal_minor: 5 }], [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    expect(await owes()).toContain('An earlier loan was written off.');
    expect(screen.getByRole('link', { name: /LN000100/ }).textContent).toContain('Written off');
    expect(screen.queryByRole('link', { name: /LN000090/ })).toBeNull();
  });

  it('keeps the loans and the payment when only the sum could not be read', async () => {
    vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [running('l2', 'LN000209')] });
    vi.spyOn(lending, 'memberPositions').mockRejectedValue(new Error('no'));
    mount(CASHIER);
    expect(await screen.findByText('What this member owes could not be read.')).toBeTruthy();
    expect(await screen.findByRole('link', { name: /LN000209/ })).toBeTruthy();
    expect(primary()).toEqual(['Take a payment']);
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

describe('a form open on the page', () => {
  it('does not stay when the page goes to another member', async () => {
    vi.spyOn(lending, 'listLoans').mockImplementation(async ({ memberId }) => ({ items: memberId === 'm1' ? [running('l1', 'LN000201')] : [running('l2', 'LN000202', { member_id: 'm2' })] }));
    vi.spyOn(lending, 'memberPositions').mockImplementation(async ([id]) => [{ member_id: id, currency: 'UGX', loans: 1, owed_minor: 450_000 }]);
    const second = { ...member, id: 'm2', member_no: 'M000202', full_name: 'Test Borrower 02' };
    const me = { user_id: 'u1', full_name: 'Test Cashier 01', kind: 'staff', modules: ['lending'], permissions: CASHIER, branches: [{ id: B1, code: 'BR1', name: 'Test Branch A' }] } as unknown as Me;
    const root = createRootRoute();
    const router = createRouter({
      routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/staff/lending/members/$memberId', component: Route.options.component })]),
      history: createMemoryHistory({ initialEntries: ['/staff/lending/members/m1'] }),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Both were opened before, so no loading stands between them.
    client.setQueryData(['members', 'one', 'm1'], member);
    client.setQueryData(['members', 'one', 'm2'], second);
    render(
      <QueryClientProvider client={client}>
        <LendingApiContext.Provider value={{ members: createMembersMock([member, second]).api, collateral: createCollateralMock([]).api } as never}>
          <StaffContext.Provider value={{ me, branch: B1 }}><RouterProvider router={router as never} /></StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Take a payment' }));
    expect(screen.getByRole('heading', { name: 'Payment on loan LN000201' })).toBeTruthy();
    act(() => router.history.push('/staff/lending/members/m2'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Borrower 02' })).toBeTruthy();
    expect(screen.queryByTestId('take-payment')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Take a payment' }));
    expect(screen.getByRole('heading', { name: 'Payment on loan LN000202' })).toBeTruthy();
  });

  it('keeps the reason being typed for details not accepted when the loans arrive', async () => {
    let arrive: (page: { items: LoanListItem[] }) => void = () => undefined;
    vi.spyOn(lending, 'listLoans').mockReturnValue(new Promise((done) => { arrive = done; }));
    vi.spyOn(lending, 'memberPositions').mockResolvedValue([]);
    mount([...CASHIER, 'lending.members.verify_kyc'], { member: { kyc_status: 'pending_verification' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Do not accept' }));
    const box = screen.getByLabelText('Why are they not accepted');
    fireEvent.change(box, { target: { value: 'The photo is not clear' } });
    await act(async () => arrive({ items: [] }));
    await waitFor(() => expect(primary()).toEqual(['Not accepted']));
    // The same box, so the keyboard stays open too.
    expect(screen.getByLabelText('Why are they not accepted')).toBe(box);
    expect((box as HTMLTextAreaElement).value).toBe('The photo is not clear');
  });
});

describe('the lists of the member', () => {
  it('says when savings and investments stop at the first page', async () => {
    vi.spyOn(savings, 'listAccounts').mockResolvedValue({ items: [{ id: 's1', account_no: 'SV000101', currency: 'UGX' }], next_cursor: 'x' });
    vi.spyOn(investments, 'list').mockResolvedValue({ items: [{ id: 'i1', account_no: 'IV000101', currency: 'UGX' }], next_cursor: 'x' });
    show([], [], [...CASHIER, 'lending.savings.read', 'lending.investments.read']);
    expect(await screen.findByText('Only the first 1 accounts are shown.')).toBeTruthy();
    expect(await screen.findByText('These are the first 1. All investments has the rest.')).toBeTruthy();
  });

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

  it('is not a new loan for a blacklisted member, who still has it in the Loans card', async () => {
    show([], [], [...CASHIER, 'lending.loans.create'], { member: { is_blacklisted: true } });
    expect(await screen.findByRole('link', { name: 'Start a loan application' })).toBeTruthy();
    expect(primary()).toEqual([]);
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
