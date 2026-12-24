// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Loan, LoanRenewalQuote } from '../../../api/lending';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Renew a loan (issue #918) in a browser, with the lending client replaced: the action shows only to someone who may ask for a
// renewal, on an active loan; the form asks for the interest first; the review shows who, the interest collected, the principal
// moved, the new term, the fee and the new due date before anything is sent; sending posts once and says it waits for a branch
// manager. A renewed loan links to its renewal. All names and figures are invented.

const lend = { getSchedule: vi.fn(), listTransactions: vi.fn(), renewalQuote: vi.fn(), renew: vi.fn(), refundRenewalFee: vi.fn() };

vi.mock('../../../api/lending', async (original) => {
  const real = await original<typeof import('../../../api/lending')>();
  return { ...real, lending: new Proxy({}, { get: (_t, name: string) => (name in lend ? lend[name as keyof typeof lend] : (real.lending as never)[name]) }) };
});

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, params }: { children: unknown; params?: { loanId?: string } }) => <a href={`/staff/lending/loans/${params?.loanId ?? ''}`}>{children as never}</a>,
  };
});

const { LoanView } = await import('./loan');

const loan: Loan = {
  id: '22222222-2222-4222-8222-222222222222',
  loan_no: 'LN000031',
  member_no: 'M-0051',
  status: 'active',
  currency: 'UGX',
  approved_term_count: 1,
  term_unit: 'month',
  interest_rate_bp: 1000,
  rate_unit: 'per_month',
  balances: { total_outstanding_minor: 1_100_000 },
};

const base = {
  loan_id: loan.id,
  currency: 'UGX',
  principal_outstanding_minor: 1_000_000,
  interest_due_minor: 100_000,
  fees_due_minor: 0,
  penalties_due_minor: 0,
  interest_first: true,
  minimum_collect_minor: 100_000,
  suggested_collect_minor: 100_000,
  collect_minor: 0,
  principal_moved_minor: 1_100_000,
  carried_minor: 0,
  term_count: 1,
  min_term_count: 1,
  max_term_count: 3,
  term_unit: 'month',
  interest_rate_bp: 1000,
  rate_unit: 'per_month',
  renewal_fee_minor: 0,
  new_due_date: '2026-12-12',
  new_total_due_minor: 1_100_000,
} as LoanRenewalQuote;

const reviewed = { ...base, collect_minor: 100_000, principal_moved_minor: 1_000_000, term_count: 2, new_due_date: '2027-01-12', new_total_due_minor: 1_200_000 } as LoanRenewalQuote;

const CASHIER = ['lending.loans.read', 'lending.loans.renew_request', 'lending.repayments.create'];

function shell(permissions: string[], shown: Loan = loan) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const me = { ...mockMe('admin'), full_name: 'Test Cashier 03', modules: ['lending'], permissions, permission_scopes: undefined };
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: null }}>
        <LoanView loan={shown} memberName="Test Borrower 51" />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  lend.getSchedule.mockResolvedValue({ currency: 'UGX', items: [] });
  lend.listTransactions.mockResolvedValue([]);
  lend.renewalQuote.mockImplementation((_id: string, q: { collect_minor?: number }) => Promise.resolve(q.collect_minor ? reviewed : base));
});

afterEach(() => {
  cleanup();
  Object.values(lend).forEach((m) => m.mockReset());
});

describe('Renew', () => {
  it('shows only to someone who may ask for a renewal', async () => {
    shell(['lending.loans.read']);
    await screen.findByText('Transactions');
    expect(screen.queryByRole('button', { name: 'Renew' })).toBeNull();
  });

  it('asks for the interest first, reviews the renewal, then sends it once', async () => {
    lend.renew.mockResolvedValue({ executed: false, outcome: { executed: false, approval_request_id: 'r1' } });
    shell(CASHIER);
    fireEvent.click(await screen.findByRole('button', { name: 'Renew' }));
    await screen.findByText('Interest due now');
    fireEvent.click(screen.getByRole('button', { name: 'Check the renewal' }));
    expect(await screen.findByText(/Collect at least UGX 100,000/)).toBeTruthy();
    expect(lend.renew).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Collected now/), { target: { value: '100000' } });
    fireEvent.change(screen.getByLabelText(/New term/), { target: { value: '2' } });
    // The busy button holds a press until a task has passed after the last one.
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(screen.getByRole('button', { name: 'Check the renewal' }));

    const review = await screen.findByLabelText('The renewal');
    expect(review.textContent).toContain('Test Borrower 51 (M-0051)');
    expect(review.textContent).toContain('UGX 100,000 by Cash');
    expect(review.textContent).toContain('UGX 1,000,000, no cash paid out');
    expect(review.textContent).toContain('2 months');
    expect(review.textContent).toContain('10% a month');
    expect(review.textContent).toContain('None');
    expect(review.textContent).toContain('Test Cashier 03');
    expect(lend.renew).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Take UGX 100,000 and send the renewal' }));
    await screen.findByText(/Sent for approval/);
    expect(lend.renew).toHaveBeenCalledTimes(1);
    expect(lend.renew.mock.calls[0]?.[1]).toMatchObject({ collect_minor: 100_000, payment_method_key: 'cash', term_count: 2 });
    await waitFor(() => expect(screen.getByText(/once a branch manager approves it/)).toBeTruthy());
  });

  it('is under More on a phone, beside the one main action, and opens in place from there (issue #1432)', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      shell(CASHIER);
      const actions = await screen.findByRole('group', { name: 'Actions' });
      const names = () => within(actions).getAllByRole('button').map((b) => b.textContent);
      // The main one is in the bar at the bottom until a form is open (issue #1506).
      expect(names()).toEqual(['More', 'Record repayment']);
      expect(screen.getByRole('button', { name: 'Record repayment' }).closest('.action-bar')).not.toBeNull();
      fireEvent.click(within(actions).getByRole('button', { name: 'More' }));
      const sheet = await screen.findByRole('dialog', { name: 'More for this loan' });
      expect(within(sheet).getAllByRole('button').map((b) => b.textContent).filter((t) => t !== '')).toEqual(expect.arrayContaining(['Payoff quote', 'Renew']));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Renew' }));
      await screen.findByText('Interest due now');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More for this loan' })).toBeNull());
      // The focus goes on to the form that opened, so a screen reader says it.
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Renew' })));
      // The form's own button is the main one while it is open, and Close puts the form away.
      expect(within(actions).getByRole('button', { name: 'Record repayment' }).className).toBe('');
      fireEvent.click(within(screen.getByRole('region', { name: 'Renew' })).getByRole('button', { name: 'Close' }));
      expect(screen.queryByText('Interest due now')).toBeNull();
      cleanup();
      // Someone who may only look has the one thing they can do, and no menu of one.
      shell(['lending.loans.read']);
      expect((await screen.findByRole('button', { name: 'Payoff quote' })).closest('.action-bar')).not.toBeNull();
      expect(within(await screen.findByRole('group', { name: 'Actions' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Payoff quote']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('links a renewed loan to its renewal and back', async () => {
    shell(['lending.loans.read'], {
      ...loan,
      status: 'restructured',
      renewal: { renewal_no: 0, renewed_to_loan_id: '33333333-3333-4333-8333-333333333333', renewed_to_loan_no: 'LN000032', renewed_on: '2026-11-12' },
    });
    expect(await screen.findByText('Renewed')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'LN000032' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Renew' })).toBeNull();
  });

  const holding = (pending: string | null): Loan => ({ ...loan, renewal: { renewal_no: 0, fee_held_minor: 20_000, pending_approval_id: pending ?? undefined } });

  it('asks the cashier to hand back a fee no renewal used, once', async () => {
    lend.refundRenewalFee.mockResolvedValue({ transaction_id: 't2' });
    shell(CASHIER, holding(null));
    const task = await screen.findByRole('region', { name: 'Hand back the renewal fee' });
    expect(task.textContent).toContain('Hand back UGX 20,000 to the member');
    fireEvent.click(screen.getByRole('button', { name: 'Hand back UGX 20,000' }));
    await waitFor(() => expect(lend.refundRenewalFee).toHaveBeenCalledTimes(1));
    expect(lend.refundRenewalFee.mock.calls[0]?.[1]).toMatchObject({ payment_method_key: 'cash' });
  });

  it('shows no hand-back task while a renewal waits, since that renewal uses the fee', async () => {
    shell(CASHIER, holding('44444444-4444-4444-8444-444444444444'));
    expect(await screen.findByRole('button', { name: 'Renew' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Hand back the renewal fee' })).toBeNull();
  });

  it('shows no hand-back task to someone who may not take money', async () => {
    shell(['lending.loans.read', 'lending.loans.renew_request'], holding(null));
    expect(await screen.findByRole('button', { name: 'Renew' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Hand back the renewal fee' })).toBeNull();
  });
});
