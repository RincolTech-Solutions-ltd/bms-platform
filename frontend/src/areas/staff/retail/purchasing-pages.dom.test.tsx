// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import { retail, type PurchaseOrder } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { GoodsReceiptPage } from './goods-received';
import { ReceiveAgainstOrderPage } from './goods-receive';
import { PurchaseOrderPage } from './purchase-order';
import { PurchaseOrdersPage } from './purchase-orders';
import { PurchaseOrderEditPage, PurchaseOrderNewPage } from './purchase-order-form';
import { SupplierBillNewPage } from './supplier-bill-new';
import { SupplierPaymentNewPage } from './supplier-payment-new';
import { pickItem } from '../../../test-utils/item-picker';

// The purchasing pages end to end on the fabricated in-memory API (issue #198): the real pages, their queries, drafts and
// buttons, against the mock that follows the server's rules in small. Each test mounts one page on a small router that has the
// page's own route id, so the page finds its address parameters. Fabricated suppliers, items and amounts.

const BRANCH = mockMe('admin').branches?.[0]?.id ?? '';
const SUPPLIER = 's0000000-0000-4000-8000-000000000001';
// The administrator of the server's matrix also approves large orders, on Approvals.
const APPROVER = ['retail.purchase.approve', 'core.approvals.read'];
const ADMIN = { ...mockMe('admin'), permissions: [...(mockMe('admin').permissions ?? []), ...APPROVER], permission_scopes: { ...mockMe('admin').permission_scopes, ...Object.fromEntries(APPROVER.map((p) => [p, { all_branches: true, branch_ids: [] }])) }, module_capabilities: { retail: ['purchasing'] } };

afterEach(cleanup);

beforeEach(async () => {
  sessionStorage.clear();
  // The pages talk to `retail`; here it is the in-memory API, with purchasing switched on.
  Object.assign(retail, createMockRetail());
  const read = await retail.capabilities();
  await retail.changeCapabilities({ purchasing: true }, read.version);
});

const NAV_TARGETS = ['/purchase-orders/$orderId', '/goods-received/$receiptId', '/supplier-bills/$billId', '/supplier-payments/$paymentId'];

function mount(path: string, Page: () => JSX.Element, url: string, me: Me = ADMIN) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: BRANCH }}>
          <Outlet />
        </StaffContext.Provider>
      </QueryClientProvider>
    ),
  });
  const staff = createRoute({ getParentRoute: () => root, path: '/staff' });
  const retailRoute = createRoute({ getParentRoute: () => staff, path: '/retail' });
  const page = createRoute({ getParentRoute: () => retailRoute, path, component: Page });
  // Where a saved form goes next: a stub, so the navigation resolves.
  const stubs = NAV_TARGETS.filter((t) => t !== path).map((t) => createRoute({ getParentRoute: () => retailRoute, path: t, component: () => <p>Opened {t}</p> }));
  const router = createRouter({
    routeTree: root.addChildren([staff.addChildren([retailRoute.addChildren([page, ...stubs])])]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  return { router, client, ...render(<RouterProvider router={router} />) };
}

const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** A button by its words; the main one may carry the amount after them (issue #1506). */
const said = (name: string | RegExp) => (typeof name === 'string' ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( UGX .*)?$`) : name);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name: said(name) }));
const wait = { timeout: 4000 };

async function bulbId(): Promise<string> {
  return (await retail.listProducts({ query: 'P003' }))[0]?.id ?? '';
}

async function sentOrder(qty = '10', cost = 3500) {
  const draft = await retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty, cost_minor: cost }] }, `k-${Math.random()}`);
  const sent = await retail.sendPurchaseOrder(draft.id ?? '', `k-${Math.random()}`);
  return sent.order!;
}

describe('the purchase order pages', () => {
  it('saves a new order as a draft from the items found, the supplier and the quantities', async () => {
    const { router } = mount('/purchase-orders/new', PurchaseOrderNewPage, '/staff/retail/purchase-orders/new');
    await pickItem('LED bulb 9W screw');
    await screen.findByRole('option', { name: 'Test Supplier 01' }, wait);
    type('Supplier', SUPPLIER);
    type(/How many LED bulb 9W screw/, '10');
    expect(screen.getByTestId('order-total').textContent).toContain('UGX 35,000');
    click('Save draft order UGX 35,000');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/\/staff\/retail\/purchase-orders\/[^/]+$/), wait);
    const saved = (await retail.listPurchaseOrders({})).items ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ status: 'draft', total_minor: 35000, supplier_id: SUPPLIER });
  });

  it('changes a draft under its version and shows the new total on the order', async () => {
    const draft = await retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '10', cost_minor: 3500 }] }, 'k-edit');
    mount('/purchase-orders/$orderId/edit', PurchaseOrderEditPage, `/staff/retail/purchase-orders/${draft.id}/edit`);
    const qty = (await screen.findByLabelText(/How many LED bulb 9W screw/, undefined, wait)) as HTMLInputElement;
    expect(qty.value).toBe('10');
    fireEvent.change(qty, { target: { value: '12' } });
    click('Save changes UGX 42,000');
    await waitFor(async () => expect((await retail.getPurchaseOrder(draft.id ?? '')).total_minor).toBe(42000), wait);
    expect((await retail.getPurchaseOrder(draft.id ?? '')).version).toBe(2);
  });

  it('keeps unsaved edits when someone else changed the order and a refresh brings the new version', async () => {
    const draft = await retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '10', cost_minor: 3500 }] }, 'k-keep');
    const { client } = mount('/purchase-orders/$orderId/edit', PurchaseOrderEditPage, `/staff/retail/purchase-orders/${draft.id}/edit`);
    const qty = (await screen.findByLabelText(/How many LED bulb 9W screw/, undefined, wait)) as HTMLInputElement;
    fireEvent.change(qty, { target: { value: '12' } });
    // A colleague saves the same order, then the buyer taps Refresh (the header button refetches the active queries).
    await retail.updatePurchaseOrder(draft.id ?? '', draft.version ?? 1, { supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '20', cost_minor: 3500 }] });
    await client.refetchQueries({ type: 'active' });
    expect((await screen.findByRole('alert', undefined, wait)).textContent).toMatch(/Someone else changed this order/);
    expect((screen.getByLabelText(/How many LED bulb 9W screw/) as HTMLInputElement).value).toBe('12');
    click(/Discard my changes/);
    await waitFor(() => expect((screen.getByLabelText(/How many LED bulb 9W screw/) as HTMLInputElement).value).toBe('20'), wait);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a save made over a version the buyer never read, and leaves the colleague\'s lines in place', async () => {
    const draft = await retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '10', cost_minor: 3500 }] }, 'k-stale');
    const { client } = mount('/purchase-orders/$orderId/edit', PurchaseOrderEditPage, `/staff/retail/purchase-orders/${draft.id}/edit`);
    fireEvent.change((await screen.findByLabelText(/How many LED bulb 9W screw/, undefined, wait)) as HTMLInputElement, { target: { value: '12' } });
    await retail.updatePurchaseOrder(draft.id ?? '', draft.version ?? 1, { supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '20', cost_minor: 3500 }] });
    await client.refetchQueries({ type: 'active' });
    await screen.findByText(/Someone else changed this order/, undefined, wait);
    click('Save changes');
    await waitFor(() => expect(screen.getAllByRole('alert').some((a) => /changed by someone else/i.test(a.textContent ?? ''))).toBe(true), wait);
    const saved = await retail.getPurchaseOrder(draft.id ?? '');
    expect(saved.version).toBe(2);
    expect(Number(saved.lines?.[0]?.qty)).toBe(20);
  });

  it('sends an order and then offers to receive goods against it', async () => {
    const draft = await retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '10', cost_minor: 3500 }] }, 'k-send');
    mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${draft.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the supplier' }, wait));
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => /Sent .* You can now receive goods against it/.test(s.textContent ?? ''))).toBe(true), wait);
    expect(await screen.findByRole('link', { name: 'Receive goods' }, wait)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send to the supplier' })).toBeNull();
    // Said once (issue #1795): the dark message alone, in a place that is read out, and the page itself says Sent.
    const said = screen.getAllByText(/You can now receive goods against it/);
    expect(said).toHaveLength(1);
    expect(said[0]?.closest('.toast')).toBeTruthy();
    expect(screen.getByText('Sent', { exact: true })).toBeTruthy();
  });

  /** A large draft: at or above the amount that needs a second person. */
  const largeDraft = async (key: string) => retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '1000', cost_minor: 5_000_000 }] }, key);
  const note = () => screen.getByTestId('approval-waiting');
  const send = () => screen.queryByRole('button', { name: 'Send to the supplier' });

  it('says a large order just sent waits for approval, and keeps it a draft', async () => {
    const draft = await largeDraft('k-big');
    mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${draft.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the supplier' }, wait));
    expect((await screen.findByTestId('approval-waiting', undefined, wait)).textContent).toContain('Nothing changes until another administrator approves it.');
    expect(note().getAttribute('role')).toBe('status');
    // The words stand at the top of the page and Send at the bottom, so a short message says at once that the press worked.
    expect(document.querySelector('.toast')?.textContent).toContain('Sent for approval');
    expect((await retail.getPurchaseOrder(draft.id ?? '')).status).toBe('draft');
    expect(send()).toBeNull();
    expect(screen.queryByRole('link', { name: 'Receive goods' })).toBeNull();
  });

  /** A large order that waits, opened afresh by this person: nothing was pressed on this page. */
  async function waitingOrder(key: string, as: Partial<PurchaseOrder> = {}, me: Me = ADMIN) {
    const draft = await largeDraft(key);
    await retail.sendPurchaseOrder(draft.id ?? '', `${key}-send`);
    const read = retail.getPurchaseOrder;
    // beforeEach puts the real read back.
    retail.getPurchaseOrder = async (id) => { const o = await read(id); return o.pending_approval_id ? { ...o, ...as } : o; };
    const page = mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${draft.id}`, me);
    await screen.findByTestId('approval-waiting', undefined, wait);
    return { id: draft.id ?? '', ...page };
  }
  const refused = (id: string) => { const read = retail.getPurchaseOrder; retail.getPurchaseOrder = async () => { const { pending_approval_id: _, may_approve: _a, may_withdraw: _w, ...o } = await read(id); return o; }; };

  it('says that an order waits after the page is opened again, with no Send (issue #1811)', async () => {
    await waitingOrder('k-again');
    expect(screen.getByText('Waits for approval', { exact: true })).toBeTruthy();
    expect(screen.queryByText('Draft', { exact: true })).toBeNull();
    expect(send()).toBeNull();
    // Whoever asked may take it back on Approvals.
    const see = screen.getByRole('link', { name: 'See it, or cancel it, on Approvals' });
    expect(see.getAttribute('href')).toMatch(/^\/staff\/approvals#approval-/);
  });

  it('says to somebody who may not approve who does, and leads them nowhere (issue #1811)', async () => {
    const clerk = { ...ADMIN, permissions: (ADMIN.permissions ?? []).filter((p) => p !== 'retail.purchase.approve' && p !== 'core.approvals.read') };
    await waitingOrder('k-clerk', { may_withdraw: false }, clerk);
    expect(note().textContent).toContain('Nothing changes until an administrator approves it.');
    expect(document.querySelector('a[href^="/staff/approvals"]')).toBeNull();
    expect(send()).toBeNull();
  });

  it('gives whoever may approve it one tap to that request (issue #1811)', async () => {
    const { id } = await waitingOrder('k-approver', { may_approve: true, may_withdraw: false });
    const { pending_approval_id } = await retail.getPurchaseOrder(id);
    const open = screen.getByRole('link', { name: 'Approve or reject' });
    expect(open.getAttribute('href')).toBe(`/staff/approvals#approval-${pending_approval_id}`);
    expect(open.closest('.action-bar')).toBeTruthy();
    expect(note().textContent).toContain('You can approve it.');
  });

  it('gives that one tap also to an approver who makes orders for another shop only (issue #1811)', async () => {
    const elsewhere = { ...ADMIN, permission_scopes: { ...ADMIN.permission_scopes, 'retail.purchase.create': { all_branches: false, branch_ids: ['another-shop'] } } };
    await waitingOrder('k-elsewhere', { may_approve: true, may_withdraw: false }, elsewhere);
    expect(screen.getAllByRole('link', { name: 'Approve or reject' })).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Change this order' })).toBeNull();
  });

  it('promises no approval where nobody else can give it, and says what can be done (issue #1811)', async () => {
    const boss = { ...ADMIN, permissions: [...(ADMIN.permissions ?? []), 'core.settings.manage'] };
    await waitingOrder('k-alone', { approver_available: false }, boss);
    expect(note().textContent).toContain('Nobody else can approve it now. Add a second administrator. Or switch this approval off in Approval rules, cancel this request and send the order again.');
    expect(note().textContent).not.toContain('Nothing changes until');
    expect(screen.getByRole('link', { name: 'Approval rules' }).getAttribute('href')).toBe('/staff/setup/approvals');
    expect(screen.queryByRole('link', { name: 'Add a second administrator' })).toBeNull();
    cleanup();
    // Whoever may manage staff gets there with one tap (issue #1835).
    await waitingOrder('k-alone-staff', { approver_available: false }, { ...boss, permissions: [...boss.permissions, 'core.users.manage'] });
    expect(screen.getByRole('link', { name: 'Add a second administrator' }).getAttribute('href')).toBe('/staff/users');
    cleanup();
    const clerk = { ...ADMIN, permissions: (ADMIN.permissions ?? []).filter((x) => x !== 'core.settings.manage') };
    await waitingOrder('k-alone-clerk', { approver_available: false }, clerk);
    expect(note().textContent).toContain('Ask an administrator to add a second one, or to switch this approval off in Approval rules.');
    expect(screen.queryByRole('link', { name: 'Approval rules' })).toBeNull();
  });

  it('drops the note and gives Send back when the request is refused while the page is open (issue #1811)', async () => {
    const { id, client } = await waitingOrder('k-refused');
    refused(id);
    void client.invalidateQueries();
    expect(await screen.findByRole('button', { name: 'Send to the supplier' }, wait)).toBeTruthy();
    expect(screen.queryByTestId('approval-waiting')).toBeNull();
    expect(screen.getByText('Draft', { exact: true })).toBeTruthy();
  });

  it('explains a second Send beside the button, and says that the order waits (issue #1811)', async () => {
    const draft = await largeDraft('k-second');
    const { client } = mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${draft.id}`);
    const button = await screen.findByRole('button', { name: 'Send to the supplier' }, wait);
    // A colleague sends it while this page is open.
    await retail.sendPurchaseOrder(draft.id ?? '', 'k-second-colleague');
    fireEvent.click(button);
    const said = await screen.findByRole('alert', undefined, wait);
    expect(said.textContent).toBe('This order already waits for approval, so it was not sent again.');
    // Where the button stood: the first thing of the actions after the links, and in the focus.
    expect(said.closest('[data-tour="order-actions"]')).toBeTruthy();
    expect(document.activeElement).toBe(said);
    await screen.findByTestId('approval-waiting', undefined, wait);
    expect(send()).toBeNull();
    // Refused later: the words go with the note.
    refused(draft.id ?? '');
    void client.invalidateQueries();
    expect(await screen.findByRole('button', { name: 'Send to the supplier' }, wait)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('no longer says it waits once it is cancelled (issue #1795)', async () => {
    await waitingOrder('k-big-cancel');
    click('Cancel this order');
    type(/Why is it cancelled/, 'Ordered twice');
    click('Cancel the order');
    expect(await screen.findByText('Cancelled', { exact: true }, wait)).toBeTruthy();
    expect(screen.queryByTestId('approval-waiting')).toBeNull();
  });

  it('no longer says it waits once the second person approved it (issue #1795)', async () => {
    const { id, client } = await waitingOrder('k-big-approved');
    const now = await retail.getPurchaseOrder(id);
    retail.getPurchaseOrder = async () => ({ ...now, status: 'sent', pending_approval_id: undefined });
    void client.invalidateQueries();
    expect(await screen.findByRole('link', { name: 'Receive goods' }, wait)).toBeTruthy();
    expect(screen.queryByTestId('approval-waiting')).toBeNull();
  });

  /** A large order that was refused, as it is read after that. */
  async function refusedOrder(key: string, me: Me = ADMIN) {
    const draft = await largeDraft(key);
    const read = retail.getPurchaseOrder;
    retail.getPurchaseOrder = async (id) => { const o = await read(id); return o.status === 'draft' && !o.pending_approval_id ? { ...o, refused: { by_name: 'Test Admin 01', at: '2026-10-08T22:30:00Z', note: 'Too many this month' } } : o; };
    mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${draft.id}`, me);
    await screen.findByTestId('purchase-order', undefined, wait);
  }

  it('says on a refused order by whom and why, where Send is, until it is sent again (issue #1835)', async () => {
    await refusedOrder('k-said-no');
    const said = screen.getByTestId('order-refused');
    expect(said.textContent).toMatch(/^This order was not approved\. Test Admin 01 refused it on 9 Oct 2026, 01:30: Too many this month$/);
    expect(said.closest('[data-tour="order-actions"]')).toBeTruthy();
    expect(send()).toBeTruthy();
    fireEvent.click(send() as HTMLElement);
    await screen.findByTestId('approval-waiting', undefined, wait);
    expect(screen.queryByTestId('order-refused')).toBeNull();
  });

  it('tells whoever asked why the request was closed, where Send is, until it is sent again (issue #1835)', async () => {
    const draft = await largeDraft('k-closed');
    const read = retail.getPurchaseOrder;
    const request_closed = { at: '2026-10-08T22:30:00Z', note: 'The order was changed after it was sent for approval.' };
    retail.getPurchaseOrder = async (id) => { const o = await read(id); return o.status === 'draft' && !o.pending_approval_id ? { ...o, request_closed } : o; };
    mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${draft.id}`);
    const said = await screen.findByTestId('order-request-closed', undefined, wait);
    expect(said.textContent).toBe('This order was not sent. Your request for approval was closed on 9 Oct 2026, 01:30. The order was changed after it was sent for approval.');
    fireEvent.click(send() as HTMLElement);
    await screen.findByTestId('approval-waiting', undefined, wait);
    expect(screen.queryByTestId('order-request-closed')).toBeNull();
  });

  it('says it once to somebody who may read the order and not send it (issue #1835)', async () => {
    await refusedOrder('k-said-no-reader', { ...ADMIN, permission_scopes: { ...ADMIN.permission_scopes, 'retail.purchase.create': { all_branches: false, branch_ids: ['another-shop'] } } });
    expect(screen.getAllByTestId('order-refused')).toHaveLength(1);
    expect(send()).toBeNull();
  });

  it('filters on the orders that wait, which Draft leaves out (issue #1835)', async () => {
    const draft = await largeDraft('k-state');
    await retail.sendPurchaseOrder(draft.id ?? '', 'k-state-send');
    mount('/purchase-orders', PurchaseOrdersPage, '/staff/retail/purchase-orders');
    const row = () => screen.queryByTestId(`order-${draft.order_no}`);
    await waitFor(() => expect(row()).toBeTruthy(), wait);
    click('Draft');
    await waitFor(() => expect(row()).toBeNull(), wait);
    click('Waits for approval');
    await waitFor(() => expect(row()).toBeTruthy(), wait);
  });

  it('says on the list which orders wait (issue #1811)', async () => {
    const draft = await largeDraft('k-list');
    await retail.sendPurchaseOrder(draft.id ?? '', 'k-list-send');
    mount('/purchase-orders', PurchaseOrdersPage, '/staff/retail/purchase-orders');
    expect(await screen.findByText('Waits for approval', undefined, wait)).toBeTruthy();
  });

  it('cancels with a reason', async () => {
    const order = await sentOrder();
    mount('/purchase-orders/$orderId', PurchaseOrderPage, `/staff/retail/purchase-orders/${order.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel this order' }, wait));
    expect((screen.getByRole('button', { name: 'Cancel the order' }) as HTMLButtonElement).disabled).toBe(true);
    type(/Why is it cancelled/, 'Ordered twice');
    click('Cancel the order');
    await waitFor(async () => expect((await retail.getPurchaseOrder(order.id ?? '')).status).toBe('cancelled'), wait);
  });
});

describe('the receive page', () => {
  it('fills what is still to come, shows the server\'s over-receipt refusal in plain words, and then saves the real quantity', async () => {
    const order = await sentOrder('10');
    const { router } = mount('/purchase-orders/$orderId/receive', ReceiveAgainstOrderPage, `/staff/retail/purchase-orders/${order.id}/receive`);
    const qty = (await screen.findByLabelText(/Received of LED bulb 9W screw/, undefined, wait)) as HTMLInputElement;
    expect(qty.value).toBe('10');
    fireEvent.change(qty, { target: { value: '99' } });
    click('Save goods received');
    expect((await screen.findAllByRole('alert', undefined, wait)).map((a) => a.textContent).join(' ')).toMatch(/more is being received than was ordered/i);
    fireEvent.change(qty, { target: { value: '6' } });
    click('Save goods received UGX 21,000');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/\/goods-received\/[^/]+$/), wait);
    expect((await retail.getPurchaseOrder(order.id ?? '')).status).toBe('partly_received');
    const receipts = (await retail.listGoodsReceipts({})).items ?? [];
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ total_minor: 21000, order_no: order.order_no });
  });
});

describe('a delivery', () => {
  it('cannot be voided once it is on a supplier invoice, and says so in plain words', async () => {
    const order = await sentOrder('10');
    const receipt = await retail.createGoodsReceipt({ order_id: order.id, branch_id: BRANCH, lines: [{ order_line_id: order.lines?.[0]?.id, qty: '10' }] }, 'k-receipt');
    await retail.createSupplierBill({ supplier_id: SUPPLIER, supplier_ref: 'INV-1', bill_date: '2026-10-12', due_date: '2026-11-11', total_minor: 35000, lines: [{ receipt_line_id: receipt.lines?.[0]?.id ?? '', qty: '10', unit_price_minor: 3500 }] }, 'k-bill');
    mount('/goods-received/$receiptId', GoodsReceiptPage, `/staff/retail/goods-received/${receipt.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Void this delivery' }, wait));
    type(/Why is it voided/, 'Wrong delivery');
    click('Void the delivery');
    expect((await screen.findByRole('alert', undefined, wait)).textContent).toMatch(/already on a supplier invoice/i);
    expect((await retail.getGoodsReceipt(receipt.id ?? '')).status).toBe('posted');
  });

  it('is voided when nothing stands in the way', async () => {
    const receipt = await retail.createGoodsReceipt({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulbId(), qty: '2', cost_minor: 3500 }] }, 'k-blind');
    mount('/goods-received/$receiptId', GoodsReceiptPage, `/staff/retail/goods-received/${receipt.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Void this delivery' }, wait));
    type(/Why is it voided/, 'Wrong delivery');
    click('Void the delivery');
    await waitFor(async () => expect((await retail.getGoodsReceipt(receipt.id ?? '')).status).toBe('voided'), wait);
  });
});

describe('the supplier invoice page', () => {
  it('checks the invoice against the goods received, asks why it differs, and saves it', async () => {
    const order = await sentOrder('10');
    await retail.createGoodsReceipt({ order_id: order.id, branch_id: BRANCH, lines: [{ order_line_id: order.lines?.[0]?.id, qty: '10' }] }, 'k-receipt');
    const { router } = mount('/supplier-bills/new', SupplierBillNewPage, '/staff/retail/supplier-bills/new');
    await screen.findByRole('option', { name: 'Test Supplier 01' }, wait);
    type('Supplier', SUPPLIER);
    fireEvent.click(await screen.findByLabelText(/Bill LED bulb 9W screw/, undefined, wait));
    type('Supplier\'s invoice number', 'INV-77');
    type('Due on', '2026-11-11');
    type('Invoice total, as printed', '36000');
    type(/Supplier's price for one piece/, '3600');
    // The check repeats after a short pause and shows the three figures.
    const panel = await screen.findByTestId('bill-match', undefined, wait);
    await waitFor(() => expect(panel.textContent).toContain('UGX 36,000'), wait);
    expect(panel.textContent).toContain('UGX 35,000');
    expect(await screen.findByTestId('bill-reason-required', undefined, wait)).toBeTruthy();
    expect((screen.getByRole('button', { name: /^Save supplier invoice/ }) as HTMLButtonElement).getAttribute('data-not-ready')).toBe('true');
    type(/Why does the invoice differ/, 'Price rose');
    await waitFor(() => expect((screen.getByRole('button', { name: /^Save supplier invoice/ }) as HTMLButtonElement).getAttribute('data-not-ready')).toBeNull(), wait);
    click('Save supplier invoice UGX 36,000');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/\/supplier-bills\/[^/]+$/), wait);
    const bills = (await retail.listSupplierBills({})).items ?? [];
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ supplier_ref: 'INV-77', total_minor: 36000, cleared_minor: 35000, variance_reason: 'Price rose' });
  });
});

describe('the supplier payment page', () => {
  it('opens with the supplier from the address, pays the oldest first, and saves', async () => {
    const order = await sentOrder('10');
    const receipt = await retail.createGoodsReceipt({ order_id: order.id, branch_id: BRANCH, lines: [{ order_line_id: order.lines?.[0]?.id, qty: '10' }] }, 'k-receipt');
    await retail.createSupplierBill({ supplier_id: SUPPLIER, supplier_ref: 'INV-1', bill_date: '2026-09-01', due_date: '2026-09-30', total_minor: 35000, lines: [{ receipt_line_id: receipt.lines?.[0]?.id ?? '', qty: '10', unit_price_minor: 3500 }] }, 'k-bill');
    const { router } = mount('/supplier-payments/new', SupplierPaymentNewPage, `/staff/retail/supplier-payments/new?supplier=${SUPPLIER}`);
    expect((await screen.findByTestId('owed-total', undefined, wait)).textContent).toContain('UGX 47,000');
    expect((screen.getByLabelText(/^Supplier/) as HTMLSelectElement).value).toBe(SUPPLIER);
    type(/Amount paid/, '40000');
    click('Save payment UGX 40,000');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/\/supplier-payments\/[^/]+$/), wait);
    const payments = (await retail.listSupplierPayments({})).items ?? [];
    expect(payments).toHaveLength(1);
    const made = await retail.getSupplierPayment(payments[0]?.id ?? '');
    expect(made.allocations?.map((a) => a.amount_minor)).toEqual([35000, 5000]);
  });
});
