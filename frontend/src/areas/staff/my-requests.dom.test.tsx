// @vitest-environment jsdom
import { MutationObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Me } from '../../api/client';
import type { Sale } from '../../api/retail';
import { mockMe } from '../../api/retail-mock';
import { StaffContext } from './context';
import { featuresFor } from './feature-search-state';
import { staffMenu } from './menu';

// Issue #1850: whoever sends something for approval and may not read the approvals sees their own requests that wait, cancels them and finds
// the page from the menu, the record and the sentence after sending. Fabricated data.

let mine: Approval[] = [];
let closed: Approval[] = [];
let closedLater: Promise<never> | null = null;
const queue = vi.fn();
const one = vi.fn();
const sent = vi.fn();

vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  api: { POST: (...args: unknown[]) => sent(...args) },
  listPendingApprovals: (...args: unknown[]) => queue(...args),
  getApproval: (...args: unknown[]) => one(...args),
  listMyApprovals: async () => ({ items: mine }),
  listClosedApprovals: async () => closedLater ?? { items: closed },
}));

const { Approvals } = await import('./approvals');
const { MyRequests } = await import('./my-requests');
const { SaleWaits, VoidSaleAction } = await import('./retail/sale-actions');
const { MoreForSale } = await import('./retail/sales');
const { ExpensesScreen } = await import('./retail/expenses');
const { WaitingForApproval } = await import('./retail/ui');

const permissions = (mockMe('sales').permissions ?? []).filter((p) => p !== 'core.approvals.read');
const seller = { ...mockMe('sales'), permissions, asks_approval: true } as Me;
const shop = seller.branches?.[0]?.id ?? '';
const fare: Approval = { id: 'w1', action_type: 'retail_expense', status: 'pending', branch_id: shop, can_cancel: true, can_decide: false, currency: 'UGX', amount_minor: 45_000, requested_at: '2026-12-31T10:00:00Z' };
const sale: Approval = { ...fare, id: 'w2', action_type: 'retail_sale_void', amount_minor: 90_000 };

function open(at: string, node = <Approvals />, me: Me = seller, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  window.history.replaceState(null, '', at);
  const root = createRootRoute({ component: () => <StaffContext.Provider value={{ me, branch: shop }}><Outlet /></StaffContext.Provider> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/staff/approvals', component: () => node }),
      createRoute({ getParentRoute: () => root, path: '/staff/my-requests', component: MyRequests }),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  render(
    <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>,
  );
  return router;
}

beforeEach(() => { mine = [sale, fare]; });
afterEach(() => {
  cleanup();
  closed = [];
  closedLater = null;
  for (const f of [queue, one, sent]) f.mockReset();
  window.history.replaceState(null, '', '/');
});

describe('My requests', () => {
  it('shows what waits with Cancel, and nothing to approve or refuse', async () => {
    open('/staff/my-requests');
    const rows = within(await screen.findByRole('region', { name: 'Waiting for approval' })).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('.request-what')?.textContent)).toEqual(['Delete a sale UGX 90,000', 'Record an expense UGX 45,000']);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel my request', 'Cancel my request']);
    expect(queue).not.toHaveBeenCalled();
    expect(one).not.toHaveBeenCalled();
  });
  it('shows under them what was closed and why', async () => {
    closed = [{ ...fare, id: 'c1', status: 'stale', decided_at: '2026-12-31T08:00:00Z', decision_note: 'This category or item is switched off.' }];
    open('/staff/my-requests');
    expect((await screen.findByRole('region', { name: 'Your requests that were closed' })).textContent).toContain('This category or item is switched off.');
  });
  it('says so when there is none', async () => {
    mine = [];
    open('/staff/my-requests');
    expect(await screen.findByText(/^Nothing waiting\./)).toBeTruthy();
  });
  it('says nothing waits only once the closed ones are read too (issue #1877)', async () => {
    mine = [];
    closedLater = new Promise<never>(() => {});
    open('/staff/my-requests');
    await waitFor(() => expect(screen.queryByText('Loading your requests')).toBeNull());
    expect(screen.queryByText(/^Nothing waiting\./)).toBeNull();
  });
  it('is where Approvals leads whoever may not read them, to the same request', async () => {
    const router = open('/staff/approvals#approval-w1');
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/my-requests'));
    expect(router.state.location.hash).toBe('approval-w1');
    expect(queue).not.toHaveBeenCalled();
  });
});

describe('cancelling one\'s own request', () => {
  const press = async () => {
    mine = [fare];
    open('/staff/my-requests');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel my request' }));
  };
  it('takes it off the list', async () => {
    sent.mockImplementation(async () => { mine = []; return {}; });
    await press();
    expect(await screen.findByText(/^Nothing waiting\./)).toBeTruthy();
    expect(sent).toHaveBeenCalledWith('/api/v1/approvals/{approval_id}/cancel', { params: { path: { approval_id: 'w1' } } });
  });
  it('reads again the sale it was about, not only the approvals (issue #1877)', async () => {
    sent.mockImplementation(async () => { mine = []; return {}; });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['retail', 'sale', 's1'], { id: 's1' });
    mine = [fare];
    open('/staff/my-requests', undefined, seller, client);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel my request' }));
    await waitFor(() => expect(client.getQueryState(['retail', 'sale', 's1'])?.isInvalidated).toBe(true));
  });
  it('says that the approval came first, and offers it no more', async () => {
    const first = 'This request was approved before you cancelled it, so it was not cancelled.';
    sent.mockImplementation(async () => { mine = []; return { error: { code: 'invalid_status_transition', detail: first } }; });
    await press();
    expect((await screen.findByRole('alert')).textContent).toBe(first);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel my request' })).toBeNull());
    expect(document.body.textContent).not.toContain('It is carried out once');
    expect(one).not.toHaveBeenCalled();
  });
  it.each([
    [true, 'No answer came back and this request still waits, so it is not known yet whether it was cancelled. Wait a moment, then try again.'],
    [false, 'This request no longer waits.'],
  ])('reads it back when the answer was lost (still waiting: %s)', async (waits, words) => {
    sent.mockImplementation(async () => { if (!waits) mine = []; throw new TypeError('Failed to fetch'); });
    await press();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel my request' }) !== null).toBe(waits);
  });
});

describe('the ways to My requests', () => {
  const entry = (me: Me) => staffMenu(me, { sells: true }).flatMap((g) => g.links).filter((l) => l.to === '/staff/my-requests' || l.to === '/staff/approvals').map((l) => l.label);
  it('has an entry only for somebody who sends things for approval and has no Approvals', () => {
    expect(entry(seller)).toEqual(['My requests']);
    expect(entry({ ...seller, asks_approval: false })).toEqual([]);
    expect(entry({ ...seller, permissions: [...permissions, 'core.approvals.read'] })).toEqual(['Approvals']);
    expect(featuresFor(seller, { sells: true }).some((f) => f.to === '/staff/my-requests')).toBe(true);
  });
  it('comes into the menu as soon as a first request is sent, not at the next start (issue #1877)', async () => {
    const { followApprovalAsks } = await import('../../api/client');
    const client = new QueryClient();
    client.setQueryData(['me', 'k'], { ...seller, asks_approval: false });
    followApprovalAsks(client);
    await new MutationObserver(client, { mutationFn: async () => ({ id: 'e1' }) }).mutate();
    expect(client.getQueryState(['me', 'k'])?.isInvalidated).toBe(false);
    await new MutationObserver(client, { mutationFn: async () => ({ executed: true, outcome: { executed: true } }) }).mutate();
    expect(client.getQueryState(['me', 'k'])?.isInvalidated).toBe(false);
    // A shop's answer, a savings or investment answer, and a loan's, which wraps it.
    for (const sent of [{ executed: false, approval_id: 'w9' }, { executed: false, approval_request_id: 'w9' }, { executed: false, outcome: { approval_request_id: 'w9' } }]) {
      client.setQueryData(['me', 'k'], { ...seller, asks_approval: false });
      expect(client.getQueryState(['me', 'k'])?.isInvalidated).toBe(false);
      await new MutationObserver(client, { mutationFn: async (): Promise<unknown> => sent }).mutate();
      expect(client.getQueryState(['me', 'k'])?.isInvalidated, JSON.stringify(sent)).toBe(true);
    }
  });
  it('is what the sentence after sending opens, at that request', async () => {
    open('/staff/approvals', <WaitingForApproval what="The expense is not in the cash book yet." see="w1" />);
    expect((await screen.findByRole('link', { name: 'See it, or cancel it, on My requests' })).getAttribute('href')).toBe('/staff/my-requests#approval-w1');
    cleanup();
    open('/staff/approvals', <WaitingForApproval what="The expense is not in the cash book yet." see="w1" />, { ...seller, permissions: [...permissions, 'core.approvals.read'] });
    expect((await screen.findByRole('link', { name: 'See it, or cancel it, on Approvals' })).getAttribute('href')).toBe('/staff/approvals#approval-w1');
  });
});

describe('the record says that it waits', () => {
  const allowed = (p: string) => ({ ...seller, permissions: [...permissions, p], permission_scopes: { ...seller.permission_scopes, [p]: { all_branches: true, branch_ids: [] } } }) as Me;
  const sold = (may_cancel: boolean) => ({ id: 's1', status: 'completed', payment_method: 'cash', branch_id: shop, waiting: [{ approval_id: 'w2', action_type: 'retail_sale_void', may_cancel }] }) as Sale;
  it('on the sale, to everybody, and leads whoever asked to their request', async () => {
    open('/staff/approvals', <SaleWaits sale={sold(true)} />);
    const note = await screen.findByTestId('approval-waiting');
    expect(note.textContent).toContain('Waits for approval. You asked to delete this sale.');
    expect(within(note).getByRole('link').getAttribute('href')).toBe('/staff/my-requests#approval-w2');
    cleanup();
    open('/staff/approvals', <SaleWaits sale={sold(false)} />);
    const other = await screen.findByTestId('approval-waiting');
    expect(other.textContent).toContain('Somebody asked to delete this sale.');
    expect(within(other).queryByRole('link')).toBeNull();
  });
  it('and the sale is not offered to be deleted twice', async () => {
    open('/staff/approvals', <VoidSaleAction sale={sold(true)} />, allowed('retail.sale.void'));
    expect(await screen.findByText('Deleting this sale waits for approval.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete this sale' })).toBeNull();
  });
  it('and Return goods and Write off are not offered while one of them waits (issue #1877)', async () => {
    const both = { ...allowed('retail.sale.return'), module_capabilities: { ...seller.module_capabilities, retail: ['returns'] } } as Me;
    const may = { ...both, permissions: [...(both.permissions ?? []), 'retail.credit.write_off'], permission_scopes: { ...both.permission_scopes, 'retail.credit.write_off': { all_branches: true, branch_ids: [] } } } as Me;
    const owing = (waiting: Sale['waiting']) => ({ id: 's2', status: 'completed', payment_method: 'credit', branch_id: shop, total_minor: 80_000, paid_minor: 0, balance_minor: 80_000, waiting }) as Sale;
    open('/staff/approvals', <MoreForSale sale={owing([])} />, may);
    expect(await screen.findByText('Return goods')).toBeTruthy();
    expect(screen.getByText('Write off the debt')).toBeTruthy();
    cleanup();
    open('/staff/approvals', <><p>The sale</p><MoreForSale sale={owing([{ approval_id: 'w5', action_type: 'retail_sale_return', may_cancel: true }, { approval_id: 'w6', action_type: 'retail_sale_write_off', may_cancel: true }])} /></>, may);
    expect(await screen.findByText('The sale')).toBeTruthy();
    expect(screen.queryByText('Return goods')).toBeNull();
    expect(screen.queryByText('Write off the debt')).toBeNull();
  });
  it('on Expenses, the person\'s own of this shop', async () => {
    mine = [sale, fare, { ...fare, id: 'w3', branch_id: 'another-shop' }];
    open('/staff/approvals', <ExpensesScreen />, allowed('retail.expense.record'));
    const note = await screen.findByTestId('approval-waiting');
    expect(note.textContent).toContain('An expense of yours waits for approval. UGX 45,000 is not in the cash book yet.');
    expect(within(note).getByRole('link').getAttribute('href')).toBe('/staff/my-requests#approval-w1');
    cleanup();
    mine = [fare, { ...fare, id: 'w4', amount_minor: 5_000 }];
    open('/staff/approvals', <ExpensesScreen />, allowed('retail.expense.record'));
    expect((await screen.findByTestId('approval-waiting')).textContent).toContain('2 expenses of yours wait for approval. UGX 50,000 together is not in the cash book yet.');
  });
});
