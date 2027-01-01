// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Me } from '../../api/client';
import { LendingApiContext } from '../../api/lending-context';
import { createCollateralMock, createMembersMock } from '../../api/members-mock';
import { StaffContext } from './context';

// A checker must see what a collateral release is about before approving it (issues #280 and #289): the item, what it is worth and
// where it is now, the member and who collects it, not the identifier of the action. Other types keep their identifier. Fabricated
// item, member and collector.

const requests: Record<string, Approval> = {
  r1: { id: 'r1', action_type: 'collateral_release', subject_id: 'c1', payload: { collected_by: 'Test Collector 01', note: 'Loan paid in full' } as unknown as Approval['payload'] },
};

/** What the list of the branch in use holds. */
let listed: Approval[] = [];
/** The person's own requests that were closed. */
let closed: Approval[] = [];
const pendingAsked = vi.fn();
/** What the server answers to a decision. */
const decided = vi.fn();

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  api: { POST: (...args: unknown[]) => decided(...args) },
  listPendingApprovals: async () => { pendingAsked(); return { items: listed }; },
  listClosedApprovals: async () => ({ items: closed }),
  getApproval: async (id: string) => {
    const r = requests[id];
    if (!r) throw new Error('Not found.');
    return r;
  },
}));

const { Approvals, What } = await import('./approvals');

afterEach(cleanup);

const items = () =>
  createCollateralMock([
    { id: 'c1', member_id: 'm1', collateral_type: 'land_title', description: 'Test plot at Test Village', custody_status: 'in_custody', currency: 'UGX', estimated_value_minor: 25_000_000, version: 1 },
    { id: 'c2', collateral_type: 'vehicle', description: 'Test car', custody_status: 'in_custody', estimated_value_minor: 1_500_000, version: 1 },
  ]);

const show = (type: string, subject?: string, id?: string, me?: Partial<Me>) => {
  const node = (
    <LendingApiContext.Provider value={{ members: createMembersMock([{ id: 'm1', full_name: 'Test Borrower 01' }]).api, collateral: items().api }}>
      <What item={{ id, action_type: type, subject_id: subject }} />
    </LendingApiContext.Provider>
  );
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {me ? <StaffContext.Provider value={{ me: me as Me, branch: null }}>{node}</StaffContext.Provider> : node}
    </QueryClientProvider>,
  );
};

describe('the approvals inbox action column', () => {
  it('describes a collateral release by its item', async () => {
    show('collateral_release', 'c1');
    expect(await screen.findByText(/Test plot at Test Village/)).toBeTruthy();
    expect(document.body.textContent).toContain('Give collateral back');
    expect(document.body.textContent).toContain('UGX 25,000,000');
    expect(document.body.textContent).toContain('We hold it');
    expect(document.body.textContent).not.toContain('collateral_release');
  });
  it('names the member, who collects the item and the note (issue #289)', async () => {
    show('collateral_release', 'c1', 'r1');
    expect(await screen.findByText(/Member: Test Borrower 01\./)).toBeTruthy();
    expect(await screen.findByText(/Collected by Test Collector 01\./)).toBeTruthy();
    expect(document.body.textContent).toContain('Note: Loan paid in full');
  });
  it('says who collects it could not be loaded when the request cannot be read', async () => {
    show('collateral_release', 'c1', 'gone');
    expect(await screen.findByText(/Member: Test Borrower 01\./)).toBeTruthy();
    expect(await screen.findByText(/Who collects it could not be loaded\./)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Collected by');
  });
  it('shows an item with no currency in the business currency (issue #289)', async () => {
    show('collateral_release', 'c2', undefined, { tenant_currency: 'KES' });
    expect(await screen.findByText(/Test car/)).toBeTruthy();
    expect(document.body.textContent).toContain('KES 15,000.00');
    expect(document.body.textContent).not.toContain('UGX');
  });
  it('says so, and where to look, when the item cannot be loaded', async () => {
    show('collateral_release', 'missing');
    expect(await screen.findByText(/could not be loaded here/)).toBeTruthy();
  });
  it('names the other action types in words (issue #343)', () => {
    show('loan_disbursement');
    expect(document.body.textContent).toBe('Pay out a loan');
  });
  it('names the new retail approvals in words', () => {
    show('retail_sale_void');
    expect(document.body.textContent).toBe('Void a sale');
  });
  it('keeps the type of an action it does not know', () => {
    show('test_action');
    expect(document.body.textContent).toBe('test_action');
  });
});

describe('a request opened from the record it is about (issue #1811)', () => {
  const order = (id: string, over: Partial<Approval> = {}): Approval => ({ id, action_type: 'retail_purchase_order', subject_id: `po-${id}`, status: 'pending', can_decide: true, currency: 'UGX', amount_minor: 5_000_000, requested_by_name: `Test Buyer ${id}`, ...over });
  const open = (hash: string) => {
    window.history.replaceState(null, '', `/staff/approvals${hash}`);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: { permissions: ['core.approvals.read'] } as unknown as Me, branch: 'b1' }}><Approvals /></StaffContext.Provider>
      </QueryClientProvider>,
    );
  };
  const rows = () => [...document.querySelectorAll('tbody tr')].map((r) => /Test Buyer (\w+)/.exec(r.textContent ?? '')?.[1]);
  afterEach(() => { listed = []; delete requests.far; delete requests.done; window.history.replaceState(null, '', '/'); });

  it('stands on that request among the others', async () => {
    listed = [order('one'), order('two')];
    open('#approval-two');
    await waitFor(() => expect(document.activeElement?.id).toBe('approval-two'));
    expect(rows()).toEqual(['one', 'two']);
  });
  it('shows a request of another branch, or one past the first page, on top', async () => {
    listed = [order('one')];
    requests.far = order('far');
    open('#approval-far');
    await waitFor(() => expect(document.activeElement?.id).toBe('approval-far'));
    expect(rows()).toEqual(['far', 'one']);
  });
  it('shows nothing extra for a request that was answered meanwhile, or that this person may not see', async () => {
    requests.done = order('done', { status: 'rejected', can_decide: false });
    open('#approval-done');
    expect(await screen.findByText(/^Nothing waiting\./)).toBeTruthy();
    cleanup();
    open('#approval-hidden');
    expect(await screen.findByText(/^Nothing waiting\./)).toBeTruthy();
    expect(rows()).toEqual([]);
  });
});

const page = (me: Partial<Me> = { permissions: ['core.approvals.read'] }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <StaffContext.Provider value={{ me: me as Me, branch: 'b1' }}><Approvals /></StaffContext.Provider>
  </QueryClientProvider>,
);

describe('the person\'s own requests that were closed (issue #1835)', () => {
  const one = (over: Partial<Approval>): Approval => ({ id: 'x1', status: 'stale', currency: 'UGX', amount_minor: 120_000, decided_at: '2026-10-08T22:30:00Z', ...over });
  const region = () => screen.findByRole('region', { name: 'Your requests that were closed' });
  afterEach(() => { closed = []; pendingAsked.mockClear(); });

  // Each may be done already, so the page never says to ask for it again.
  it.each([
    ['an expense', 'retail_expense', 'Record an expense', 'This category or item is switched off.'],
    ['a cancelled order', 'retail_purchase_order', 'Send a purchase order', 'The order was cancelled.'],
    ['a receipt refunded already', 'unallocated_allocation', 'Use a held payment', 'This held payment was refunded already.'],
    ['a fee posted already', 'statement_fee', 'Record a provider fee', 'The fee of this payment was already posted from a different statement line.'],
  ])('says of %s what happened and nothing else', async (_, action_type, words, decision_note) => {
    closed = [one({ action_type, decision_note })];
    page();
    const said = await region();
    expect(said.textContent).toContain('These requests were not carried out.');
    expect(said.textContent).toContain(`${words}, UGX 120,000, 9 Oct 2026, 01:30. ${decision_note}`);
    expect(said.textContent).not.toMatch(/again/i);
  });
  it('is all that somebody without the approvals sees, and the queue is not asked for', async () => {
    closed = [one({ action_type: 'retail_expense', decision_note: 'This category or item is switched off.' })];
    page({ permissions: [] });
    await region();
    expect(pendingAsked).not.toHaveBeenCalled();
    expect(screen.queryByText(/Nothing waiting|Could not load/)).toBeNull();
    expect(document.querySelector('table')).toBeNull();
    cleanup();
    closed = [];
    page({ permissions: [] });
    expect(await screen.findByText(/^Nothing to show\./)).toBeTruthy();
  });
  it('leads to the order for whoever may open it', async () => {
    closed = [one({ action_type: 'retail_purchase_order', subject_id: 'po-1', decision_note: 'The order was cancelled.' })];
    const buyer = { permissions: ['retail.purchase.create'], module_capabilities: { retail: ['purchasing'] } } as unknown as Me;
    const root = createRootRoute({ component: () => <StaffContext.Provider value={{ me: buyer, branch: 'b1' }}><Approvals /></StaffContext.Provider> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
    expect((await screen.findByRole('link', { name: 'Open the order' })).getAttribute('href')).toBe('/staff/retail/purchase-orders/po-1');
    cleanup();
    page({ permissions: [] });
    await region();
    expect(screen.queryByText('Open the order')).toBeNull();
  });
  it('is not there when none was', async () => {
    page();
    expect(await screen.findByText(/^Nothing waiting\./)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Your requests that were closed' })).toBeNull();
  });
});

describe('a decision that finds the request over (issue #1835)', () => {
  const waiting: Approval = { id: 'd1', action_type: 'loan_write_off', status: 'pending', can_decide: true, currency: 'UGX', amount_minor: 120_000, requested_by_name: 'Test Officer 01' };
  const why = 'The loan changed after approval was asked for, so the request was not carried out.';
  const refusedWith = (code: string, detail: string) => decided.mockResolvedValue({ error: { code, detail } });
  afterEach(() => { listed = []; delete requests.d1; decided.mockReset(); });

  it('keeps the sentence and takes the note and both answers away', async () => {
    listed = [waiting];
    requests.d1 = { ...waiting, status: 'stale', can_decide: false };
    refusedWith('subject_changed', why);
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('alert')).textContent).toBe(why);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(screen.queryByLabelText('Note')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(why);
  });
  it('keeps them while the request still waits', async () => {
    listed = [waiting];
    requests.d1 = waiting;
    refusedWith('try_again', 'Nothing was changed; try again.');
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await screen.findByRole('alert');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  // Second review of #1840: the answer was lost on the way, or somebody else was faster. What the request says now is what is said.
  it.each([
    ['approved', 'This request is approved.'],
    ['rejected', 'This request is rejected.'],
    ['cancelled', 'This request is cancelled.'],
  ])('says that it is %s when the answer was lost, and never that it failed', async (status, words) => {
    listed = [waiting];
    requests.d1 = { ...waiting, status, can_decide: false };
    decided.mockRejectedValue(new TypeError('Failed to fetch'));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByText(words)).getAttribute('role')).toBe('status');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
  it('says it is not known when the request cannot be read either, and keeps the answers', async () => {
    listed = [waiting];
    decided.mockRejectedValue(new TypeError('Failed to fetch'));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No answer came back, so it is not known whether this went through. Open Approvals again to see it.');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });
  it('says that it was closed meanwhile, with the reason, when the answer was lost', async () => {
    listed = [waiting];
    requests.d1 = { ...waiting, status: 'stale', can_decide: false, decision_note: why };
    decided.mockRejectedValue(new TypeError('Failed to fetch'));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(why)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });
  // The server may still be at work on it, so a request that waits does not prove that the answer did not arrive.
  it('claims nothing when the answer was lost and the request still waits', async () => {
    listed = [waiting];
    requests.d1 = waiting;
    decided.mockRejectedValue(new TypeError('Failed to fetch'));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('No answer came back and this request still waits, so it is not known yet whether it went through. Wait a moment, then try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });
});
