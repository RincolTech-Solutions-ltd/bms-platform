// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { RetailError, retail, type OpenSale, type Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { barButton, later, openedFromElsewhere, tapBar } from '../../../test-utils/bar-press';
import { StaffContext } from '../context';
import { CustomerPaymentPage } from './customer-payment';
import { RecordPaymentLink } from './record-payment-link';

vi.unmock('../../../app/ui/bar-wait');
vi.setConfig({ testTimeout: 30_000 });

// Record payment from a customer (issue #1510, ADR-232): the money goes where the server's rule puts it, never more than is owed, once,
// and only on sales of the shops where the person may take payments. Fabricated names and amounts.

vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => vi.useRealTimers());

const admin = { ...mockMe('admin'), module_capabilities: { retail: [] as string[] } } as Me;
const [A = '', B = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
const withAccounts = (me: Me): Me => ({ ...me, module_capabilities: { retail: ['customer_accounts'] } }) as Me;
/** Sees the sales of both shops and takes payments in the first alone. */
const seller = { ...mockMe('sales'), module_capabilities: { retail: [] as string[] } } as Me;
const oneShop = { ...seller, permission_scopes: { ...seller.permission_scopes, 'retail.sale.create': { all_branches: false, branch_ids: [A] } } } as Me;

const sale = (id: string, day: string, owes: number, over: Partial<Sale> = {}): Sale => ({
  id, sale_no: `RS-${id}`, branch_id: A, customer_id: 'c1', buyer_name: 'Test Buyer 01', payment_method: 'credit', status: 'completed', sale_date: day, created_at: `${day}T08:00:00Z`,
  total_minor: owes, paid_minor: 0, balance_minor: owes, lines: [{ id: `l-${id}`, description: `Test item ${id}` }], ...over,
}) as Sale;
const openOf = (s: Sale): OpenSale => ({ sale_id: s.id, sale_no: s.sale_no, branch_id: s.branch_id, sale_date: s.sale_date, total_minor: s.total_minor, balance_minor: s.balance_minor, ...(s.historical ? { historical: true } : {}), ...(s.counted_when_paid ? { counted_when_paid: true } : {}) });

let owed: Sale[] = [];
let fees = 0;
const paySale = vi.fn();
const payOnAccount = vi.fn();

beforeEach(() => {
  vi.setSystemTime(new Date('2026-04-10T09:00:00Z'));
  sessionStorage.clear();
  openedFromElsewhere();
  fees = 0;
  owed = [sale('new', '2026-03-05', 800), sale('old', '2026-02-05', 1000)];
  vi.spyOn(retail, 'customerBalance').mockImplementation(async () => ({ customer_id: 'c1', currency: 'UGX', balance_minor: owed.reduce((n, s) => n + (s.balance_minor ?? 0), 0), open_sales: owed.map(openOf), ...(fees ? { delivery_fees_owed_minor: fees, delivery_fees: [{ order_id: 'o1', order_no: 'OR-1', fee_minor: fees }] } : {}) }));
  vi.spyOn(retail, 'customerAccount').mockImplementation(async () => ({ customer_id: 'c1', name: 'Test Buyer 01', currency: 'UGX', balance_minor: 1800, version: 1, covers: { every: true, count: 2, of: 2 } }) as never);
  vi.spyOn(retail, 'listSales').mockImplementation(async () => ({ items: owed }));
  paySale.mockImplementation(async (id: string, body: { amount_minor: number }) => {
    owed = owed.map((s) => (s.id === id ? { ...s, balance_minor: (s.balance_minor ?? 0) - body.amount_minor } : s)).filter((s) => (s.balance_minor ?? 0) > 0);
    return { sale_balance_minor: owed.find((s) => s.id === id)?.balance_minor ?? 0, payment: { amount_minor: body.amount_minor } };
  });
  payOnAccount.mockResolvedValue({ receipt_no: 'RC00000001', amount_minor: 900 });
  vi.spyOn(retail, 'paySale').mockImplementation(paySale as never);
  vi.spyOn(retail, 'payOnAccount').mockImplementation(payOnAccount as never);
});
afterEach(() => {
  cleanup();
  paySale.mockReset();
  payOnAccount.mockReset();
  vi.restoreAllMocks();
});

function mount(me: Me, offline: ReturnType<typeof testOffline> = null, branch: string = A) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' }, mutations: { networkMode: 'always' } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}><Outlet /></OfflineProvider></StaffContext.Provider>
      </QueryClientProvider>
    ),
  });
  const staff = createRoute({ getParentRoute: () => root, path: '/staff' });
  const shop = createRoute({ getParentRoute: () => staff, path: '/retail' });
  const pages = { '/credit-sales/pay/$customerId': CustomerPaymentPage, '/credit-sales': () => <p>The list</p> };
  const router = createRouter({
    routeTree: root.addChildren([staff.addChildren([shop.addChildren(Object.entries(pages).map(([path, component]) => createRoute({ getParentRoute: () => shop, path, component })))])]),
    history: createMemoryHistory({ initialEntries: ['/staff/retail/credit-sales/pay/c1'] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}
const amount = () => screen.findByLabelText('Amount received') as Promise<HTMLInputElement>;
const type = async (value: string) => fireEvent.change(await amount(), { target: { value } });
const ready = () => barButton().getAttribute('data-not-ready') !== 'true';
const bodyOf = (fn: typeof payOnAccount) => fn.mock.calls[0]?.[1] as Record<string, unknown>;

describe('with customer accounts on', () => {
  it('says what is owed and in which shops, and pays the oldest sale first as the server does', async () => {
    const router = mount(withAccounts(admin));
    await type('1200');
    const figure = document.querySelector('.key-figure');
    expect(figure?.textContent).toContain('Test Buyer 01 owes');
    expect(figure?.textContent).toContain('All shops');
    expect(figure?.textContent).toContain('UGX 1,800');
    expect(screen.getByTestId('pay-preview').textContent).toMatch(/RS-old: UGX 1,000.*RS-new: UGX 200/);
    expect(barButton().textContent).toBe('Save payment UGX 1,200');
    tapBar();
    await screen.findByText('The list');
    expect(router.state.location.pathname).toBe('/staff/retail/credit-sales');
    expect(bodyOf(payOnAccount)).toEqual({ branch_id: A, amount_minor: 1200, method: 'cash', paid_on: '2026-04-10' });
  });

  it('refuses more than is owed before it is sent', async () => {
    mount(withAccounts(admin));
    await type('1801');
    expect(screen.getByRole('alert').textContent).toContain('At most UGX 1,800');
    expect(ready()).toBe(false);
    tapBar();
    await later(20);
    expect(payOnAccount).not.toHaveBeenCalled();
  });

  it('sends one payment for two quick presses', async () => {
    let answer: (v: unknown) => void = () => undefined;
    payOnAccount.mockImplementation(() => new Promise((done) => { answer = done; }));
    mount(withAccounts(admin));
    await type('900');
    const form = screen.getByRole('form', { name: 'Record a payment' });
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    tapBar();
    await waitFor(() => expect(payOnAccount).toHaveBeenCalled());
    act(() => answer({ receipt_no: 'RC1', amount_minor: 900 }));
    await screen.findByText('The list');
    expect(payOnAccount).toHaveBeenCalledTimes(1);
  });

  it('keeps the key of a payment whose answer was lost, and reads what is owed again when it changed', async () => {
    payOnAccount.mockRejectedValueOnce(new Error('the network dropped'));
    payOnAccount.mockRejectedValueOnce(new RetailError('At most 500 can be paid', 422, 'payment_exceeds_allocatable', { code: 'payment_exceeds_allocatable' }));
    mount(withAccounts(admin));
    await type('900');
    tapBar();
    await screen.findByRole('alert');
    owed = [sale('old', '2026-02-05', 500)];
    tapBar();
    await waitFor(() => expect(payOnAccount).toHaveBeenCalledTimes(2));
    expect(payOnAccount.mock.calls[1]?.[2]).toBe(payOnAccount.mock.calls[0]?.[2]);
    await screen.findByText(/Up to/);
    await waitFor(() => expect(screen.getByText(/^Up to/).textContent).toContain('UGX 500'));
    expect(ready()).toBe(false);
  });

  it('counts only the shops where the person may take payments, and says what is left out', async () => {
    owed = [sale('here', '2026-03-05', 800), sale('there', '2026-02-05', 1000, { branch_id: B }), sale('import', '2025-02-05', 300, { historical: true })];
    mount(withAccounts(oneShop));
    await type('801');
    expect(screen.getByText(/^Up to/).textContent).toContain('UGX 800');
    expect(screen.getByRole('alert').textContent).toContain('At most UGX 800');
    expect(screen.getByTestId('pay-elsewhere').textContent).toContain('UGX 1,000');
    expect(screen.getByTestId('pay-imported').textContent).toContain('UGX 300');
    await type('800');
    expect(screen.getByTestId('pay-preview').textContent).not.toContain('RS-there');
  });

  it('names the shop of each sale where the customer owes in more than one, and asks which shop got the money', async () => {
    owed = [sale('here', '2026-03-05', 800), sale('there', '2026-02-05', 1000, { branch_id: B })];
    mount(withAccounts(admin), null, 'all');
    await type('1200');
    expect(ready()).toBe(false);
    fireEvent.change(screen.getByLabelText('Branch that received the money'), { target: { value: A } });
    expect(screen.getByTestId('pay-preview').textContent).toMatch(/RS-there, .+: UGX 1,000/);
    expect(ready()).toBe(true);
  });

  it('dates a payment on a sale counted when paid by the day it is sent, also when midnight passes', async () => {
    owed = [sale('counted', '2026-04-10', 1000, { counted_when_paid: true })];
    mount(withAccounts(admin));
    await type('400');
    act(() => {
      vi.setSystemTime(new Date('2026-04-11T00:30:00Z'));
      window.dispatchEvent(new Event('focus'));
    });
    tapBar();
    await screen.findByText('The list');
    expect(bodyOf(payOnAccount).paid_on).toBe('2026-04-11');
  });

  it('keeps a payment on the phone offline, and takes it off what may be paid next', async () => {
    const offline = testOffline(withAccounts(admin), { online: false });
    mount(withAccounts(admin), offline);
    await screen.findByTestId('offline-form-note');
    await type('1200');
    tapBar();
    await screen.findByTestId('kept-on-phone');
    expect(payOnAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Take another payment' }));
    expect((await screen.findByTestId('payments-waiting')).textContent).toContain('UGX 1,200');
    expect(screen.getByText(/^Up to/).textContent).toContain('UGX 600');
    await type('700');
    expect(ready()).toBe(false);
  });
});

describe('without customer accounts, where the server pays one sale at a time', () => {
  it('asks which sale, the oldest first, pays that one, and comes back to what is left', async () => {
    mount(admin);
    const rows = within(await screen.findByRole('list', { name: 'Which sale is it for?' })).getAllByRole('button');
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Test item old'), expect.stringContaining('Test item new')]);
    expect(document.querySelector('.key-figure')?.textContent).toContain('All shops');
    fireEvent.click(rows[0] as HTMLElement);
    expect((await amount()).value.replace(/,/g, '')).toBe('1000');
    expect(screen.getByTestId('paying-sale').textContent).toContain('RS-old');
    await type('400');
    await later(650);
    tapBar();
    await screen.findByRole('list', { name: 'Which sale is it for?' });
    expect(paySale.mock.calls[0]?.slice(0, 2)).toEqual(['old', { amount_minor: 400, method: 'cash', paid_on: '2026-04-10' }]);
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('UGX 1,400'));
    // A hurried second press finds no button: the next sale is never opened, or paid, by itself.
    tapBar();
    await later(20);
    expect(paySale).toHaveBeenCalledTimes(1);
  });

  it('opens the only sale at once, and goes back when it is paid', async () => {
    owed = [sale('one', '2026-02-05', 1000)];
    mount(admin);
    await amount();
    expect(barButton().textContent).toBe('Save payment UGX 1,000');
    await type('1001');
    expect(screen.getByRole('alert').textContent).toContain('owes only UGX 1,000');
    expect(ready()).toBe(false);
    await type('1000');
    tapBar();
    tapBar();
    await screen.findByText('The list');
    expect(paySale).toHaveBeenCalledTimes(1);
  });

  it('never opens the last sale left by itself after a payment', async () => {
    mount(admin);
    fireEvent.click((await screen.findAllByRole('button', { name: /Test item old/ }))[0] as HTMLElement);
    await amount();
    await later(650);
    tapBar();
    await waitFor(() => expect(paySale).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Test item old/ })).toBeNull());
    expect(await screen.findByRole('button', { name: /Test item new/ })).toBeTruthy();
    expect(screen.queryByLabelText('Amount received')).toBeNull();
  });

  it('offers only the sales of a shop where the person may take payments', async () => {
    owed = [sale('here', '2026-03-05', 800), sale('here2', '2026-03-06', 200), sale('there', '2026-02-05', 1000, { branch_id: B }), sale('import', '2025-02-05', 300, { historical: true })];
    mount(oneShop);
    const rows = within(await screen.findByRole('list', { name: 'Which sale is it for?' })).getAllByRole('button');
    expect(rows.map((r) => /Test item (\w+)/.exec(r.textContent ?? '')?.[1])).toEqual(['here', 'here2']);
    expect(screen.getByTestId('pay-elsewhere').textContent).toContain('UGX 1,000');
    expect(screen.getByTestId('pay-imported').textContent).toContain('UGX 300');
    expect(screen.getByText('Sales other people made count too')).toBeTruthy();
  });

  it('keeps the payment on the phone offline and shows it there, with nothing left to pay twice', async () => {
    owed = [sale('one', '2026-02-05', 1000)];
    mount(admin, testOffline(admin, { online: false }));
    await amount();
    tapBar();
    await screen.findByTestId('kept-on-phone');
    expect(screen.getByTestId('payments-waiting').textContent).toContain('UGX 1,000');
    cleanup();
  });

  it('says a delivery fee is paid on its order', async () => {
    owed = [];
    fees = 500;
    mount(admin);
    expect(await screen.findByText('Nothing is left to pay here.')).toBeTruthy();
    expect(document.querySelector('.key-figure')?.textContent).toContain('delivery fees, paid on the order');
  });
});

describe('who is offered it', () => {
  const link = (me: Me, owes = 100, id: string | undefined = 'c1') => {
    const root = createRootRoute({ component: () => <StaffContext.Provider value={{ me, branch: A }}><RecordPaymentLink customerId={id} name="Test Buyer 01" owed={owes} /></StaffContext.Provider> });
    render(<RouterProvider router={createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) })} />);
  };
  const shown = async () => { await later(20); return screen.queryByRole('link', { name: 'Record payment from Test Buyer 01' })?.getAttribute('href') ?? null; };

  it('is a person who may take one, where something is owed, with accounts on or off', async () => {
    link(seller);
    expect(await shown()).toBe('/staff/retail/credit-sales/pay/c1');
    cleanup();
    link(withAccounts(seller));
    expect(await shown()).toBe('/staff/retail/credit-sales/pay/c1');
  });

  it.each([
    ['who may only read sales', { ...seller, permissions: ['retail.sale.read'] } as Me, 100],
    ['who may take payments in no shop', { ...seller, permission_scopes: { ...seller.permission_scopes, 'retail.sale.create': { all_branches: false, branch_ids: [] } } } as Me, 100],
    ['when nothing is owed', seller, 0],
  ])('is nobody %s', async (_name, me, owes) => {
    link(me, owes);
    expect(await shown()).toBeNull();
  });

  it('refuses the page to a person who may not, and asks the server nothing', async () => {
    mount({ ...seller, permissions: ['retail.sale.read'] } as Me);
    await later(50);
    expect(retail.customerBalance).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Amount received')).toBeNull();
  });
});
