// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { lending, type LoanListItem } from '../../../api/lending';
import { businessToday } from '../../../api/retail';
import { LendingApiContext } from '../../../api/lending-context';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { exportsClient } from '../../../app/ui/ExportButton';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { savings } from '../../../api/savings';
import { investments } from '../../../api/investments';
import { Investments } from './investments';
import { joined } from './lender-list';
import { Loans } from './loans';
import { Accounts } from './savings';
import { Members } from './members';

// A lender's lists on a phone (issue #1404, FR-UXN-22): Loans asks the server for its own order and opens on the loans that are
// not finished, late ones first, with a total that names the branches it covers; ended loans are a filter; and Members says what
// each person owes only to someone who may read the loans of that member's branch. Every name and amount is invented.

const HERE = '00000000-0000-4000-8000-0000000000c1';
const ELSEWHERE = '00000000-0000-4000-8000-0000000000c2';
const loan = (over: Partial<LoanListItem>): LoanListItem => ({ id: 'l1', loan_no: 'LN000001', member_no: 'M000001', member_name: 'Test Borrower 01', status: 'active', currency: 'UGX', total_outstanding_minor: 450_000, days_past_due: 0, next_due_date: '2026-12-01', ...over });
const LIVE = ['active', 'approved', 'appraised', 'submitted', 'draft', 'brought_in'];

function show(node: ReactElement, permissions: string[], scopes?: Me['permission_scopes']) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending'] }) });
  const me = { ...mockMe('admin'), modules: ['lending'], permissions, permission_scopes: scopes } as Me;
  const members = createMembersMock([
    { id: 'm1', branch_id: HERE, member_no: 'M000001', full_name: 'Test Borrower 01', phone_e164: '+256700000021', kyc_status: 'verified', status: 'active', version: 1 },
    { id: 'm2', branch_id: ELSEWHERE, member_no: 'M000002', full_name: 'Test Borrower 02', phone_e164: '+256700000022', kyc_status: 'verified', status: 'active', version: 1 },
    { id: 'm3', branch_id: HERE, member_no: 'M000003', full_name: 'Test Borrower 03', phone_e164: '+256700000023', kyc_status: 'verified', status: 'active', version: 1 },
  ]);
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members: members.api, collateral: createCollateralMock([]).api } as never}>
          <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>{node}</StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  window.scrollTo = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The list in a shell whose branch changes on a tap, as the picker in the bar does. */
function showWithPicker(node: ReactElement, permissions: string[]) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending'] }) });
  const branches = [{ id: HERE, code: 'BR1', name: 'Test Branch A' }, { id: ELSEWHERE, code: 'BR2', name: 'Test Branch B' }];
  const me = { ...mockMe('admin'), modules: ['lending'], permissions, permission_scopes: undefined, branches } as unknown as Me;
  const members = createMembersMock([{ id: 'm1', branch_id: HERE, member_no: 'M000001', full_name: 'Test Borrower 01', phone_e164: '+256700000021', kyc_status: 'verified', status: 'active', version: 1 }]);
  function Shell() {
    const [branch, setBranch] = useState(HERE);
    return (
      <StaffContext.Provider value={{ me, branch }}>
        <button type="button" onClick={() => setBranch(ELSEWHERE)}>To branch B</button>
        {node}
      </StaffContext.Provider>
    );
  }
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members: members.api } as never}><Shell /></LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const rows = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((r) => r.textContent?.replace(/\s+/g, ' ').trim());

describe('Loans on a phone', () => {
  it('opens on the loans that are not finished, in the server\'s order, with what is owed and which branches that covers', async () => {
    const list = vi.spyOn(lending, 'listLoans').mockResolvedValue({
      items: [loan({ days_past_due: 12 }), loan({ id: 'l2', loan_no: 'LN000002', member_name: 'Test Borrower 02' }), loan({ id: 'l3', loan_no: 'LN000003', status: 'appraised', requested_principal_minor: 900_000 })],
      totals: [{ currency: 'UGX', loans: 2, owed_minor: 900_000, late_loans: 1, late_minor: 60_000 }],
      as_of: businessToday(), covers: { count: 2, of: 2, every: true, open_only: false, branch_closed: false, people: 'everyone' },
    });
    show(<Loans />, ['lending.loans.read', 'lending.loans.create', 'lending.members.read']);
    expect((await screen.findByTestId('still-to-collect')).textContent).toBe('All branches, as of todayUGX 900,000 still to pay on 2 loans. UGX 60,000 is late on 1');
    expect(list.mock.calls[0]?.[0]).toMatchObject({ collect: true, statuses: LIVE, late: undefined });
    expect(rows('Loans')).toEqual([
      'Test Borrower 01 LN000001 Still to pay UGX 450,000 Due 1 Dec 2026 Late 12 days',
      'Test Borrower 02 LN000002 Still to pay UGX 450,000 Due 1 Dec 2026 Late No',
      'Test Borrower 01 LN000003 AppraisedUGX 900,000',
    ]);
    expect(screen.getByRole('link', { name: 'New loan application' }).getAttribute('href')).toBe('/staff/lending/applications/new');
  });

  it('says the branches and the day of the answer, never what the page would guess', async () => {
    vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [loan({})], totals: [{ currency: 'UGX', loans: 1, owed_minor: 450_000, late_loans: 0, late_minor: 0 }],
      as_of: '2026-12-01', covers: { count: 2, of: 3, every: false, open_only: false, branch_closed: false, people: 'everyone' } });
    // The person's own rights say every branch; the answer, saved on the phone on another day, says two of three.
    show(<Loans />, ['lending.loans.read']);
    expect((await screen.findByTestId('still-to-collect')).textContent).toBe('2 of 3 branches, as of 1 Dec 2026UGX 450,000 still to pay on 1 loan');
  });

  it('shows ended and late loans as filters, each a chip that comes off, and one status in the Filter sheet', async () => {
    const list = vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [loan({})] });
    show(<Loans />, ['lending.loans.read']);
    await screen.findByRole('list', { name: 'Loans' });
    const last = () => list.mock.calls.at(-1)?.[0];
    fireEvent.click(screen.getByRole('button', { name: 'Ended' }));
    await waitFor(() => expect(last()?.statuses).toEqual(['closed', 'written_off', 'rejected', 'cancelled', 'restructured']));
    fireEvent.click(screen.getByRole('button', { name: 'Late' }));
    await waitFor(() => expect(last()).toMatchObject({ late: true, statuses: undefined }));
    expect(screen.getByRole('button', { name: 'Late' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Filter, 1 on' }));
    fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'written_off' } });
    await waitFor(() => expect(last()?.statuses).toEqual(['written_off']));
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('live'));
  });

  it('says in the Filter sheet what a typed name is looked for in, and searches the running loans alone when asked', async () => {
    const list = vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [loan({})] });
    show(<Loans />, ['lending.loans.read']);
    await screen.findByRole('list', { name: 'Loans' });
    fireEvent.change(screen.getByLabelText('Loan number, member number, name or phone'), { target: { value: 'Borrower' } });
    await waitFor(() => expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ q: 'Borrower', statuses: undefined }));
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    const status = (await screen.findByLabelText('Status')) as HTMLSelectElement;
    expect(status.value).toBe('all');
    fireEvent.change(status, { target: { value: 'live' } });
    await waitFor(() => expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ q: 'Borrower', statuses: LIVE }));
  });

  it('looks through every loan for a name typed, an ended one too, and exports what the filter shows', async () => {
    const list = vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [loan({ status: 'closed', requested_principal_minor: 500_000 })] });
    const made = vi.spyOn(exportsClient, 'create').mockResolvedValue({ id: 'x', export_key: 'k', format: 'xlsx', status: 'queued', file_name: 'f' });
    show(<Loans />, ['lending.loans.read']);
    await screen.findByRole('list', { name: 'Loans' });
    fireEvent.click(screen.getByRole('button', { name: /^Export/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Excel/ }));
    await waitFor(() => expect(made.mock.calls[0]?.[2]).toMatchObject({ show: 'live' }));
    fireEvent.change(screen.getByLabelText('Loan number, member number, name or phone'), { target: { value: 'Borrower' } });
    await waitFor(() => expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ q: 'Borrower', statuses: undefined, collect: true }));
  });
});

describe('a change of filter (issue #1731)', () => {
  const answered = () => vi.spyOn(lending, 'listLoans').mockImplementation((q) => (q.late
    ? new Promise(() => undefined)
    : Promise.resolve({ items: [loan({})], totals: [{ currency: 'UGX', loans: 240, owed_minor: 388_056_000, late_loans: 0, late_minor: 0 }] })));

  it('takes the total of the last filter away until the new one is in, the rows dimmed', async () => {
    answered();
    show(<Loans />, ['lending.loans.read']);
    expect((await screen.findByTestId('still-to-collect')).textContent).toContain('UGX 388,056,000');
    fireEvent.click(screen.getByRole('button', { name: 'Late' }));
    expect(screen.queryByTestId('still-to-collect')).toBeNull();
    expect(screen.getByRole('list', { name: 'Loans' }).closest('[aria-busy="true"]')).toBeTruthy();
  });

  it('with no internet shows neither the total nor the rows of the last filter, and says why', async () => {
    answered();
    show(<Loans />, ['lending.loans.read']);
    await screen.findByTestId('still-to-collect');
    onlineManager.setOnline(false);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Late' }));
      expect(screen.queryByText(/388,056,000/)).toBeNull();
      expect(screen.queryByText('Test Borrower 01')).toBeNull();
      expect(screen.getByText('This list is not on this phone. It shows when you are online.')).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe('a change of branch (review of #1419)', () => {
  it('takes the old branch\'s total and borrowers away at once, and with no connection says the list is not here', async () => {
    vi.spyOn(lending, 'listLoans').mockImplementation((q) => (q.branchIds?.[0] === HERE
      ? Promise.resolve({ items: [loan({})], totals: [{ currency: 'UGX', loans: 240, owed_minor: 388_056_000, late_loans: 0, late_minor: 0 }],
        covers: { count: 1, of: 2, every: false, open_only: false, branch: 'Test Branch A', branch_closed: false, people: 'everyone' } })
      : new Promise(() => undefined)));
    showWithPicker(<Loans />, ['lending.loans.read']);
    expect((await screen.findByTestId('still-to-collect')).textContent).toContain('Test Branch AUGX 388,056,000');
    fireEvent.click(screen.getByRole('button', { name: 'To branch B' }));
    expect(screen.queryByTestId('still-to-collect')).toBeNull();
    expect(screen.queryByText('Test Borrower 01')).toBeNull();
    expect(screen.getByText('Loading loans')).toBeTruthy();
    cleanup();

    showWithPicker(<Loans />, ['lending.loans.read']);
    await screen.findByTestId('still-to-collect');
    onlineManager.setOnline(false);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'To branch B' }));
      expect(screen.queryByText(/388,056,000/)).toBeNull();
      expect(screen.queryByText('Test Borrower 01')).toBeNull();
      expect(screen.getByText('This list is not on this phone. It shows when you are online.')).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it.each([
    ['Members', <Members key="m" />, 'lending.members.read'],
    ['Savings accounts', <Accounts key="s" />, 'lending.savings.read'],
    ['Investments', <Investments key="i" />, 'lending.investments.read'],
  ])('leaves no row of the old branch in %s', async (name, page, permission) => {
    const first = <T,>(of: T) => (q: { branchIds?: string[] }) => (q.branchIds?.[0] === HERE ? Promise.resolve(of) : new Promise<T>(() => undefined));
    vi.spyOn(savings, 'listAccounts').mockImplementation(first({ items: [{ id: 's1', account_no: 'SV000001', member_name: 'Test Borrower 01', status: 'active', balance_minor: 1000, currency: 'UGX' }] }) as never);
    vi.spyOn(investments, 'list').mockImplementation(first({ items: [{ id: 'i1', account_no: 'IV000001', member_name: 'Test Borrower 01', status: 'active', principal_minor: 1000, currency: 'UGX' }] }) as never);
    showWithPicker(page, [permission]);
    await screen.findByRole('list', { name });
    fireEvent.click(screen.getByRole('button', { name: 'To branch B' }));
    expect(screen.queryByText('Test Borrower 01')).toBeNull();
  });
});

describe('Load more', () => {
  it('lists a loan paid while someone was paging once, as it is now', async () => {
    vi.spyOn(lending, 'listLoans').mockImplementation((q) => Promise.resolve(q.cursor
      ? { items: [loan({ id: 'l2', loan_no: 'LN000002', member_name: 'Test Borrower 02' }), loan({ days_past_due: 0, total_outstanding_minor: 50_000 })] }
      : { items: [loan({ days_past_due: 40, total_outstanding_minor: 450_000 })], next_cursor: 'c' }));
    show(<Loans />, ['lending.loans.read']);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await screen.findByText('Test Borrower 02');
    expect(rows('Loans')).toEqual([
      'Test Borrower 02 LN000002 Still to pay UGX 450,000 Due 1 Dec 2026 Late No',
      'Test Borrower 01 LN000001 Still to pay UGX 50,000 Due 1 Dec 2026 Late No',
    ]);
    expect(joined(undefined)).toEqual([]);
  });
});

describe('Members on a phone', () => {
  it('says so when what members owe could not be read, and reads it again', async () => {
    const asked = vi.spyOn(lending, 'memberPositions').mockRejectedValueOnce(new Error('down')).mockResolvedValue([]);
    show(<Members />, ['lending.members.read', 'lending.loans.read']);
    expect((await screen.findByText('What members owe could not be read, so Owes and Late are empty.')).textContent).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rows('Members')[0]).toContain('Nothing'));
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  const owed = [{ member_id: 'm1', currency: 'UGX', loans: 1, owed_minor: 450_000, days_past_due: 12 }];

  it('says what each member owes and how late, and nothing at all of a member whose loans this person may not read', async () => {
    const asked = vi.spyOn(lending, 'memberPositions').mockResolvedValue(owed);
    const here = { all_branches: false, branch_ids: [HERE] };
    const both = { all_branches: true, branch_ids: [] };
    show(<Members />, ['lending.members.read', 'lending.loans.read'], { 'lending.loans.read': here, 'lending.members.read': both } as Me['permission_scopes']);
    await waitFor(() => expect(rows('Members')[0]).toContain('UGX 450,000'));
    expect(asked).toHaveBeenCalledTimes(1);
    const [first, second, third] = rows('Members');
    expect(first).toMatch(/^Test Borrower 01 M000001 .*Owes UGX 450,000 Late 12 days$/);
    expect(second).toMatch(/Owes Late$/);
    expect(third).toMatch(/Owes Nothing Late No$/);
  });

  it('asks nothing of loans for a person who may not read them', async () => {
    const asked = vi.spyOn(lending, 'memberPositions').mockResolvedValue(owed);
    show(<Members />, ['lending.members.read']);
    await screen.findByRole('list', { name: 'Members' });
    expect(rows('Members')[0]).not.toContain('Owes');
    expect(asked).not.toHaveBeenCalled();
  });
});
