// @vitest-environment jsdom
import type { RouteComponent } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { investments } from '../api/investments';
import { businessToday, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { StaffContext } from '../areas/staff/context';
import { Products } from '../areas/staff/lending/investment-products';
import { Route as AdvancesRoute } from '../areas/staff/retail/advances';
import { Editing } from '../areas/staff/retail/catalogue-products';
import { ControlsPage } from '../areas/staff/retail/controls';
import { CreditRoute } from '../areas/staff/retail/sales';
import { WaitingCounts } from '../areas/staff/retail/stocktake-waiting';
import { Route as MovesRoute } from '../areas/staff/retail/transfers';
import { Route as WithdrawalsRoute } from '../areas/staff/retail/withdrawals';
import { OfflineProvider } from '../offline/offline-context';
import { testOffline } from '../offline/test-kit';
import { openRecord } from '../test-utils/record-page';
import { writeParams } from './back';

// A record opened in place over its list (issue #1563, ADR-239): the page stays, so what is drawn for the record carries the record's
// own key, and a form typed on one is never still open over the next. Every name, number and amount is invented.

const me = mockMe('admin');
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(retail, createMockRetail());
  vi.spyOn(retail, 'getSale').mockImplementation(async (id) => ({ id, sale_no: `RS-${id}`, branch_id: branch, payment_method: 'credit', status: 'completed', total_minor: 90_000, paid_minor: 0, balance_minor: 90_000, sale_date: today, lines: [] }) as never);
  vi.spyOn(retail, 'getAdvance').mockImplementation(async (id) => ({ id, advance_no: `ADV-${id}`, branch_id: branch, business_date: today, party_name: 'Test Owner 01', principal_minor: 90_000, repaid_minor: 0, balance_minor: 90_000, repayments: [] }) as never);
  vi.spyOn(retail, 'getTransfer').mockImplementation(async (id) => ({ id, status: 'completed', from_branch_id: branch, to_branch_id: branch, transfer_date: id === 'a' ? '2026-01-02' : '2026-01-05', lines: [] }) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const open = (path: string, component: RouteComponent | undefined, name: string) => openRecord(path, component, `${path}?${name}=RECORD`, { me, branch, browser: true });

it('a payment typed for one sale on Credit sales is not on another one, and is sent for its own sale only', async () => {
  const pay = vi.spyOn(retail, 'paySale').mockResolvedValue({ sale_balance_minor: 83_000, payment: { amount_minor: 7000 } } as never);
  const { go, at } = await open('/staff/retail/credit-sales', CreditRoute.options.component, 'sale');
  await screen.findAllByText(/RS-a/);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Record payment' }))[0]!);
  fireEvent.change(await screen.findByLabelText('Amount received'), { target: { value: '45000' } });
  await go(at('b'));
  expect((await screen.findAllByText(/RS-b/)).length).toBeGreaterThan(0);
  expect(screen.queryByLabelText('Amount received')).toBeNull();
  fireEvent.click((await screen.findAllByRole('button', { name: 'Record payment' }))[0]!);
  const amount = (await screen.findByLabelText('Amount received')) as HTMLInputElement;
  expect(amount.value).not.toMatch(/45/);
  fireEvent.change(amount, { target: { value: '7000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save payment' }));
  await waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
  expect(pay.mock.calls[0]?.[0]).toBe('b');
  expect(pay.mock.calls[0]?.[1].amount_minor).toBe(7000);
});

/** Opened by the page itself, as a tap in its list or Back does: on record b first, so nothing is waited for later, then on a. */
async function openHere(path: string, component: RouteComponent | undefined, name: string) {
  await openRecord(path, component, `${path}?${name}=b`, { me, branch, browser: true, straight: true });
  const show = (id: string) => act(() => writeParams({ [name]: id }, true));
  show('a');
  return show;
}

it('a payment typed for one sale opened from Controls is not on another one', async () => {
  const show = await openHere('/staff/retail/controls', ControlsPage, 'sale');
  await screen.findAllByText(/RS-a/);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Record payment' }))[0]!);
  fireEvent.change(await screen.findByLabelText('Amount received'), { target: { value: '45000' } });
  show('b');
  expect((await screen.findAllByText(/RS-b/)).length).toBeGreaterThan(0);
  expect(screen.queryByLabelText('Amount received')).toBeNull();
});

it('the Void of one advance, with its reason, is not open on another', async () => {
  const show = await openHere('/staff/retail/advances', AdvancesRoute.options.component, 'advance');
  await screen.findAllByText('ADV-a');
  fireEvent.click(await screen.findByRole('button', { name: /^Void this advance/ }));
  fireEvent.change(await screen.findByLabelText(/^Why is this advance being voided/), { target: { value: 'Typed for the first' } });
  show('b');
  expect((await screen.findAllByText('ADV-b')).length).toBeGreaterThan(0);
  expect(screen.queryByDisplayValue('Typed for the first')).toBeNull();
  expect(screen.getByRole('button', { name: /^Void this advance/ }).getAttribute('aria-expanded')).toBe('false');
});

it('the Void of one cash record, with its reason, is not open on another', async () => {
  const row = (id: string) => ({ id, branch_id: branch, business_date: today, amount_minor: 4000, purpose: `Test purpose ${id}` });
  vi.spyOn(retail, 'listWithdrawals').mockResolvedValue([row('a'), row('b')] as never);
  const show = await openHere('/staff/retail/withdrawals', WithdrawalsRoute.options.component, 'record');
  const record = async (id: string) => within(await screen.findByTestId('cash-record')).findAllByText(new RegExp(`Test purpose ${id}`));
  await record('a');
  fireEvent.click(await screen.findByRole('button', { name: /^Void this withdrawal/ }));
  fireEvent.change(await screen.findByLabelText(/^Why is this withdrawal being voided/), { target: { value: 'Typed for the first' } });
  show('b');
  await record('b');
  expect(screen.queryByDisplayValue('Typed for the first')).toBeNull();
  expect(screen.getByRole('button', { name: /^Void this withdrawal/ }).getAttribute('aria-expanded')).toBe('false');
});

it('the reason to undo one stock move is not on another', async () => {
  const show = await openHere('/staff/retail/transfers', MovesRoute.options.component, 'move');
  const reason = () => screen.getByLabelText(/^Reason to undo this move/) as HTMLInputElement;
  await waitFor(() => expect(reason()).toBeTruthy());
  fireEvent.change(reason(), { target: { value: 'Typed for the first' } });
  expect(reason().value).toBe('Typed for the first');
  show('b');
  await waitFor(() => expect(reason().value).toBe(''));
});

function mount(node: React.ReactNode, who: Me = me, client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })) {
  const page = (inner: React.ReactNode) => <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch }}>{inner}</StaffContext.Provider></QueryClientProvider>;
  const out = render(page(node));
  return { client, again: (next: React.ReactNode) => out.rerender(page(next)) };
}

it('the note to send one waiting count back is not on another', async () => {
  const count = (id: string) => ({ id, status: 'waiting', branch_id: branch, branch_name: 'Test Shop A', counted_by_name: `Test Counter ${id}`, created_at: '2026-01-02T08:00:00Z', lines: [] });
  vi.spyOn(retail, 'waitingStocktakes').mockResolvedValue([count('a'), count('b')] as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const id of ['a', 'b']) client.setQueryData(['retail', 'stocktakes', 'one', id], count(id));
  window.history.replaceState(null, '', '/staff/retail/stock?review=a');
  mount(<WaitingCounts />, me, client);
  const review = within(await screen.findByTestId('waiting-review'));
  fireEvent.click(review.getByRole('button', { name: 'Send back' }));
  fireEvent.change(screen.getByLabelText(/^Note to Test Counter a/), { target: { value: 'Typed for the first' } });
  act(() => writeParams({ review: 'b' }, true));
  expect(await screen.findByText(/^Counted by Test Counter b/)).toBeTruthy();
  expect(screen.queryByDisplayValue('Typed for the first')).toBeNull();
});

it('a price typed offline for one item is not on the form of another', async () => {
  const product = (id: string, sell_minor: number) => ({ id, code: `T-${id}`, description: `Test Item ${id}`, unit: 'pc', sell_minor, cost_minor: 1000, version: 4, active: true });
  vi.spyOn(retail, 'getProduct').mockRejectedValue(new TypeError('Failed to fetch'));
  const offline = testOffline(me, { online: false, catalogue: { pricesAsOf: '2026-01-02T08:00:00Z', products: { [branch]: [product('a', 1500), product('b', 2500)] as never }, customers: [] } });
  const at = (id: string) => <OfflineProvider value={offline}><Editing id={id} mode="price" onSaved={() => undefined} onCancel={() => undefined} onOpen={() => undefined} /></OfflineProvider>;
  const { again } = mount(at('a'));
  fireEvent.change(await screen.findByLabelText(/^New selling price/), { target: { value: '45000' } });
  again(at('b'));
  expect(await screen.findByText('Change the price of Test Item b')).toBeTruthy();
  expect((screen.getByLabelText(/^New selling price/) as HTMLInputElement).value.replace(/,/g, '')).toBe('2500');
});

it('the form of one investment product is not kept over another that is tapped while it is open', async () => {
  const product = (id: string) => ({ id, code: `FD-${id}`, name: `Test Product ${id}`, status: 'active', currency: 'UGX', version: 1, terms: { product_type: 'fixed_term', terms_offered: [3], return_rate_bp: 1000, return_method: 'flat', payout_frequency: 'at_maturity', min_amount_minor: 1000 } });
  vi.spyOn(investments, 'products').mockResolvedValue([product('a'), product('b')] as never);
  const lender = { ...me, modules: ['lending'], permissions: [...(me.permissions ?? []), 'lending.investments.read', 'lending.investment_products.manage'] } as Me;
  await openRecord('/staff/lending/investments/products', Products, '/staff/lending/investments/products', { me: lender, branch, straight: true });
  const edit = await screen.findAllByRole('button', { name: /^(Edit|Change)/ });
  fireEvent.click(edit[0]!);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Typed for the first' } });
  fireEvent.click(edit[1]!);
  await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Test Product b'));
});
