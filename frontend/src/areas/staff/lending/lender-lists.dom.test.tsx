// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { lending, type LoanListItem } from '../../../api/lending';
import { LendingApiContext } from '../../../api/lending-context';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { exportsClient } from '../../../app/ui/ExportButton';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { Loans } from './loans';
import { Members } from './members';

// A lender's lists on a phone (issue #1404, FR-UXN-21): Loans asks the server for its own order and opens on the loans that are
// not finished, late ones first, with a total that names the branches it covers; ended loans are a filter; and Members says what
// each person owes only to someone who may read the loans of that member's branch. Every name and amount is invented.

const HERE = '00000000-0000-4000-8000-0000000000c1';
const ELSEWHERE = '00000000-0000-4000-8000-0000000000c2';
const loan = (over: Partial<LoanListItem>): LoanListItem => ({ id: 'l1', loan_no: 'LN000001', member_no: 'M000001', member_name: 'Test Borrower 01', status: 'active', currency: 'UGX', total_outstanding_minor: 450_000, days_past_due: 0, next_due_date: '2026-12-01', ...over });
const LIVE = ['active', 'approved', 'appraised', 'submitted', 'draft'];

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

const rows = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((r) => r.textContent?.replace(/\s+/g, ' ').trim());

describe('Loans on a phone', () => {
  it('opens on the loans that are not finished, in the server\'s order, with what is owed and which branches that covers', async () => {
    const list = vi.spyOn(lending, 'listLoans').mockResolvedValue({
      items: [loan({ days_past_due: 12 }), loan({ id: 'l2', loan_no: 'LN000002', member_name: 'Test Borrower 02' }), loan({ id: 'l3', loan_no: 'LN000003', status: 'appraised', requested_principal_minor: 900_000 })],
      totals: [{ currency: 'UGX', loans: 2, owed_minor: 900_000, late_loans: 1, late_minor: 60_000 }],
    });
    show(<Loans />, ['lending.loans.read', 'lending.loans.create', 'lending.members.read']);
    expect((await screen.findByTestId('still-to-collect')).textContent).toBe('UGX 900,000 still to pay on 2 loans, All branches. UGX 60,000 is late on 1');
    expect(list.mock.calls[0]?.[0]).toMatchObject({ collect: true, statuses: LIVE, late: undefined });
    expect(rows('Loans')).toEqual([
      'Test Borrower 01 LN000001 Still to pay UGX 450,000 Due 1 Dec 2026 Late 12 days',
      'Test Borrower 02 LN000002 Still to pay UGX 450,000 Due 1 Dec 2026 Late No',
      'Test Borrower 01 LN000003 AppraisedUGX 900,000',
    ]);
    expect(screen.getByRole('link', { name: 'New loan application' }).getAttribute('href')).toBe('/staff/lending/applications/new');
  });

  it('never says All branches of a total that covers fewer', async () => {
    vi.spyOn(lending, 'listLoans').mockResolvedValue({ items: [loan({})], totals: [{ currency: 'UGX', loans: 1, owed_minor: 450_000, late_loans: 0, late_minor: 0 }] });
    show(<Loans />, ['lending.loans.read'], { 'lending.loans.read': { all_branches: false, branch_ids: [HERE] } } as Me['permission_scopes']);
    expect((await screen.findByTestId('still-to-collect')).textContent).toBe('UGX 450,000 still to pay on 1 loan, the branches you can see');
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

describe('Members on a phone', () => {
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
