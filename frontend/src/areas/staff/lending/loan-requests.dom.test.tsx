// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { LendingApiContext } from '../../../api/lending-context';
import { FormError } from '../../../api/lending-forms';
import type { ApplicationsApi } from '../../../api/loan-applications';
import type { LoanRequest, LoanRequestsApi } from '../../../api/loan-requests';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import type { MemberRecord } from '../../../api/members';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { NewApplicationBody } from './application-form';
import { LoanRequestBody } from './loan-request';
import { LoanRequests } from './loan-requests';
import { sentShort, sentWords } from './loan-request-state';
import { MemberFromRequest } from './member-form';

// Loan requests as staff use them (issue #1823, FR-ORG-10, FR-ORG-12, FR-ORG-13): the owner's link, the list, one request with the way on
// that fits the number, the usual forms filled in from it, and refusing. Names, numbers and amounts are fabricated.

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const BRANCH = '00000000-0000-4000-8000-0000000000b1';
const officer: Me = {
  user_id: 'u1', full_name: 'Test Officer 01', kind: 'staff', all_branches: false,
  permissions: ['lending.loans.read', 'lending.loans.create', 'lending.members.read', 'lending.members.create', 'lending.collateral.read'],
  branches: [{ id: BRANCH, code: 'BR1', name: 'Test Branch A' }],
};
const owner: Me = { ...officer, full_name: 'Test Owner 01', permissions: [...(officer.permissions ?? []), 'core.settings.manage'] };

const asked: LoanRequest = {
  id: 'r1', status: 'new', full_name: 'Test Borrower 01', phone: '+256700000001', amount_minor: 500_000, currency: 'UGX', purpose_category: 'school_fees', term_count: 3, term_unit: 'month',
  times_sent: 1, first_sent_at: '2026-12-30T08:00:00Z', last_sent_at: '2026-12-30T08:00:00Z', blocked: false, members: [], member_elsewhere: false,
};
const member: MemberRecord = {
  id: 'm1', branch_id: BRANCH, member_no: 'M000001', full_name: 'Test Borrower 01', phone_e164: '+256700000001', id_type: 'none', kyc_status: 'verified', status: 'active',
  gender: 'unspecified', marital_status: 'unknown', version: 1,
};
const asMember = { member_id: 'm1', member_no: 'M000001', full_name: 'Test Borrower 01', status: 'active' };

function requestsMock(over: Partial<LoanRequestsApi> = {}): LoanRequestsApi {
  return {
    list: vi.fn(async (status) => ({ items: status === 'new' ? [asked] : [] })),
    summary: vi.fn(async () => ({ open: true, link: 'https://test-lender.example/ask-for-a-loan', waiting: 1 })),
    setOpen: vi.fn(async (open) => ({ open, link: 'https://test-lender.example/ask-for-a-loan', waiting: 0 })),
    get: vi.fn(async () => asked),
    refuse: vi.fn(async () => ({ ...asked, status: 'refused', decided_by_name: 'Test Officer 01' })),
    blocked: vi.fn(async () => []),
    unblock: vi.fn(async () => undefined),
    ...over,
  };
}

function mount(node: ReactElement, requests: LoanRequestsApi, who: Me = officer, applications?: ApplicationsApi, members = createMembersMock().api) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending/requests'] }) });
  const go = vi.spyOn(router, 'navigate').mockResolvedValue(undefined);
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members, collateral: createCollateralMock().api, requests, applications }}>
          <StaffContext.Provider value={{ me: who, branch: BRANCH }}>{node}</StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return go;
}

const button = (name: string) => screen.getByRole('button', { name });
const href = (name: RegExp | string) => decodeURIComponent(screen.getByRole('link', { name }).getAttribute('href') ?? '');

describe('the link for customers', () => {
  const off = () => requestsMock({ summary: vi.fn(async () => ({ open: false, link: 'https://test-lender.example/ask-for-a-loan', waiting: 0 })), list: vi.fn(async () => ({ items: [] })) });

  it('is switched on by the owner where the requests come in, and then stands open to copy and share', async () => {
    const api = off();
    mount(<LoanRequests />, api, owner);
    fireEvent.click(await screen.findByRole('button', { name: 'Switch on' }));
    expect(((await screen.findByLabelText('Link for customers')) as HTMLInputElement).value).toBe('https://test-lender.example/ask-for-a-loan');
    expect(api.setOpen).toHaveBeenCalledWith(true);
    expect(href('Share on WhatsApp')).toContain('https://test-lender.example/ask-for-a-loan');
    expect(button('Copy')).toBeTruthy();
  });

  it('is only told to staff who may not switch it', async () => {
    mount(<LoanRequests />, off());
    expect(await screen.findByText('The link is off. The owner can switch it on here.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch on' })).toBeNull();
  });

  it('takes one row over the requests once it is on, and is switched off from there', async () => {
    const api = requestsMock();
    mount(<LoanRequests />, api, owner);
    await screen.findByText('Test Borrower 01');
    expect(screen.queryByLabelText('Link for customers')).toBeNull();
    fireEvent.click(button('Your link is on'));
    fireEvent.click(button('Switch off'));
    await waitFor(() => expect(api.setOpen).toHaveBeenCalledWith(false));
    expect(await screen.findByRole('button', { name: 'Switch on' })).toBeTruthy();
  });
});

describe('the list of requests', () => {
  it('shows who, how much, for how long, what for, and opens the request', async () => {
    mount(<LoanRequests />, requestsMock());
    const row = await screen.findByRole('link', { name: /Test Borrower 01/ });
    for (const words of ['500,000', '3 months', 'School fees']) expect(row.textContent).toContain(words);
    expect(row.getAttribute('href')).toBe('/staff/lending/requests/r1');
    expect(screen.queryByText(/\+256/)).toBeNull();
  });

  it('says when there is none, and tries again after a failure', async () => {
    const list = vi.fn<LoanRequestsApi['list']>().mockRejectedValueOnce(new FormError('The connection dropped.', 0, 'network')).mockResolvedValue({ items: [] });
    mount(<LoanRequests />, requestsMock({ list }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/^No new requests\./)).toBeTruthy();
  });

  it('keeps out who may not take applications', () => {
    const api = requestsMock();
    mount(<LoanRequests />, api, { ...officer, permissions: ['lending.loans.read'] });
    expect(screen.getByText(/You do not have access to loan requests/)).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('lists the blocked numbers under Refused, to unblock', async () => {
    const api = requestsMock({ blocked: vi.fn(async () => [{ id: 'b1', phone: '+256700000009' }]) });
    mount(<LoanRequests />, api);
    await screen.findByText('Test Borrower 01');
    fireEvent.click(screen.getByRole('radio', { name: 'Refused' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Unblock +256 700 000 009' }));
    await waitFor(() => expect(api.unblock).toHaveBeenCalledWith('b1'));
  });
});

describe('one request', () => {
  const open = (r: Partial<LoanRequest>, who?: Me) => {
    let now: LoanRequest = { ...asked, ...r };
    const api = requestsMock({ get: vi.fn(async () => now), refuse: vi.fn(async () => (now = { ...now, status: 'refused', decided_by_name: 'Test Officer 01' })) });
    mount(<LoanRequestBody requestId="r1" />, api, who);
    return api;
  };

  it('of a member goes to the usual application with the member', async () => {
    open({ members: [asMember] });
    await screen.findByRole('heading', { name: 'Test Borrower 01' });
    expect(href('Start the application')).toMatch(/\/staff\/lending\/applications\/new\?.*memberId=m1.*requestId=r1/);
    expect(screen.queryByRole('link', { name: 'Add as a member' })).toBeNull();
    expect(href('Call Test Borrower 01')).toBe('tel:+256700000001');
  });

  it('of somebody new goes to the member form first, with a way for a member on another number', async () => {
    open({});
    await screen.findByText('No member has this number.');
    expect(href('Add as a member')).toContain('/staff/lending/members/new?requestId=r1');
    expect(href('They are a member with another number')).toContain('/staff/lending/applications/new?requestId=r1');
  });

  it('of a number that members share asks who it is', async () => {
    open({ members: [asMember, { ...asMember, member_id: 'm2', member_no: 'M000002', full_name: 'Test Borrower 02' }] });
    expect(href(await screen.findByRole('link', { name: 'Test Borrower 02 (M000002)' }).then(() => 'Test Borrower 02 (M000002)'))).toContain('memberId=m2');
  });

  it('of a number that members share, none of them active, says what to do and opens each of them', async () => {
    open({ members: [{ ...asMember, status: 'exited' }, { ...asMember, member_id: 'm2', member_no: 'M000002', full_name: 'Test Borrower 02', status: 'blacklisted' }] });
    expect(await screen.findByText('More than one member has this number, and none of them is active. Make the right one active first to start an application.')).toBeTruthy();
    expect(screen.queryByText(/Choose who is asking/)).toBeNull();
    expect(href('Open Test Borrower 02 (M000002)')).toBe('/staff/lending/members/m2');
    expect(screen.queryByRole('link', { name: /Start the application|Add as a member/ })).toBeNull();
    expect(button('Refuse')).toBeTruthy();
  });

  it('that was changed says so and shows what it said before', async () => {
    open({ times_sent: 2, earlier: [{ sent_at: '2026-12-29T08:00:00Z', full_name: 'Test Borrower 07', amount_minor: 90_000, currency: 'UGX', purpose_category: 'other', purpose_text: 'A sewing machine', term_count: 6, term_unit: 'week' }] });
    const before = await screen.findByRole('region', { name: 'Changed since it was first sent' });
    for (const words of ['Test Borrower 07', '90,000', '6 weeks', 'A sewing machine', '29 Dec 2026']) expect(before.textContent).toContain(words);
  });

  it('whose first version is deleted by its age still reads right: it was changed, and each version has its own day', async () => {
    const at = (sent_at: string, amount_minor: number) => ({ sent_at, full_name: 'Test Borrower 07', amount_minor, currency: 'UGX', purpose_category: 'business', term_count: 6, term_unit: 'week' });
    open({ times_sent: 4, first_sent_at: '2026-09-20T08:00:00Z', earlier: [at('2026-12-10T08:00:00Z', 80_000), at('2026-12-29T08:00:00Z', 90_000)] });
    const before = await screen.findByRole('region', { name: 'Changed since it was first sent' });
    expect(within(before).getAllByRole('listitem').map((e) => /Sent on (\d+ \w+)/.exec(e.textContent ?? '')?.[1])).toEqual(['10 Dec', '29 Dec']);
    expect(document.body.textContent).not.toContain('20 Sep');
  });

  it('that was never changed says nothing of it', async () => {
    open({ earlier: [] });
    await screen.findByText('No member has this number.');
    expect(screen.queryByText(/Changed since/)).toBeNull();
  });

  it('of a member elsewhere, or who is not active, starts nothing here', async () => {
    open({ member_elsewhere: true });
    expect(await screen.findByText(/a member at another branch/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Start the application|Add as a member/ })).toBeNull();
    cleanup();
    open({ members: [{ ...asMember, status: 'exited' }] });
    expect(await screen.findByText(/who is not an active member/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Start the application|Add as a member/ })).toBeNull();
  });

  it('is refused after a second look, with the number blocked only when asked', async () => {
    const api = open({});
    await screen.findByText('No member has this number.');
    fireEvent.click(button('Refuse'));
    expect(api.refuse).not.toHaveBeenCalled();
    const panel = screen.getByRole('region', { name: 'Refuse this request?' });
    fireEvent.click(within(panel).getByRole('checkbox'));
    fireEvent.click(within(panel).getByRole('button', { name: 'Refuse' }));
    expect(await screen.findByText(/^Refused by Test Officer 01/)).toBeTruthy();
    expect(api.refuse).toHaveBeenCalledWith('r1', true);
  });

  it('that is taken shows its loan and no way to take it again', async () => {
    open({ status: 'taken', loan_id: 'l1', loan_no: 'LN000001', decided_by_name: 'Test Officer 02', members: [asMember] });
    expect(await screen.findByText(/^Taken as a loan application by Test Officer 02/)).toBeTruthy();
    expect(href('Open loan LN000001')).toBe('/staff/lending/loans/l1');
    expect(screen.queryByRole('button', { name: 'Refuse' })).toBeNull();
  });
});

describe('the usual forms, from a request', () => {
  const product = (unit: string) => ({ id: 'p1', code: 'TEST', name: 'Test loan', status: 'active', current_version: { id: 'v1', currency: 'UGX', term_unit: unit, min_term_count: 1, max_term_count: 12, min_principal_minor: 1000, max_principal_minor: 5_000_000 } });
  const applications = (unit: string) => ({
    products: vi.fn(async () => [product(unit)]), drafts: vi.fn(async () => []), create: vi.fn(async () => ({ id: 'l1', loan_no: 'LN000001', version: 1, status: 'draft', currency: 'UGX' })),
    submit: vi.fn(async () => ({ id: 'l1', status: 'submitted' })), setGuarantors: vi.fn(), setCollateral: vi.fn(),
  });
  const known = () => ({ ...createMembersMock().api, get: vi.fn(async () => member) });

  it('the application has the amount, purpose and time of the request, and carries the request when saved', async () => {
    const api = applications('month');
    const requests = requestsMock({ get: vi.fn(async () => ({ ...asked, members: [asMember] })) });
    mount(<NewApplicationBody memberId="m1" requestId="r1" />, requests, officer, api as unknown as ApplicationsApi, known());
    expect(((await screen.findByLabelText(/^Amount asked for/)) as HTMLInputElement).value).toBe('500,000');
    expect(screen.getByText(/asked online for/).textContent).toContain('UGX 500,000 over 3 months');
    await screen.findByRole('option', { name: 'Test loan (TEST)' });
    fireEvent.change(screen.getByLabelText(/^Loan product/), { target: { value: 'p1' } });
    expect((screen.getByLabelText(/^How long/) as HTMLInputElement).value).toBe('3');
    await waitFor(() => expect((button('Send for appraisal') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button('Send for appraisal'));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ loan_request_id: 'r1', member_id: 'm1', requested_principal_minor: 500_000, requested_term_count: 3, purpose_category: 'school_fees' })));
  });

  it('leaves the time to the person when the product counts in another unit', async () => {
    mount(<NewApplicationBody memberId="m1" requestId="r1" />, requestsMock(), officer, applications('week') as unknown as ApplicationsApi, known());
    await screen.findByRole('option', { name: 'Test loan (TEST)' });
    fireEvent.change(screen.getByLabelText(/^Loan product/), { target: { value: 'p1' } });
    expect((screen.getByLabelText(/^How long/) as HTMLInputElement).value).toBe('');
  });

  it('starts nothing from a request that is answered already', async () => {
    mount(<NewApplicationBody requestId="r1" />, requestsMock({ get: vi.fn(async () => ({ ...asked, status: 'taken' })) }), officer, applications('month') as unknown as ApplicationsApi);
    expect(await screen.findByText('This loan request is already answered.')).toBeTruthy();
    expect(screen.queryByLabelText(/^Amount asked for/)).toBeNull();
  });

  it('a new member starts with the name and number, and goes on to the application', async () => {
    const mock = createMembersMock();
    const go = mount(<MemberFromRequest requestId="r1" />, requestsMock(), officer, undefined, mock.api);
    expect(((await screen.findByLabelText(/^Full name/)) as HTMLInputElement).value).toBe('Test Borrower 01');
    expect((screen.getByLabelText(/^Phone number/) as HTMLInputElement).value).toBe('+256 700 000 001');
    fireEvent.change(screen.getByLabelText(/^Kind of ID/), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: /Save member/ }));
    await waitFor(() => expect(go).toHaveBeenCalledWith(expect.objectContaining({ to: '/staff/lending/applications/new', search: expect.objectContaining({ requestId: 'r1' }) })));
  });
});

describe('when it came', () => {
  it('is the time today and the day before that', () => {
    expect(sentShort('2027-01-01T08:00:00Z', '2027-01-01')).toBe('11:00');
    expect(sentShort('2026-12-30T08:00:00Z', '2026-12-31')).toBe('30 Dec');
    expect(sentShort('2026-12-30T08:00:00Z', '2027-01-01')).toBe('30 Dec 2026');
    expect(sentWords({ last_sent_at: '2027-01-01T08:00:00Z', times_sent: 3 }, '2027-01-01')).toBe('Sent 3 times, last today at 11:00');
  });
});
