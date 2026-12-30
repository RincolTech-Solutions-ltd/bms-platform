// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markRepeatable, type Me } from '../../../api/client';
import { onAPhone, pressSave } from '../../../test-utils/press-save';
import { ExistingLoanError, type ExistingLoan, type ExistingLoanImportResult, type ExistingLoansApi } from '../../../api/existing-loans';
import { LendingApiContext } from '../../../api/lending-context';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import type { MemberRecord } from '../../../api/members';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { ExistingLoansImport } from './existing-loans-import';
import { ExistingLoanForm, ExistingLoansPage } from './existing-loans';

// The existing-loans screens as a person uses them (issue #466, FR-EXL-01, FR-EXL-02, FR-EXL-06): the form checks the loan
// first, shows the schedule from the real date and the true position, then records it once with an Idempotency-Key; a refusal
// lands on the field it is about; the import checks the file, shows the rows with a problem, records nothing while one has a
// problem, and records the loans of a clean file. The API is replaced. Fabricated names, numbers and amounts.

afterEach(cleanup);

const BRANCH = '00000000-0000-4000-8000-0000000000b1';
const manager: Me = {
  user_id: 'u1', full_name: 'Test Manager 01', kind: 'staff', all_branches: false,
  permissions: ['lending.loans.read', 'lending.members.read', 'lending.loans.bring_in'],
  branches: [{ id: BRANCH, code: 'BR1', name: 'Test Branch A' }],
};
const officer: Me = { ...manager, permissions: ['lending.loans.read', 'lending.members.read'] };
const borrower: MemberRecord = { id: '00000000-0000-4000-8000-000000000201', branch_id: BRANCH, member_no: 'M000201', full_name: 'Test Borrower 21', phone_e164: '+256700000021', kyc_status: 'verified', status: 'active', id_type: 'nin', national_id: 'CMTEST0000021A', version: 1 };
const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending/existing-loans'] }) });

const preview: ExistingLoan = {
  status: undefined,
  currency: 'UGX',
  member_id: borrower.id,
  principal_minor: 1_200_000,
  disbursement_date: '2026-01-15',
  schedule: [
    { no: 1, due_date: '2026-02-15', principal_due_minor: 400_000, interest_due_minor: 120_000, paid_minor: 520_000, unpaid_minor: 0, status: 'paid' },
    { no: 2, due_date: '2026-03-15', principal_due_minor: 400_000, interest_due_minor: 120_000, paid_minor: 0, unpaid_minor: 520_000, status: 'overdue' },
  ],
  position: { total_outstanding_minor: 1_040_000, principal_outstanding_minor: 800_000, arrears_minor: 520_000, days_past_due: 47, next_due_date: '2026-03-15', total_paid_minor: 520_000, settled: false },
};

function fakeApi(over: Partial<Record<keyof ExistingLoansApi, unknown>> = {}) {
  const api = {
    goLive: vi.fn(async () => ({ go_live_date: '2026-04-01', source: 'set' })),
    products: vi.fn(async () => [{ id: 'p1', code: 'LOAN1', name: 'Test monthly loan', status: 'active', current_version: { currency: 'UGX', term_unit: 'month', default_term_count: 3 } }]),
    check: vi.fn(async () => preview),
    record: vi.fn(async () => ({ ...preview, loan_id: 'l1', loan_no: 'LN000101', status: 'brought_in', approval_request_id: 'a1' })),
    list: vi.fn(async () => []),
    get: vi.fn(),
    cancel: vi.fn(),
    askAgain: vi.fn(),
    importCsv: vi.fn(),
    ...over,
  };
  return api as unknown as ExistingLoansApi & Record<string, ReturnType<typeof vi.fn>>;
}

function mount(node: ReactElement, me: Me = manager) {
  const members = createMembersMock([borrower]);
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members: members.api, collateral: createCollateralMock([]).api }}>
          <StaffContext.Provider value={{ me, branch: BRANCH }}>{node}</StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Record, once the answer has stood long enough to be read. */
async function recordReady() {
  const button = await screen.findByRole('button', { name: 'Record and send for approval' });
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBeNull(), { timeout: 3000 });
  return button;
}

async function fillTheLoan() {
  type(/^Find the member/, 'Borrower 21');
  fireEvent.click(await screen.findByRole('button', { name: /Test Borrower 21/ }, { timeout: 3000 }));
  await screen.findByRole('option', { name: /LOAN1/ });
  type(/^Loan product/, 'p1');
  type(/^Amount lent/, '1,200,000');
  type(/^Date the money was given out/, '2026-01-15');
  fireEvent.click(screen.getByRole('button', { name: 'Add a repayment' }));
  type(/^Date paid/, '2026-02-15');
  type(/^Amount paid/, '520,000');
  type('Receipt number or note', 'Receipt 101');
}

describe('recording an existing loan', () => {
  it('shows a warning from the check without stopping the record', async () => {
    const warning = 'Loan LN000099 of this member for the same amount and date is already in the app. Check it is not the same loan entered twice.';
    const api = fakeApi({ check: vi.fn(async () => ({ ...preview, warnings: [warning] })) });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText(warning);
    expect(screen.getByRole('button', { name: 'Record and send for approval' })).toBeTruthy();
    // One brand button once checked (issue #798): Record is the primary, Check a plain button.
    expect(screen.getByRole('button', { name: 'Record and send for approval' }).className).toContain('rt-primary');
    expect(screen.getByRole('button', { name: 'Check' }).className).not.toContain('rt-primary');
  });

  it('checks first, shows the true position from the real date, then records it once with an Idempotency-Key', async () => {
    const api = fakeApi();
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    expect(screen.queryByRole('button', { name: /Record and send/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('What it would be');
    expect(api.check).toHaveBeenCalledWith({
      member_id: borrower.id,
      product_id: 'p1',
      principal_minor: 1_200_000,
      disbursement_date: '2026-01-15',
      term_count: undefined,
      agreed_total_minor: undefined,
      register_ref: undefined,
      repayments: [{ value_date: '2026-02-15', amount_minor: 520_000, payment_method_key: 'cash', note: 'Receipt 101' }],
    });
    expect(screen.getByText('47')).toBeTruthy();
    expect(screen.getAllByText('15 Mar 2026').length).toBeGreaterThan(0);
    // A change after the check hides the record button until the loan is checked again.
    type(/^Amount paid/, '500,000');
    expect(screen.queryByRole('button', { name: /Record and send/ })).toBeNull();
    type(/^Amount paid/, '520,000');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(await recordReady());
    await screen.findByText(/Recorded LN000101/);
    expect(api.record).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.record).mock.calls[0]?.[1]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('puts the server\'s refusal on the field it is about, in its words', async () => {
    const api = fakeApi({
      check: vi.fn(async () => {
        throw new ExistingLoanError('Only a loan given out before the go-live date can be brought in.', 422, 'disbursement_not_before_go_live', {
          disbursement_date: 'Only a loan given out before the go-live date can be brought in. Record a new loan the usual way.',
        });
      }),
    });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText(/Record a new loan the usual way/);
    expect(screen.getByLabelText(/^Date the money was given out/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('button', { name: /Record and send/ })).toBeNull();
  });

  it('clears what the server said when a check passes, also when another box was the one to correct', async () => {
    const check = vi.fn(async () => preview).mockRejectedValueOnce(new ExistingLoanError('Refused.', 422, 'validation', { agreed_total_minor: 'Less than was repaid.' }));
    mount(<ExistingLoanForm api={fakeApi({ check })} />);
    await fillTheLoan();
    type(/^Amount the borrower agreed/, '1,300,000');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('Less than was repaid.');
    expect(screen.getByText(/^Some entries need a look/)).toBeTruthy();
    type(/^Amount paid/, '500,000');
    await new Promise((r) => setTimeout(r, 20));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('What it would be');
    expect(screen.queryByText('Less than was repaid.')).toBeNull();
    expect(screen.queryByText(/^Some entries need a look/)).toBeNull();
    expect(screen.getByLabelText(/^Amount the borrower agreed/).getAttribute('aria-invalid')).toBeNull();
  });

  it('offers Record only for the figures the answer was given for, and records those', async () => {
    let answer: (loan: ExistingLoan) => void = () => undefined;
    const api = fakeApi({ check: vi.fn(() => new Promise<ExistingLoan>((done) => { answer = done; })) });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(api.check).toHaveBeenCalledTimes(1));
    // The amount is changed while the check is still out.
    type(/^Amount lent/, '9,000,000');
    answer(preview);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check' }).getAttribute('aria-busy')).toBeNull());
    expect(screen.queryByText('What it would be')).toBeNull();
    expect(screen.queryByRole('button', { name: /Record and send/ })).toBeNull();
    // Issue #1412: and the form says why there is no answer.
    const why = screen.getByText('The figures changed. Check again.');
    expect(why.getAttribute('role')).toBe('status');
    // Put back, they are the figures that were checked.
    type(/^Amount lent/, '1,200,000');
    expect(screen.queryByText('The figures changed. Check again.')).toBeNull();
    fireEvent.click(await recordReady());
    await screen.findByText(/Recorded LN000101/);
    expect(vi.mocked(api.record).mock.calls[0]?.[0]).toEqual(vi.mocked(api.check).mock.calls[0]?.[0]);
  });

  it('says the figures changed until they are checked again, never over a check that failed (issue #1412)', async () => {
    const check = vi.fn(async () => preview);
    mount(<ExistingLoanForm api={fakeApi({ check })} />);
    await fillTheLoan();
    const said = () => screen.queryByText('The figures changed. Check again.');
    expect(said()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('What it would be');
    expect(said()).toBeNull();
    type(/^Amount lent/, '9,000,000');
    expect(said()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('What it would be');
    expect(said()).toBeNull();
    check.mockRejectedValueOnce(new ExistingLoanError('Refused.', 422, 'validation', { principal_minor: 'Too much.' }));
    type(/^Amount lent/, '8,000,000');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('Too much.');
    expect(said()).toBeNull();
  });

  it('asks for no new check while the loan is being recorded (issue #1412)', async () => {
    let done: (loan: ExistingLoan) => void = () => undefined;
    const api = fakeApi({ record: vi.fn(() => new Promise<ExistingLoan>((r) => { done = r; })) });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(await recordReady());
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(1));
    type(/^Amount lent/, '9,000,000');
    expect(screen.queryByText('The figures changed. Check again.')).toBeNull();
    done({ ...preview, loan_id: 'l1', loan_no: 'LN000101' });
    await screen.findByText(/Recorded LN000101/);
    expect(screen.queryByText('The figures changed. Check again.')).toBeNull();
  });

  it.each(['an answer', 'a refusal'])('says nothing over the empty form when %s to a check comes after the loan was recorded (issue #1412)', async (late) => {
    let recorded: (loan: ExistingLoan) => void = () => undefined;
    let answer: (loan: ExistingLoan) => void = () => undefined;
    let refuse: (e: Error) => void = () => undefined;
    const check = vi.fn(async () => preview);
    const api = fakeApi({ check, record: vi.fn(() => new Promise<ExistingLoan>((r) => { recorded = r; })) });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(await recordReady());
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(1));
    check.mockImplementationOnce(() => new Promise<ExistingLoan>((r, e) => { answer = r; refuse = e; }));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    recorded({ ...preview, loan_id: 'l1', loan_no: 'LN000101' });
    await screen.findByText(/Recorded LN000101/);
    if (late === 'an answer') answer(preview);
    else refuse(new ExistingLoanError('Refused.', 422, 'validation', { principal_minor: 'Too much.' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check' }).getAttribute('aria-busy')).toBeNull());
    expect(screen.getByText(/Recorded LN000101/)).toBeTruthy();
    expect(screen.queryByText('The figures changed. Check again.')).toBeNull();
    expect(screen.queryByText('What it would be')).toBeNull();
    expect(screen.queryByText('Too much.')).toBeNull();
  });

  it('takes what the server said of a repayment away with it, and leaves the words of the others where they were', async () => {
    const check = vi.fn(async () => { throw new ExistingLoanError('Refused.', 422, 'validation', { 'repayments[0].value_date': 'After go-live.', 'repayments[1].amount_minor': 'More than was owed.' }); });
    mount(<ExistingLoanForm api={fakeApi({ check })} />);
    await fillTheLoan();
    fireEvent.click(screen.getByRole('button', { name: 'Add a repayment' }));
    fireEvent.change(screen.getAllByLabelText(/^Date paid/)[1] as HTMLElement, { target: { value: '2026-03-15' } });
    fireEvent.change(screen.getAllByLabelText(/^Amount paid/)[1] as HTMLElement, { target: { value: '9,000,000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('After go-live.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove this repayment' })[0] as HTMLElement);
    expect(screen.queryByText('After go-live.')).toBeNull();
    expect(screen.getByLabelText(/^Date paid/).getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByLabelText(/^Amount paid/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('More than was owed.')).toBeTruthy();
    // A new row starts clean.
    fireEvent.click(screen.getByRole('button', { name: 'Remove this repayment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a repayment' }));
    expect(screen.getByLabelText(/^Amount paid/).getAttribute('aria-invalid')).toBeNull();
  });

  it('sends nothing while an entry cannot be right', async () => {
    const api = fakeApi();
    mount(<ExistingLoanForm api={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('Choose the member.');
    expect(screen.getByText('Enter the amount lent.')).toBeTruthy();
    expect(api.check).not.toHaveBeenCalled();
  });

  it('is only for those who may bring loans in, and says the go-live date', async () => {
    mount(<ExistingLoansPage api={fakeApi()} />, officer);
    expect(screen.getByText(/^You do not have access to this page\. The owner or an administrator/)).toBeTruthy();
    cleanup();
    mount(<ExistingLoansPage api={fakeApi()} />);
    await screen.findByText(/The go-live date is 1 Apr 2026/);
    expect(screen.getByRole('link', { name: /Import many loans/ }).getAttribute('href')).toBe('/staff/lending/existing-loans/import');
  });
});

const header = 'kind,ref,member_no,product_code,principal,disbursement_date,term,agreed_total,purpose,repayment_date,amount,method,note';

describe('importing existing loans from a file', () => {
  it('shows the rows with a problem and records nothing while one has a problem', async () => {
    const withErrors: ExistingLoanImportResult = {
      dry_run: true, rows_read: 2, loans: 1, repayments: 1, added: 0, skipped: 0, errors: 2,
      rows: [
        { line: 2, ref: 'REG-001', outcome: 'error', message: 'A repayment row of this loan has an error.' },
        { line: 3, ref: 'REG-001', outcome: 'error', message: 'The repayment date must be year-month-day, for example 2026-04-30.' },
      ],
    };
    const api = fakeApi({ importCsv: vi.fn(async () => withErrors) });
    mount(<ExistingLoansImport api={api} />);
    type('Or paste the rows here', `${header}\nloan,REG-001,M000201,LOAN1,1000000,2026-01-15,3,,,,,,\nrepayment,REG-001,,,,,,,,15/02/2026,400000,cash,\n`);
    fireEvent.click(screen.getByRole('button', { name: 'Check the file' }));
    await screen.findByText(/must be year-month-day/);
    expect(api.importCsv).toHaveBeenCalledWith(expect.stringContaining('REG-001'), true, expect.any(String));
    expect(screen.getByText(/Nothing is recorded while a row has a problem/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Record .* loans/ })).toBeNull();
  });

  it('records the loans of a clean file after the check, each waiting for approval', async () => {
    const clean: ExistingLoanImportResult = {
      dry_run: true, rows_read: 2, loans: 1, repayments: 1, added: 1, skipped: 0, errors: 0,
      rows: [{ line: 2, ref: 'REG-001', outcome: 'ready', message: '1 repayment(s); 12 day(s) past due' }, { line: 3, ref: 'REG-001', outcome: 'ready' }],
    };
    const recorded: ExistingLoanImportResult = { ...clean, dry_run: false, rows: [{ line: 2, ref: 'REG-001', outcome: 'added', message: '1 repayment(s); 12 day(s) past due', loan_id: 'l1' }] };
    const importCsv = vi.fn(async (_csv: string, dryRun: boolean) => (dryRun ? clean : recorded));
    mount(<ExistingLoansImport api={fakeApi({ importCsv })} />);
    expect(screen.getByRole('link', { name: 'Download the template' }).getAttribute('href')).toMatch(/^data:text\/csv/);
    type('Or paste the rows here', `${header}\nloan,REG-001,M000201,LOAN1,1000000,2026-01-15,3,,,,,,\nrepayment,REG-001,,,,,,,,2026-02-15,400000,cash,\n`);
    fireEvent.click(screen.getByRole('button', { name: 'Check the file' }));
    const record = await screen.findByRole('button', { name: 'Record 1 loans and send them for approval' });
    // One brand button once there is something to record (issue #798).
    expect(document.querySelectorAll('.rt-primary')).toHaveLength(1);
    expect(record.className).toContain('rt-primary');
    fireEvent.click(record);
    await screen.findByText(/Recorded 1 loans and skipped 0 already in/);
    await waitFor(() => expect(importCsv).toHaveBeenLastCalledWith(expect.any(String), false, expect.any(String)));
    expect(importCsv).toHaveBeenCalledTimes(2);
  });
});

// Issue #1407: the form on a phone sends what a laptop sends, no step is skipped, and one press of Check goes to the first wrong box.
describe('recording an existing loan on a phone (issue #1407)', () => {
  beforeEach(onAPhone);
  afterEach(() => vi.unstubAllGlobals());
  const el = (id: string) => document.getElementById(id) as HTMLElement;
  const check = () => screen.getByRole('button', { name: 'Check' });

  it.each([
    ['member', 'el-member-id', 'Choose the member.', async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose another member' })); }],
    ['product', 'el-product-id', 'Choose the loan product.', async () => type(/^Loan product/, '')],
    ['amount', 'el-principal-minor', 'Enter the amount lent.', async () => type(/^Amount lent/, 'much')],
    ['date', 'el-disbursement-date', 'Enter the date the money was given out.', async () => type(/^Date the money was given out/, '')],
    ['term', 'el-term-count', /^The term is a whole number/, async () => type(/^Term/, '1.5')],
    ['agreed amount', 'el-agreed-total-minor', /^Enter the amount to repay/, async () => type(/^Amount the borrower agreed/, 'x')],
    ['day of a repayment', 'el-repayments[0].value-date', 'Enter the date it was paid.', async () => type(/^Date paid/, '')],
    ['amount of a repayment', 'el-repayments[0].amount-minor', 'Enter the amount paid.', async () => type(/^Amount paid/, '')],
  ] as [string, string, string | RegExp, () => Promise<void>][])('one press of Check goes to the wrong %s and says it, sending nothing', async (_what, id, words, spoil) => {
    const api = fakeApi();
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    await spoil();
    pressSave(check(), el('el-register-ref'));
    expect(document.activeElement).toBe(el(id));
    expect(el(`${id}-error`).textContent).toMatch(words);
    expect(api.check).not.toHaveBeenCalled();
  });

  it('marks the repayment that is wrong when a blank one stands above it, for the form and for the server', async () => {
    const api = fakeApi({ check: vi.fn(async () => { throw new ExistingLoanError('Refused.', 422, 'validation', { 'repayments[0].value_date': 'After go-live.' }); }) });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    // The first row emptied, a second one filled but for its amount: the request has one row, the screen two.
    for (const label of [/^Date paid/, /^Amount paid/, /^Receipt number/]) type(label, '');
    fireEvent.click(screen.getByRole('button', { name: 'Add a repayment' }));
    fireEvent.change(el('el-repayments[1].value-date'), { target: { value: '2026-02-15' } });
    pressSave(check());
    expect(document.activeElement).toBe(el('el-repayments[1].amount-minor'));
    fireEvent.change(el('el-repayments[1].amount-minor'), { target: { value: '520,000' } });
    await new Promise((r) => setTimeout(r, 20));
    pressSave(check());
    await waitFor(() => expect(el('el-repayments[1].value-date-error')?.textContent).toContain('After go-live.'));
    expect(document.activeElement).toBe(el('el-repayments[1].value-date'));
    expect(el('el-repayments[0].value-date-error')).toBeNull();
  });

  it('opens with nothing wrong, checks first, takes the person to the answer, then records what a laptop records', async () => {
    const run = async () => {
      const api = fakeApi();
      mount(<ExistingLoanForm api={api} />);
      expect(screen.queryByRole('alert')).toBeNull();
      await fillTheLoan();
      expect(screen.queryByRole('button', { name: /Record and send/ })).toBeNull();
      pressSave(check());
      const answer = await screen.findByText('What it would be');
      expect(document.activeElement?.contains(answer)).toBe(true);
      fireEvent.click(await recordReady());
      await screen.findByText(/Recorded LN000101/);
      // The next loan starts on a clean form, with nothing said to be wrong.
      expect(screen.queryByRole('alert')).toBeNull();
      expect((screen.getByLabelText(/^Amount lent/) as HTMLInputElement).value).toBe('');
      const sent = { check: vi.mocked(api.check).mock.calls[0]?.[0], record: vi.mocked(api.record).mock.calls[0]?.[0] };
      cleanup();
      return sent;
    };
    const phone = await run();
    expect(phone.record).toEqual(phone.check);
    vi.unstubAllGlobals();
    expect(phone).toEqual(await run());
  });

  it('records nothing by a tap right after the answer, and keeps Check where it was pressed', async () => {
    const api = fakeApi();
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    const pressed = check();
    pressSave(pressed);
    const answer = await screen.findByText('What it would be');
    // What stands under the finger is still Check, in the bar; Record comes after the answer, outside the bar.
    expect(check()).toBe(pressed);
    expect(pressed.closest('.action-bar')).toBeTruthy();
    const record = screen.getByRole('button', { name: 'Record and send for approval' });
    expect(record.closest('.action-bar')).toBeNull();
    expect(answer.compareDocumentPosition(record) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // An ordinary single tap, as a phone may report the second one, and a press from the keyboard.
    fireEvent.click(record, { detail: 1 });
    await new Promise((r) => setTimeout(r, 300));
    fireEvent.click(record, { detail: 1 });
    fireEvent.click(record, { detail: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(api.record).not.toHaveBeenCalled();
    // It can be reached all the while, and a moment later a keyboard or a screen reader (a click with no pointer) records.
    expect((record as HTMLButtonElement).disabled).toBe(false);
    record.focus();
    await recordReady();
    expect(document.activeElement).toBe(record);
    fireEvent.click(record, { detail: 0 });
    await screen.findByText(/Recorded LN000101/);
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it('says a dropped check may be tried again, since it saves nothing', async () => {
    const api = fakeApi({ check: vi.fn(async () => { throw markRepeatable(new TypeError('Failed to fetch')); }) });
    mount(<ExistingLoanForm api={api} />);
    await fillTheLoan();
    pressSave(check());
    expect((await screen.findByRole('alert')).textContent).toMatch(/then try again\.$/);
  });

  it('starts with the member, and keeps the go-live date, the import and the loans waiting on the page', async () => {
    mount(<ExistingLoansPage api={fakeApi()} />);
    const goLive = await screen.findByText(/The go-live date is 1 Apr 2026/);
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByLabelText(/^Find the member/), goLive)).toBe(true);
    expect(after(el('el-disbursement-date'), goLive)).toBe(true);
    expect(after(check(), screen.getByRole('link', { name: /Import many loans/ }))).toBe(true);
    expect(screen.getByRole('heading', { name: 'Waiting for approval' })).toBeTruthy();
  });
});
