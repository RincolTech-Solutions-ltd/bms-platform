// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { barButton, later, openedFromElsewhere, tapBar } from '../../../test-utils/bar-press';
import { pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { LandedCostNewPage } from './landed-cost-new';
import { PurchaseOrderPage } from './purchase-order';
import { PurchaseOrderNewPage } from './purchase-order-form';
import { StocktakePage } from './stocktake';

vi.unmock('../../../app/ui/bar-wait');
vi.setConfig({ testTimeout: 30_000 });

// Two quick taps in the shop never save the next step (issue #1506, ADR-229 point 8): the count after its review, the landed cost
// after its review, and a purchase order that is only saved, never sent to the supplier too. On the fabricated in-memory API.

const BRANCH = mockMe('admin').branches?.[0]?.id ?? '';
const SUPPLIER = 's0000000-0000-4000-8000-000000000001';
const FORWARDER = 's0000000-0000-4000-8000-000000000002';
const ME = { ...mockMe('admin'), module_capabilities: { retail: ['purchasing'] } };
const wait = { timeout: 6000 };

beforeEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  Object.assign(retail, createMockRetail());
  await retail.changeCapabilities({ purchasing: true }, (await retail.capabilities()).version);
  openedFromElsewhere();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount(pages: Record<string, () => JSX.Element>, url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => <QueryClientProvider client={client}><StaffContext.Provider value={{ me: ME, branch: BRANCH }}><Outlet /></StaffContext.Provider></QueryClientProvider>,
  });
  const staff = createRoute({ getParentRoute: () => root, path: '/staff' });
  const shop = createRoute({ getParentRoute: () => staff, path: '/retail' });
  const all = { '/landed-costs/$landedCostId': () => <p>Landed cost opened</p>, ...pages };
  const router = createRouter({
    routeTree: root.addChildren([staff.addChildren([shop.addChildren(Object.entries(all).map(([path, component]) => createRoute({ getParentRoute: () => shop, path, component })))])]),
    history: createMemoryHistory({ initialEntries: [`/staff/retail${url}`] }),
  });
  render(<RouterProvider router={router} />);
}
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bulb = async () => (await retail.listProducts({ query: 'P003' }))[0]?.id ?? '';
const says = (words: string) => waitFor(() => expect(barButton().textContent).toBe(words), wait);

/** Taps again on what came up in the same place, `ms` after it did; then once more, twice, after the wait. */
async function tapAgain(ms: number, sent: { mock: { calls: unknown[][] } }) {
  if (ms > 0) await later(ms);
  tapBar();
  await later(20);
  expect(sent.mock.calls).toHaveLength(0);
  await later(650);
  tapBar();
  tapBar();
  await waitFor(() => expect(sent.mock.calls).toHaveLength(1), wait);
}

describe.each([0, 150])('a second tap %i ms after the next step came up', (ms) => {
  it('does not save the count', async () => {
    const item = await bulb();
    const commit = vi.spyOn(retail, 'commitStocktake');
    mount({ '/stocktake': StocktakePage }, '/stocktake');
    await screen.findByText(/^Not counted yet/, undefined, wait);
    fireEvent.change(document.getElementById(`count-${item}`) as HTMLInputElement, { target: { value: '7' } });
    await says('Review the count (1 counted)');
    tapBar();
    const anyway = screen.queryByRole('button', { name: 'Review the count anyway' });
    if (anyway) fireEvent.click(anyway);
    await says('Save the count');
    // A large difference asks for a tick first, which is no press of the bar.
    screen.queryAllByRole('checkbox', { name: /^Yes, / }).forEach((box) => fireEvent.click(box));
    await tapAgain(ms, commit);
  });

  it('does not save the landed cost', async () => {
    const draft = await retail.createPurchaseOrder({ supplier_id: SUPPLIER, branch_id: BRANCH, lines: [{ product_id: await bulb(), qty: '10', cost_minor: 3500 }] }, 'k-order');
    const order = (await retail.sendPurchaseOrder(draft.id ?? '', 'k-sent')).order!;
    const receipt = await retail.createGoodsReceipt({ order_id: order.id, branch_id: BRANCH, lines: [{ order_line_id: order.lines?.[0]?.id, qty: '10' }] }, 'k-receipt');
    const create = vi.spyOn(retail, 'createLandedCost');
    mount({ '/landed-costs/new': LandedCostNewPage }, `/landed-costs/new?receipt=${receipt.id}`);
    await screen.findByLabelText(/Share over LED bulb 9W screw/, undefined, wait);
    await screen.findByRole('option', { name: 'Test Forwarder 01' }, wait);
    type(/Who is owed/, FORWARDER);
    type('Their invoice number', 'FWD-1506');
    type('Due on', '2030-01-01');
    type('Amount of charge 1', '5000');
    type('Invoice total, as printed', '5000');
    await waitFor(() => expect((barButton() as HTMLButtonElement).disabled).toBe(false), wait);
    await says('Review');
    tapBar();
    await says('Save landed cost UGX 5,000');
    await tapAgain(ms, create);
    expect(create.mock.calls[0]?.[0]).toMatchObject({ total_minor: 5000 });
  });

  it('does not send the purchase order that was only saved', async () => {
    const send = vi.spyOn(retail, 'sendPurchaseOrder');
    const create = vi.spyOn(retail, 'createPurchaseOrder');
    mount({ '/purchase-orders/new': PurchaseOrderNewPage, '/purchase-orders/$orderId': PurchaseOrderPage }, '/purchase-orders/new');
    await pickItem('LED bulb 9W screw');
    await screen.findByRole('option', { name: 'Test Supplier 01' }, wait);
    type('Supplier', SUPPLIER);
    type(/How many LED bulb 9W screw/, '10');
    await says('Save draft order UGX 35,000');
    tapBar();
    tapBar();
    await says('Send to the supplier');
    await tapAgain(ms, send);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
