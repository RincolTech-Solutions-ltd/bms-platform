// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { InsightsTable } from '../../../api/insights';
import type { Loan, LoanSchedule } from '../../../api/lending';
import { businessToday, daysBefore } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { showDate } from '../../../app/ui/DateField';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { DrillTable } from '../insights/page';
import { LoanView, ScheduleTable } from './loan';
import { nextPayment } from './loan-top';

// The top of a loan and its payments on a phone, and the late loans the morning brief opens (issue #1405): the figures are the
// server's, the call button shows only where a number was given, and each payment row opens to its parts. Everything is invented.

afterEach(cleanup);

const today = businessToday();
const day = (n: number) => daysBefore(today, -n);
const PHONE = '+256700000021';

const loan: Loan = {
  id: 'l1', loan_no: 'LN000001', member_no: 'M000201', member_name: 'Test Borrower 01', status: 'active', currency: 'UGX', approved_principal_minor: 600_000,
  balances: { total_outstanding_minor: 440_000, arrears_minor: 120_000, days_past_due: 12, next_due_date: day(-12), total_paid_minor: 220_000 },
};
const row = (no: number, due: string, status: string, paid: number) => ({ no, due_date: due, principal_due_minor: 200_000, interest_due_minor: 20_000, fees_due_minor: 0, total_due_minor: 220_000, total_paid_minor: paid, outstanding_minor: 220_000 - paid, fees_outstanding_minor: 0, interest_outstanding_minor: paid >= 220_000 ? 0 : 20_000, status });
const schedule: LoanSchedule = {
  currency: 'UGX',
  items: [row(1, day(-42), 'paid', 220_000), row(2, day(-12), 'overdue', 100_000), row(3, day(18), 'pending', 0)],
  totals: { total_due_minor: 660_000, total_paid_minor: 320_000, outstanding_minor: 340_000 },
};

function show(node: ReactElement, permissions = ['lending.loans.read', 'lending.insights.read']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['lending', 'loan', 'l1', 'schedule'], schedule);
  client.setQueryData(['lending', 'loan', 'l1', 'transactions'], []);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending'] }) });
  const me = { ...mockMe('admin'), modules: ['lending'], permissions, permission_scopes: undefined } as Me;
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: null }}>{node}</StaffContext.Provider></QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('one loan opens with what is still owed', () => {
  it('shows the amount left, what is late and by how many days, and the next payment that is not late yet', () => {
    show(<LoanView loan={loan} memberName="Test Borrower 01" phone={PHONE} />);
    const top = screen.getByRole('region', { name: 'Loan' }).textContent ?? '';
    expect(top).toContain('Still to payUGX 440,000');
    expect(top).toContain('LateUGX 120,000, 12 days late');
    expect(top).toContain(`Next paymentUGX 220,000 on ${showDate(day(18))}`);
  });

  it('says nothing is late, and no next payment once every one is past', () => {
    expect(nextPayment({ items: [row(1, day(-3), 'overdue', 0)] }, today)).toBeUndefined();
    show(<LoanView loan={{ ...loan, balances: { ...loan.balances, arrears_minor: 0, days_past_due: 0 } }} />);
    expect(screen.getByRole('region', { name: 'Loan' }).textContent).toContain('Nothing is late');
  });

  it('has a call button only when the member record gave a number', () => {
    show(<LoanView loan={loan} memberName="Test Borrower 01" phone={PHONE} />);
    expect(screen.getByRole('link', { name: 'Call Test Borrower 01' }).getAttribute('href')).toBe('tel:+256700000021');
    cleanup();
    show(<LoanView loan={loan} memberName="Test Borrower 01" />);
    expect(screen.queryByRole('link', { name: /^Call/ })).toBeNull();
  });
});

describe('the payments on a phone', () => {
  it('is one row each: the day, the amount, and paid or late, opening to its parts and its waiver', () => {
    const waived: number[] = [];
    show(<ScheduleTable schedule={schedule} currency="UGX" onWaive={(r) => waived.push(r.no ?? 0)} />);
    const rows = within(screen.getByRole('list', { name: 'Payments' })).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    const line = (i: number) => rows[i]?.querySelector('.phone-row-line')?.textContent ?? '';
    expect(line(0)).toContain(showDate(day(-42)));
    expect(line(0)).toContain('Paid');
    expect(line(1)).toContain('UGX 220,000');
    expect(line(1)).toContain('Late');
    expect(line(1)).toContain('UGX 120,000 left');
    expect(line(2)).toContain('Not due yet');
    expect(line(3)).toContain('All payments');
    expect(rows[1]?.querySelector('details')?.open).toBe(false);
    expect(rows[1]?.querySelector('.phone-row-parts')?.textContent).toContain('InterestUGX 20,000');
    (rows[1]?.querySelector('details button') as HTMLButtonElement).click();
    expect(waived).toEqual([2]);
    expect(rows[0]?.querySelector('details button')).toBeNull();
  });
});

describe('what is left on a payment', () => {
  it('says what is left when some was waived and nothing paid, as the full table does (review of #1417)', () => {
    const waived = { ...row(1, day(-3), 'overdue', 0), interest_waived_minor: 20_000, outstanding_minor: 200_000 };
    show(<ScheduleTable schedule={{ currency: 'UGX', items: [waived, row(2, day(30), 'pending', 0)] }} currency="UGX" />);
    const [first, second] = within(screen.getByRole('list', { name: 'Payments' })).getAllByRole('listitem');
    expect(first?.querySelector('.phone-row-line')?.textContent).toContain('UGX 200,000 left');
    expect(within(screen.getByRole('table')).getByText('UGX 200,000', { selector: 'td:nth-last-child(2)' })).toBeTruthy();
    // Nothing paid or waived: the amount says it all.
    expect(second?.querySelector('.phone-row-line')?.textContent).not.toContain('left');
  });

  it('reads Due today, late or not due yet from the day, not from a word the nightly run has not moved on', () => {
    show(<ScheduleTable schedule={{ currency: 'UGX', items: [row(1, day(-1), 'due', 0), row(2, day(0), 'pending', 0), row(3, day(1), 'pending', 0)] }} currency="UGX" />);
    const states = [...screen.getByRole('list', { name: 'Payments' }).querySelectorAll('.phone-row-state')].map((s) => s.textContent);
    expect(states).toEqual(['Late', 'Due today', 'Not due yet']);
  });
});

describe('the late loans of the morning brief', () => {
  // The rows of a phone are drawn on a phone only (issue #1810).
  beforeEach(() => vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined })));
  afterEach(() => vi.unstubAllGlobals());

  const table = (phone: boolean): InsightsTable => ({
    key: 'arrears', title: 'Loans in arrears', currency: 'UGX', truncated: false,
    columns: [
      { key: 'loan_no', label: 'Loan', kind: 'text' }, { key: 'member_no', label: 'Member', kind: 'text' }, { key: 'officer', label: 'Officer', kind: 'text' }, { key: 'member_id', label: 'Member id', kind: 'id' }, { key: 'member_name', label: 'Name', kind: 'text' },
      { key: 'days_past_due', label: 'Days past due', kind: 'days' }, { key: 'arrears_minor', label: 'Arrears', kind: 'money' },
      { key: 'loan_id', label: 'Loan id', kind: 'id' }, ...(phone ? [{ key: 'phone', label: 'Phone', kind: 'phone' }] : []),
    ],
    rows: [['LN000001', 'M000201', 'Test Officer 01', 'm1', 'Test Borrower 01', '12', '360000', 'l1', ...(phone ? [PHONE] : [])], ['LN000002', 'M000202', 'Test Officer 02', 'm2', 'Test Borrower 01', '1', '90000', 'l2', ...(phone ? [''] : [])]],
  });

  it('shows the name, the amount and the days late on each row, with Call where the server gave a number', () => {
    show(<DrillTable table={table(true)} />);
    const rows = within(screen.getByRole('list', { name: 'Late loans' })).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('.late-loan')?.textContent)).toEqual(['Test Borrower 01 UGX 360,000, 12 days late', 'Test Borrower 01 UGX 90,000, 1 day late']);
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Call Test Borrower 01' }).getAttribute('href')).toBe('tel:+256700000021');
    expect(within(rows[1] as HTMLElement).queryByRole('link', { name: /^Call/ })).toBeNull();
    // Two people of one name are told apart by the quiet line, and the member opens for who may read members.
    expect(rows.map((r) => r.querySelector('.late-loan-no')?.textContent)).toEqual(['LN000001, M000201, Test Officer 01', 'LN000002, M000202, Test Officer 02']);
    expect(within(rows[0] as HTMLElement).queryByRole('link', { name: 'M000201' })).toBeNull();
    cleanup();
    show(<DrillTable table={table(true)} />, ['lending.loans.read', 'lending.insights.read', 'lending.members.read']);
    expect(within(screen.getByRole('list', { name: 'Late loans' })).getByRole('link', { name: 'M000201' }).getAttribute('href')).toBe('/staff/lending/members/m1');
  });

  it('has no call button, and no sign of a number, for anyone else; and a loan opens only for a reader of loans', () => {
    show(<DrillTable table={table(false)} />, ['lending.insights.read']);
    expect(screen.queryByRole('link')).toBeNull();
    expect(document.body.textContent).not.toMatch(/256|\*{2}/);
  });
});
