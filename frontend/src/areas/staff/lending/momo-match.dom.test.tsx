// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { api } from '../../../api/client';
import { lending } from '../../../api/lending';
import { ALL_BRANCHES } from '../../../auth/branch';
import { MOMO_ACCOUNT, MOMO_LOAN, lendingMomoAnswer } from '../../../api/lending-momo-mock';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { LendingMomoMatchScreen } from './momo-match';

// Issue #1355 (FR-SAV-09, ADR-175): a lender's Check mobile money sends the pasted statement for the branch in use (or every
// branch the person reads) and shows each payment in plain words, grouped with the ones to act on first: a cash record that may
// have been this payment with how to fix it, a payment nothing matches, and the ones in the books, each opening its loan or
// savings account. Fabricated statement, names and figures (api/lending-momo-mock.ts).

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, params, className, 'aria-label': label }: { children: unknown; to: string; params?: Record<string, string>; className?: string; 'aria-label'?: string }) => {
      const href = Object.entries(params ?? {}).reduce((h, [k, v]) => h.replace(`$${k}`, v), to);
      return <a href={href} className={className} aria-label={label}>{children as never}</a>;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// A loan officer who reads loans and savings in every branch; `fixer` may also reverse a repayment and a deposit.
const officer = { ...mockMe('sales'), modules: ['lending'], permission_scopes: undefined, permissions: ['lending.loans.read', 'lending.savings.read'] } as Me;
const fixer = { ...officer, permissions: [...(officer.permissions ?? []), 'lending.repayments.reverse_request', 'lending.savings.withdraw'] } as Me;
const branch = officer.branches?.[0]?.id ?? '';
const other = 'b0000000-0000-4000-8000-0000000000f2';

function draw(me: Me = officer, at: string | null = branch) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: at }}>
        <LendingMomoMatchScreen />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const paste = (value: string) => fireEvent.change(screen.getByLabelText(/Paste the MoMo or Airtel Money statement/), { target: { value } });

describe('Check mobile money for a lender (issue #1355, FR-SAV-09)', () => {
  it('sends the pasted text for the branch and shows each payment grouped, the ones to act on first', async () => {
    const asked = vi.spyOn(lending, 'momoMatch').mockResolvedValue(lendingMomoAnswer());
    draw(fixer);
    expect(screen.getByTestId('lending-momo-count').textContent).toBe('');
    paste('You have received UGX 500');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    expect(await screen.findByText('1 in the books, 1 maybe saved as cash, 1 not found.')).toBeTruthy();
    expect(asked).toHaveBeenCalledWith({ branchId: branch, text: 'You have received UGX 500' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Maybe saved as cash (1)',
      'Not found (1)',
      'In the books (1)',
      'Saved as mobile money, not on the statement (1)',
      'Lines not read',
    ]);

    // In the books: the borrower, the loan repayment and one tap to the loan; the number masked to its last four digits.
    const books = screen.getByTestId('lending-momo-matched');
    expect(within(books).getByText(/from TEST BORROWER ONE, …0101/)).toBeTruthy();
    expect(within(books).getByText('Loan repayment RC-000001, Test Borrower 01 (M000001)')).toBeTruthy();
    expect(within(books).getByRole('link', { name: 'Open the loan for repayment RC-000001' }).getAttribute('href')).toBe(`/staff/lending/loans/${MOMO_LOAN}`);
    expect(screen.queryByText(/\*\*\*\*/)).toBeNull();

    // Maybe saved as cash: what agreed, and the fix the API names (reverse, then record again), never done here.
    const cash = screen.getByTestId('lending-momo-wrong_method');
    expect(within(cash).getByText('Saved as cash: Savings deposit SV000002, Test Saver 02 (M000002)')).toBeTruthy();
    expect(within(cash).getByText('Same amount, day, time.')).toBeTruthy();
    expect(within(cash).getByText(/reverse this deposit on the account and record it again as mobile money/)).toBeTruthy();
    expect(within(cash).getByRole('link', { name: 'Open the account for deposit SV000002' }).getAttribute('href')).toBe(`/staff/lending/savings/accounts/${MOMO_ACCOUNT}`);

    // Not found: what to do, and no record to open.
    const none = screen.getByTestId('lending-momo-unmatched');
    expect(within(none).getByText(/record it on their loan or savings/)).toBeTruthy();
    expect(within(none).queryByRole('link')).toBeNull();

    expect(screen.getByText('1 money sent out, not received')).toBeTruthy();
    expect(screen.getByText('1 could not be read')).toBeTruthy();
  });

  it('checks every branch the person reads on All branches, never sending "all"', async () => {
    const asked = vi.spyOn(lending, 'momoMatch').mockResolvedValue(lendingMomoAnswer());
    draw(officer, ALL_BRANCHES);
    expect(screen.getByText('Checked against the loans and savings of all your branches.')).toBeTruthy();
    paste('You have received UGX 500');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText(/in the books/);
    expect(asked).toHaveBeenCalledWith({ branchId: undefined, text: 'You have received UGX 500' });
  });

  it('keeps Check enabled and says what to do when nothing is pasted, without asking the server', () => {
    const asked = vi.spyOn(lending, 'momoMatch');
    draw();
    const check = screen.getByRole('button', { name: 'Check' });
    expect(check).toHaveProperty('disabled', false);
    fireEvent.click(check);
    expect(screen.getByText('Paste the statement or the payment messages first.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/Paste the MoMo or Airtel Money statement/));
    expect(asked).not.toHaveBeenCalled();
  });

  it('says plainly when nothing received was found', async () => {
    vi.spyOn(lending, 'momoMatch').mockResolvedValue({ ...lendingMomoAnswer(), lines: [], not_on_statement: [], skipped: [], matched: 0, wrong_method: 0, unmatched: 0 });
    draw();
    paste('hello');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('No money received was found in what you pasted.')).toBeTruthy();
  });

  it('shows the 62 day refusal of the server in words for a lender, through the error mapping', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue({
      error: { code: 'statement_too_long', title: 'Statement not read', detail: 'The statement covers more than 62 days; paste up to two months at a time.' },
      response: new Response(null, { status: 422 }),
    } as never);
    draw();
    paste('a long statement');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('The statement covers more than two months. Paste up to two months at a time.');
    expect(alert.textContent).not.toMatch(/range/);
    expect(post).toHaveBeenCalledWith('/api/v1/lending/momo-match', { body: { branch_id: branch, text: 'a long statement' } });
  });

  it('never sends a branch where the person does not read loans, and says so before the check', async () => {
    const shopHere = { ...officer, permission_scopes: { 'lending.loans.read': { all_branches: false, branch_ids: [other] }, 'lending.savings.read': { all_branches: false, branch_ids: [other] } } } as unknown as Me;
    const asked = vi.spyOn(lending, 'momoMatch').mockResolvedValue(lendingMomoAnswer());
    draw(shopHere, branch);
    expect(screen.getByText(/You do not see loans at .+, so the statement is checked against all the branches where you do\./)).toBeTruthy();
    paste('You have received UGX 500');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText(/in the books/);
    expect(asked).toHaveBeenCalledWith({ branchId: undefined, text: 'You have received UGX 500' });
  });

  it('tells a person who may not reverse to ask the owner instead of how to reverse', async () => {
    vi.spyOn(lending, 'momoMatch').mockResolvedValue(lendingMomoAnswer());
    draw(officer);
    paste('You have received UGX 500');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    const cash = await screen.findByTestId('lending-momo-wrong_method');
    expect(within(cash).getByText('If it came by mobile money, ask the owner to correct this deposit.')).toBeTruthy();
    expect(within(cash).queryByText(/reverse this/)).toBeNull();
  });

  it('flags an empty box when it is left, not only on Check', () => {
    draw();
    const box = screen.getByLabelText(/Paste the MoMo or Airtel Money statement/);
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(screen.getByText('Paste the statement or the payment messages first.')).toBeTruthy();
    paste('You have received UGX 500');
    expect(screen.queryByText('Paste the statement or the payment messages first.')).toBeNull();
  });

  it('flags a date-only line like one above as maybe the same payment', async () => {
    const answer = lendingMomoAnswer();
    const twice = { line: 6, amount_minor: 15000, paid_at: '2026-12-15T00:00:00', sender_name: 'TEST PAYER THREE', status: 'unmatched' as const };
    vi.spyOn(lending, 'momoMatch').mockResolvedValue({ ...answer, lines: [twice, { ...twice, line: 7, possible_duplicate: true }] });
    draw();
    paste('amount,date\n15000,15/12/2026\n15000,15/12/2026');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findAllByTestId('lending-momo-line')).toHaveLength(2);
    expect(screen.getAllByText(/Maybe the same payment as a line above/)).toHaveLength(1);
    // A date-only line has no time: it never shows a made-up midnight.
    expect(screen.queryByText(/00:00/)).toBeNull();
  });

  it('shows nothing of the screen to a person who may not read loans', () => {
    draw({ ...officer, permissions: ['lending.savings.read'] } as Me);
    expect(screen.queryByLabelText(/Paste the MoMo or Airtel Money statement/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
  });
});
