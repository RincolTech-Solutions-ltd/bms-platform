// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createBrowserHistory, createRootRoute, createRoute, createRouter, type RouteComponent } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { businessToday, daysBefore, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { router as app } from '../app/router';
import { Sheet } from '../app/ui/Sheet';
import { StaffContext } from '../areas/staff/context';
import { RepayAdvanceScreen } from '../areas/staff/retail/advances';
import { CustomerPaymentScreen } from '../areas/staff/retail/customer-payment';
import { RecordPaymentLink } from '../areas/staff/retail/record-payment-link';
import { PaymentsNotSaved } from '../areas/staff/retail/sale-actions';
import { rememberOnline } from './connectivity';
import { OfflineProvider } from './offline-context';
import { SyncStatus } from './sync-status';
import { testOffline } from './test-kit';

// Issue #1844: Fix on the page where a payment was saved on the phone opens it in that form, through the browser's own history: the page opened from a
// list, from a sheet and by its own address, and the list behind the dot. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 30000 });
const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const today = businessToday();
const PAY = '/staff/retail/credit-sales/pay/c1';
const REPAY = '/staff/retail/advances/repay';
const LIST = '/staff/retail/customers-who-owe';
const saleOf = (n: number) => ({ id: `sale-${n}`, sale_no: `T-${n}`, branch_id: branch, customer_id: 'c1', sale_date: daysBefore(today, 9 - n), created_at: `${daysBefore(today, 9 - n)}T08:00:00Z`, status: 'completed', payment_method: 'credit', total_minor: 900, paid_minor: 0, balance_minor: 900, lines: [] });
let sales = [saleOf(1)];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  sessionStorage.clear();
  localStorage.clear();
  sales = [saleOf(1)];
  rememberOnline(new Date(Date.now() - 60_000).toUTCString());
  Object.assign(retail, createMockRetail(), {
    listSales: async () => ({ items: sales, has_more: false }),
    customerBalance: async () => ({ customer_id: 'c1', balance_minor: 900, customer_name: 'Test Buyer', open_sales: sales.map((s) => ({ sale_id: s.id, sale_no: s.sale_no, branch_id: branch, sale_date: s.sale_date, total_minor: 900, balance_minor: 900 })) }),
    customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer', as_of: today, lines: [] }),
    listAdvances: async () => [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }],
  });
});
afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 300));
  window.history.replaceState(null, '', '/');
});

function List() {
  const [open, setOpen] = useState(false);
  const link = <RecordPaymentLink customerId="c1" name="Test Buyer" owed={900} />;
  return <main><h1>The list</h1>{!open && link}<button type="button" onClick={() => setOpen(true)}>Open the sheet</button><Sheet open={open} onClose={() => setOpen(false)} title="Test Buyer">{link}</Sheet></main>;
}

const KINDS = [
  { on: 'a sale', accounts: false, page: PAY, save: /^Save payment/ },
  { on: 'an account', accounts: true, page: PAY, save: /^Save payment/ },
  { on: 'an advance', accounts: false, page: `${REPAY}?advance=a1`, save: /^Save repayment/ },
];
type Kind = (typeof KINDS)[number];

async function openApp(kind: Kind, first: string, net = true) {
  const me = { ...admin, module_capabilities: { retail: kind.accounts ? ['customer_accounts'] : [] } } as Me;
  const phone = testOffline(me, { online: net })!;
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const Shell = () => (
    <QueryClientProvider client={client}><OfflineProvider value={phone}><StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}>
      <SyncStatus /><Outlet />
    </StaffContext.Provider></OfflineProvider></QueryClientProvider>
  );
  const root = createRootRoute({ component: Shell });
  const at = (path: string, component: RouteComponent) => createRoute({ getParentRoute: () => root, path, component });
  window.history.replaceState(null, '', first);
  const router = createRouter({
    routeTree: root.addChildren([
      at(LIST, List), at('/staff/retail/credit-sales/pay/$customerId', () => <CustomerPaymentScreen customerId="c1" />), at(REPAY, () => <RepayAdvanceScreen />),
      at('/staff/retail/sales/$saleId', () => <><h1>The page of the sale</h1><PaymentsNotSaved saleId="sale-1" /></>), at('$', () => <h1>Another page</h1>),
    ]),
    history: createBrowserHistory(), defaultRemountDeps: app.options.defaultRemountDeps as never,
  });
  render(<RouterProvider router={router as never} />);
  await waitFor(() => expect(router.state.status).toBe('idle'));
  return { phone, router, client };
}
type App = Awaited<ReturnType<typeof openApp>>;

const WAYS = ['the list', 'a sheet', 'its own address'] as const;
/** The page of `kind`, opened in that way. */
async function pageFrom(way: (typeof WAYS)[number], kind: Kind): Promise<App> {
  const opened = await openApp(kind, way === 'its own address' ? kind.page : LIST);
  if (way === 'its own address') return opened;
  if (way === 'a sheet') {
    fireEvent.click(await screen.findByRole('button', { name: 'Open the sheet' }));
    await screen.findByRole('dialog', { name: 'Test Buyer' });
  }
  if (kind.page === PAY) fireEvent.click(await screen.findByRole('link', { name: 'Record payment from Test Buyer' }));
  else act(() => opened.router.history.push(kind.page));
  await waitFor(() => expect(screen.queryByText('The list')).toBeNull());
  return opened;
}
const amount = () => screen.findByLabelText<HTMLInputElement>(/^Amount/);
async function keep({ phone }: App, kind: Kind, net: boolean, text = '300') {
  const box = await amount();
  act(() => phone.connectivity.set(false));
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('radio', { name: 'Mobile money' }));
  const button = screen.getAllByRole('button', { name: kind.save }).find((b) => b.getAttribute('type') === 'submit')!;
  await act(async () => void fireEvent.click(button));
  await screen.findByTestId('kept-on-phone');
  if (net) act(() => phone.connectivity.set(true));
}
/** Every step of the history that was asked for has been taken. */
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 400)); });
const where = () => window.location.pathname;
async function formIsThere(kind: Kind, text = '300') {
  await settled();
  expect(where()).toBe(kind.page.split('?')[0]);
  expect((await screen.findByTestId('being-changed')).textContent).toContain(`UGX ${text}`);
  expect((await amount()).value).toBe(text);
  expect(screen.getByRole('radio', { name: 'Mobile money' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByTestId('kept-on-phone')).toBeNull();
}
const fixOnPage = async () => act(async () => void fireEvent.click(within(screen.getByTestId('kept-on-phone')).getByRole('button', { name: 'Fix' })));
async function fixInList() {
  fireEvent.click(screen.getByTestId('sync-dot').closest('button')!);
  await settled();
  await act(async () => void fireEvent.click(within(document.querySelector<HTMLElement>('.sync-sheet')!).getByRole('button', { name: 'Fix' })));
}
const listIsOpen = () => document.querySelector<HTMLDialogElement>('.sync-sheet')!.open;

const ALL = KINDS.flatMap((kind) => WAYS.flatMap((way) => [true, false].map((net) => ({ ...kind, way, net }))));
describe('Fix on the page where the payment was just saved on the phone', () => {
  it.each(ALL)('$on, the page opened from $way, online: $net: the payment is in the form, filled in', async ({ way, net, ...kind }) => {
    const opened = await pageFrom(way, kind);
    await keep(opened, kind, net);
    await fixOnPage();
    await formIsThere(kind);
    // Saved again, and put right again.
    fireEvent.change(await amount(), { target: { value: '400' } });
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: kind.save }).find((b) => b.getAttribute('type') === 'submit')!));
    await screen.findByTestId('kept-on-phone');
    expect(opened.phone.engine.snapshot().items.map((i) => i.totalMinor)).toEqual([400]);
  });

  it.each(KINDS)('$on: also one of all that is owed, which left nothing more to pay', async (kind) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false, '900');
    await fixOnPage();
    await formIsThere(kind, '900');
  });

  it.each(ALL)('$on, the page opened from $way, online: $net: Fix in the list behind the dot opens it too, with the list closed', async ({ way, net, ...kind }) => {
    const opened = await pageFrom(way, kind);
    await keep(opened, kind, net);
    await fixInList();
    await formIsThere(kind);
    expect(listIsOpen()).toBe(false);
  });
});

const inForm = (name: string) => within(screen.getByTestId('being-changed')).getByRole('button', { name });
const back = async () => { act(() => window.history.back()); await settled(); };
const [SALE, ACCOUNT] = KINDS as [Kind, Kind, Kind];

describe('after Fix', () => {
  // Issue #1824: a fresh form ready to save looked like the last step, and a second payment was one tap away.
  it.each(KINDS.flatMap((kind) => ['300', '900'].map((text) => ({ ...kind, text }))))('$on, of $text: Send as it was goes back to Saved on this phone, with Fix, Discard and Done, and no form to save', async ({ text, ...kind }) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false, text);
    await fixOnPage();
    await formIsThere(kind, text);
    await act(async () => void fireEvent.click(inForm('Send as it was')));
    await settled();
    expect(where()).toBe(kind.page.split('?')[0]);
    const panel = within(screen.getByTestId('kept-on-phone'));
    expect(panel.getByRole('heading', { name: 'Saved on this phone' })).toBeTruthy();
    expect(screen.getByTestId('kept-on-phone').textContent).toContain(`UGX ${text}`);
    for (const name of ['Fix', 'Discard', 'Done']) expect(panel.getByRole('button', { name })).toBeTruthy();
    expect(screen.queryByLabelText(/^Amount/)).toBeNull();
    expect(screen.queryAllByRole('button', { name: kind.save })).toEqual([]);
    expect(opened.phone.engine.snapshot().items.map((i) => [i.state, i.totalMinor, i.fixing])).toEqual([['queued', Number(text), undefined]]);
    // Fix again opens the same payment, and Done leaves the page.
    await fixOnPage();
    await formIsThere(kind, text);
    await act(async () => void fireEvent.click(inForm('Send as it was')));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settled();
    expect(where()).toBe(LIST);
  });

  it.each(KINDS)('$on: so does Send as it was in the list behind the dot', async (kind) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false);
    await fixOnPage();
    await formIsThere(kind);
    fireEvent.click(screen.getByTestId('sync-dot').closest('button')!);
    await act(async () => void fireEvent.click(within(document.querySelector<HTMLElement>('.sync-sheet')!).getByRole('button', { name: 'Send as it was' })));
    await settled();
    expect(within(screen.getByTestId('kept-on-phone')).getByRole('button', { name: 'Done' })).toBeTruthy();
    expect(screen.queryByLabelText(/^Amount/)).toBeNull();
  });

  it.each(KINDS)('$on, refused by the server: Leave as it was goes back to the payment too, which is still refused', async (kind) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false);
    const { phone } = opened;
    await phone.store.putItem({ ...phone.engine.snapshot().items[0]!, state: 'failed', attempts: 1, error: { code: 'payment_exceeds_balance', message: 'Test refusal.' } });
    await act(() => phone.engine.load());
    await fixOnPage();
    await formIsThere(kind);
    await act(async () => void fireEvent.click(inForm('Leave as it was')));
    await settled();
    const panel = within(screen.getByTestId('kept-on-phone'));
    expect(panel.getByText(/Test refusal\./)).toBeTruthy();
    for (const name of ['Fix', 'Send again', 'Discard', 'Done']) expect(panel.getByRole('button', { name })).toBeTruthy();
    expect(screen.queryByLabelText(/^Amount/)).toBeNull();
  });

  it.each(KINDS)('$on: when the phone cannot leave it, the form stays as it is and says so', async (kind) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false);
    await fixOnPage();
    await formIsThere(kind);
    vi.spyOn(opened.phone.engine, 'leaveAsItWas').mockRejectedValueOnce(new Error('full'));
    await act(async () => void fireEvent.click(inForm('Send as it was')));
    await formIsThere(kind);
    expect(screen.getByText('This could not be done. Try again.')).toBeTruthy();
  });

  it.each(KINDS)('$on: Discard in the list stays on the page, with the form empty', async (kind) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false);
    await fixOnPage();
    await formIsThere(kind);
    fireEvent.click(screen.getByTestId('sync-dot').closest('button')!);
    const sheet = within(document.querySelector<HTMLElement>('.sync-sheet')!);
    fireEvent.click(sheet.getByRole('button', { name: 'Discard' }));
    await act(async () => void fireEvent.click(sheet.getByRole('button', { name: 'Discard' })));
    await settled();
    expect(opened.phone.engine.snapshot().items).toEqual([]);
    expect(where()).toBe(kind.page.split('?')[0]);
    expect((await amount()).value).not.toBe('300');
    expect(screen.queryByTestId('being-changed')).toBeNull();
  });

  it.each(KINDS)('$on: one Back after Fix in the list behind the dot is the list the page was opened from', async (kind) => {
    const opened = await pageFrom('the list', kind);
    await keep(opened, kind, false);
    await fixInList();
    await formIsThere(kind);
    await back();
    expect(where()).toBe(LIST);
  });

  it('Done still goes back to where the page was opened from', async () => {
    const opened = await pageFrom('the list', SALE);
    await keep(opened, SALE, false);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settled();
    expect(where()).toBe(LIST);
  });
});

describe('Fix in the list behind the dot, tapped on another page', () => {
  it.each([true, false])('opens a payment on one sale on the page where it was taken, online: %s', async (net) => {
    const opened = await pageFrom('the list', SALE);
    await keep(opened, SALE, net);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settled();
    expect(where()).toBe(LIST);
    await fixInList();
    await formIsThere(SALE);
    expect(listIsOpen()).toBe(false);
    // Done leaves the page: the only sale there is never opened a second time behind it.
    await act(async () => void fireEvent.click(inForm('Send as it was')));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settled();
    expect(where()).toBe(LIST);
  });

  it('opens the sale it was taken on, out of several', async () => {
    sales = [saleOf(1), saleOf(2)];
    const opened = await pageFrom('the list', SALE);
    fireEvent.click(await screen.findByRole('button', { name: /T-2/ }));
    await keep(opened, SALE, false);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settled();
    expect(where()).toBe(PAY);
    fireEvent.click(await screen.findByRole('button', { name: /T-1/ }));
    await settled();
    await fixInList();
    await formIsThere(SALE);
    expect(screen.getByTestId('paying-sale').textContent).toContain('T-2');
    await back();
    expect(screen.getByTestId('paying-sale').textContent).toContain('T-1');
  });

  it('says it where what they owe cannot be read: the payment stays in the list', async () => {
    const opened = await pageFrom('the list', SALE);
    await keep(opened, SALE, false);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settled();
    opened.client.clear();
    const gone = async () => { throw new TypeError('Failed to fetch'); };
    Object.assign(retail, { listSales: gone, customerBalance: gone });
    await fixInList();
    await settled();
    expect(where()).toBe(PAY);
    expect(listIsOpen()).toBe(false);
    expect((await screen.findByText(/is not saved\./)).textContent).toContain('300');
    expect(screen.getByText(/It can be put right here once what they owe is read again\./)).toBeTruthy();
    expect(opened.phone.engine.snapshot().items).toHaveLength(1);
  });

  it('says it where customer accounts were switched on since', async () => {
    const first = await pageFrom('its own address', SALE);
    await keep(first, SALE, false);
    await fixOnPage();
    await formIsThere(SALE);
    const items = first.phone.engine.snapshot().items;
    cleanup();
    const opened = await openApp(ACCOUNT, PAY);
    vi.spyOn(opened.phone.engine, 'snapshot').mockReturnValue({ ...opened.phone.engine.snapshot(), items });
    act(() => opened.phone.connectivity.set(false));
    expect(await screen.findByText(/Payments are taken on the customer's account now\. Enter it again here\./)).toBeTruthy();
    expect(await amount()).toBeTruthy();
  });
});

describe('the heading', () => {
  it.each([SALE, ACCOUNT])('names the customer, whose sales do not: $on', async (kind) => {
    await openApp(kind, PAY);
    expect(await screen.findByText('Test Buyer owes')).toBeTruthy();
  });

  it('finds the name in the list on the phone, with figures from before the server said it', async () => {
    Object.assign(retail, { customerBalance: async () => ({ customer_id: 'c1', balance_minor: 900, open_sales: [] }) });
    const opened = await openApp(SALE, LIST, false);
    Object.assign(opened.phone, { catalogue: { products: [], customers: [{ id: 'c1', name: 'Test Buyer' }] } });
    act(() => opened.router.history.push(PAY));
    expect(await screen.findByText('Test Buyer owes')).toBeTruthy();
  });
});
