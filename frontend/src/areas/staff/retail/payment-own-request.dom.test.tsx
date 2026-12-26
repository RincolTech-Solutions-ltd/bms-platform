// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markDropped, type Me } from '../../../api/client';
import { RetailError, retail, type Advance, type Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';
import { RepaymentForm } from './advances';
import { CustomerPaymentScreen } from './customer-payment';
import { PaySaleAction } from './sale-actions';

// A payment form against its own request, a payment kept and since sent, and a day or shop nobody chose. Every seller has offline support,
// so these run with it, online. Fabricated names and amounts.

vi.setConfig({ testTimeout: 30_000 });
vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => vi.useRealTimers());

const admin = { ...mockMe('admin'), module_capabilities: { retail: ['customer_accounts'] } } as Me;
const [A = '', B = ''] = (admin.branches ?? []).map((b) => b.id ?? '');
type Kit = NonNullable<ReturnType<typeof testOffline>>;

let owes = 1000;
/** Set, a read of what is owed waits for it. */
let slowRead: Promise<void> | null = null;
let reads = 0;
const read = async <T,>(answer: () => T): Promise<T> => {
  reads += 1;
  if (slowRead) await slowRead;
  return answer();
};
const saleNow = (): Sale => ({ id: 's1', sale_no: 'RS-1', branch_id: A, payment_method: 'credit', status: 'completed', sale_date: '2026-04-01', total_minor: 1000, paid_minor: 1000 - owes, balance_minor: owes, lines: [] }) as Sale;
const paySale = vi.fn();
const payOnAccount = vi.fn();
const repay = vi.fn();
const refused = () => new RetailError('Test refusal', 503, 'test_refusal');

beforeEach(() => {
  vi.setSystemTime(new Date('2026-04-10T09:00:00Z'));
  sessionStorage.clear();
  owes = 1000;
  slowRead = null;
  reads = 0;
  vi.spyOn(retail, 'getSale').mockImplementation(() => read(saleNow));
  vi.spyOn(retail, 'customerBalance').mockImplementation(() => read(() => ({ customer_id: 'c1', currency: 'UGX', balance_minor: owes, open_sales: owes > 0 ? [{ sale_id: 's1', sale_no: 'RS-1', branch_id: A, sale_date: '2026-04-01', total_minor: 1000, balance_minor: owes }] : [] }) as never));
  vi.spyOn(retail, 'listAdvances').mockImplementation(() => read(() => [{ id: 'a1', advance_no: 'ADV-1', party_name: 'Test Owner 01', branch_id: A, principal_minor: 1000, balance_minor: owes }] as Advance[]));
  vi.spyOn(retail, 'customerAccount').mockResolvedValue({ customer_id: 'c1', name: 'Test Buyer 01', currency: 'UGX', balance_minor: 1000, version: 1 } as never);
  vi.spyOn(retail, 'listAccountPayments').mockResolvedValue({ items: [] } as never);
  vi.spyOn(retail, 'customerStatement').mockImplementation(() => new Promise(() => undefined));
  vi.spyOn(retail, 'listCustomerPage').mockResolvedValue({ items: [] } as never);
  vi.spyOn(retail, 'paySale').mockImplementation(paySale as never);
  vi.spyOn(retail, 'payOnAccount').mockImplementation(payOnAccount as never);
  vi.spyOn(retail, 'createRepayment').mockImplementation(repay as never);
});
afterEach(() => {
  cleanup();
  [paySale, payOnAccount, repay].forEach((f) => f.mockReset());
  vi.restoreAllMocks();
});

function SaleOnScreen() {
  const sale = useQuery({ queryKey: ['retail', 'sale', 's1'], queryFn: () => retail.getSale('s1') });
  return sale.data ? <PaySaleAction sale={sale.data} read={sale} /> : null;
}

/** The server the outbox sends to: it takes the amount off what is owed. */
const takes = async (item: { totalMinor: number }) => {
  owes -= item.totalMinor;
  return { status: 201, body: { id: 'p1' } };
};
const kit = (online: boolean): Kit => testOffline(admin, { online, deps: { send: takes } }) as Kit;

function mount(screenOf: ReactNode, offline: Kit, branch = A) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' }, mutations: { networkMode: 'always' } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}><OfflineProvider value={offline}>{screenOf}</OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const box = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(box(id), { target: { value } });
const press = (name: RegExp) => {
  const button = screen.getAllByRole('button', { name }).find((b) => b.getAttribute('type') === 'submit') as HTMLElement;
  fireEvent.click(button);
};
/** A minute later, so a read after this is later than what came before. */
const later = (to = new Date(Date.now() + 60_000)) => act(async () => {
  vi.setSystemTime(to);
  window.dispatchEvent(new Event('focus'));
});
const held = <T,>() => {
  let answer!: (value: T) => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<T>((yes, no) => { answer = yes; fail = no; });
  return { promise, answer, fail };
};
const inFlight = (offline: Kit) => waitFor(() => expect(offline.engine.snapshot().formHeld).toHaveLength(1));

// Its form is on Record payment (issue #1510), which goes back to a list once the payment is saved.
const openAccountPay = async (offline: Kit, branch = A) => {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: '/pay', component: () => <CustomerPaymentScreen customerId="c1" /> });
  const list = createRoute({ getParentRoute: () => root, path: '/staff/retail/credit-sales', component: () => <p>The list</p> });
  const router = createRouter({ routeTree: root.addChildren([page, list]), history: createMemoryHistory({ initialEntries: ['/pay'] }) });
  mount(<RouterProvider router={router as never} />, offline, branch);
  await waitFor(() => expect(box('pay-amount')).toBeTruthy());
};

describe('a payment on one sale', () => {
  const open = async (offline: Kit, name = 'Record payment') => {
    mount(<SaleOnScreen />, offline);
    fireEvent.click(await screen.findByRole('button', { name }));
  };

  it('keeps the amount typed while its request is on its way and after an error, so the second press sends the same', async () => {
    const first = held<never>();
    paySale.mockReturnValueOnce(first.promise).mockResolvedValue({ sale_balance_minor: 200, payment: { amount_minor: 800 } });
    const offline = kit(true);
    await open(offline);
    type('pay-s1-amount', '800');
    press(/^Save payment/);
    await inFlight(offline);
    expect(box('pay-s1-amount').value).toBe('800');
    expect(screen.getByText(/Still owes/).textContent).toContain('1,000');
    expect(screen.queryByTestId('sale-payment-waiting')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => first.fail(refused()));
    await screen.findByText('Test refusal');
    expect(box('pay-s1-amount').value).toBe('800');
    press(/^Save payment/);
    await waitFor(() => expect(paySale).toHaveBeenCalledTimes(2));
    expect(paySale.mock.calls.map((c) => c[1].amount_minor)).toEqual([800, 800]);
    expect(paySale.mock.calls[1]?.[2]).toBe(paySale.mock.calls[0]?.[2]);
  });

  it('stays open while Mark as paid is on its way, and shows the refusal', async () => {
    const first = held<never>();
    paySale.mockReturnValueOnce(first.promise);
    const offline = kit(true);
    await open(offline, 'Mark as paid');
    press(/^Mark as paid/);
    await inFlight(offline);
    expect(box('pay-s1-amount').value).toBe('1,000');
    await act(async () => first.fail(refused()));
    expect(await screen.findByText('Test refusal')).toBeTruthy();
  });

  it('never changes a typed amount when the balance falls below it: it says so and saves nothing', async () => {
    const offline = kit(true);
    await open(offline);
    type('pay-s1-amount', '800');
    owes = 300;
    paySale.mockRejectedValueOnce(new RetailError('Too much', 422, 'payment_exceeds_balance'));
    press(/^Save payment/);
    await waitFor(() => expect(screen.getByText(/Still owes/).textContent).toContain('300'));
    expect(box('pay-s1-amount').value).toBe('800');
    expect(screen.getByText(/This sale owes only/)).toBeTruthy();
    press(/^Save payment/);
    expect(paySale).toHaveBeenCalledTimes(1);
  });

  it('takes a kept payment off until the sale is read again after it was sent', async () => {
    const offline = kit(false);
    await open(offline);
    type('pay-s1-amount', '800');
    press(/^Save payment/);
    await screen.findByTestId('kept-on-phone');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByTestId('sale-payment-waiting').textContent).toContain('800');
    const before = reads;
    const slow = held<void>();
    slowRead = slow.promise;
    await later();
    offline.connectivity.set(true);
    await act(async () => { await offline.engine.syncNow(); });
    expect(offline.engine.snapshot().items[0]?.state).toBe('sent');
    await waitFor(() => expect(reads).toBe(before + 1));
    // The read is still on its way: the money is said, and only what is left is offered.
    expect(screen.getByTestId('payment-sent').textContent).toContain('800');
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(box('pay-s1-amount').value).toBe('200');
    await later();
    await act(async () => slow.answer());
    await waitFor(() => expect(screen.queryByTestId('payment-sent')).toBeNull());
    expect(box('pay-s1-amount').value).toBe('200');
  });

  it('does not take a first read that left before the payment was sent as the new figure, and reads once more', async () => {
    const offline = kit(false);
    await open(offline);
    type('pay-s1-amount', '800');
    press(/^Save payment/);
    await screen.findByTestId('kept-on-phone');
    cleanup();
    // Opened again on a weak line: the server answers what was owed before the payment, after it was sent.
    const old = saleNow();
    const slow = held<Sale>();
    vi.mocked(retail.getSale).mockImplementationOnce(() => slow.promise);
    mount(<SaleOnScreen />, offline);
    offline.connectivity.set(true);
    await act(async () => { await offline.engine.syncNow(); });
    const again = held<void>();
    slowRead = again.promise;
    const before = reads;
    await later();
    await act(async () => slow.answer(old));
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
    expect(box('pay-s1-amount').value).toBe('200');
    expect(screen.getByTestId('payment-sent')).toBeTruthy();
    await waitFor(() => expect(reads).toBe(before + 1));
    await later();
    await act(async () => again.answer());
    await waitFor(() => expect(screen.queryByTestId('payment-sent')).toBeNull());
    expect(box('pay-s1-amount').value).toBe('200');
    expect(reads).toBe(before + 1);
  });

  it('takes a sent payment off once, also when the clock of the phone is put back', async () => {
    const offline = kit(false);
    await open(offline);
    type('pay-s1-amount', '300');
    press(/^Save payment/);
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    offline.connectivity.set(true);
    const slow = held<void>();
    slowRead = slow.promise;
    await act(async () => { await offline.engine.syncNow(); });
    await later(new Date('2026-04-10T07:00:00Z'));
    await act(async () => slow.answer());
    await waitFor(() => expect(screen.queryByTestId('payment-sent')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(box('pay-s1-amount').value).toBe('700');
  });

  it('sends the same day again after an error, also past midnight, and today after a refusal', async () => {
    vi.setSystemTime(new Date('2026-04-10T20:50:00Z'));
    paySale.mockRejectedValueOnce(refused()).mockRejectedValueOnce(new RetailError('Refused', 422, 'validation_failed')).mockResolvedValue({ sale_balance_minor: 200, payment: { amount_minor: 800 } });
    await open(kit(true));
    type('pay-s1-amount', '800');
    press(/^Save payment/);
    await screen.findByText('Test refusal');
    await later(new Date('2026-04-10T21:10:00Z'));
    press(/^Save payment/);
    await screen.findByText('Refused');
    press(/^Save payment/);
    await waitFor(() => expect(paySale).toHaveBeenCalledTimes(3));
    expect(paySale.mock.calls.map((c) => c[1].paid_on)).toEqual(['2026-04-10', '2026-04-10', '2026-04-11']);
  });

  const sentDay = async () => {
    paySale.mockResolvedValue({ sale_balance_minor: 0, payment: { amount_minor: 1000 } });
    press(/^Save payment/);
    await waitFor(() => expect(paySale).toHaveBeenCalledTimes(1));
    return paySale.mock.calls[0]?.[1].paid_on;
  };

  it('is dated the day it is saved when the form was left open past midnight', async () => {
    vi.setSystemTime(new Date('2026-04-10T20:50:00Z'));
    await open(kit(true));
    type('pay-s1-amount', '800');
    await later(new Date('2026-04-10T21:10:00Z'));
    expect(await sentDay()).toBe('2026-04-11');
  });

  it('is dated today when the form was only looked at yesterday, also one kept by an older app', async () => {
    sessionStorage.setItem(`retail-draft:sale-pay:${admin.user_id ?? ''}:s1:part`, JSON.stringify({ key: 'k-old', draft: { amount: '1000', method: 'cash', paidOn: '2026-04-09' } }));
    await open(kit(true));
    cleanup();
    await later(new Date('2026-04-11T09:00:00Z'));
    await open(kit(true));
    expect(await sentDay()).toBe('2026-04-11');
  });

  it('keeps a day that was chosen, past midnight and when the form is opened again', async () => {
    await open(kit(true));
    type('pay-s1-date', '2026-04-08');
    cleanup();
    await later(new Date('2026-04-11T09:00:00Z'));
    await open(kit(true));
    expect(await sentDay()).toBe('2026-04-08');
  });
});

describe('a payment on account', () => {
  const open = openAccountPay;

  it('does not count its own request, for a part or the whole', async () => {
    for (const amount of ['800', '1000']) {
      const first = held<never>();
      payOnAccount.mockReturnValueOnce(first.promise);
      const offline = kit(true);
      await open(offline);
      type('pay-amount', amount);
      press(/^Save payment/);
      await inFlight(offline);
      expect(screen.queryByTestId('payments-waiting')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText(/^Up to/).textContent).toContain('1,000');
      await act(async () => first.fail(refused()));
      await screen.findByText('Test refusal');
      expect(box('pay-amount').value.replace(',', '')).toBe(amount);
      cleanup();
      sessionStorage.clear();
    }
  });

  it('takes a kept payment off until the balance is read again after it was sent', async () => {
    const offline = kit(false);
    await open(offline);
    type('pay-amount', '800');
    press(/^Save payment/);
    fireEvent.click(await screen.findByRole('button', { name: 'Take another payment' }));
    expect(screen.getByText(/^Up to/).textContent).toContain('200');
    const before = reads;
    const slow = held<void>();
    slowRead = slow.promise;
    await later();
    offline.connectivity.set(true);
    await act(async () => { await offline.engine.syncNow(); });
    await waitFor(() => expect(reads).toBe(before + 1));
    expect(screen.getByText(/^Up to/).textContent).toContain('200');
    expect(screen.getByTestId('payment-sent').textContent).toContain('800');
    await later();
    await act(async () => slow.answer());
    await waitFor(() => expect(screen.queryByTestId('payment-sent')).toBeNull());
    expect(screen.getByText(/^Up to/).textContent).toContain('200');
  });

  it('takes the day and the shop of now when nobody chose them, and keeps them when somebody did', async () => {
    payOnAccount.mockResolvedValue({ receipt_no: 'RC-1', amount_minor: 100 });
    await open(kit(true));
    cleanup();
    await later(new Date('2026-04-11T09:00:00Z'));
    await open(kit(true), B);
    type('pay-amount', '100');
    press(/^Save payment/);
    await waitFor(() => expect(payOnAccount).toHaveBeenCalledTimes(1));
    expect(payOnAccount.mock.calls[0]?.[1]).toMatchObject({ branch_id: B, paid_on: '2026-04-11' });
    await screen.findByText('The list');
    cleanup();
    await open(kit(true), B);
    expect(box('pay-amount').value).toBe('');
    type('pay-branch', A);
    type('pay-date', '2026-04-08');
    cleanup();
    await later(new Date('2026-04-12T09:00:00Z'));
    await open(kit(true), B);
    type('pay-amount', '100');
    press(/^Save payment/);
    await waitFor(() => expect(payOnAccount).toHaveBeenCalledTimes(2));
    expect(payOnAccount.mock.calls[1]?.[1]).toMatchObject({ branch_id: A, paid_on: '2026-04-08' });
  });
});

describe('a second entry under the key of one on the phone (issue #1558)', () => {
  const open = openAccountPay;

  /** A payment is on its way, the page is left and opened again, and then the answer is lost. */
  const reopened = async (amount = '800') => {
    const first = held<never>();
    payOnAccount.mockReturnValueOnce(first.promise);
    const offline = kit(true);
    await open(offline);
    type('pay-amount', amount);
    press(/^Save payment/);
    await inFlight(offline);
    cleanup();
    await open(offline);
    expect(box('pay-amount').value).toBe(amount);
    offline.connectivity.set(false);
    await act(async () => first.fail(markDropped(new TypeError('Failed to fetch'))));
    await waitFor(() => expect(offline.engine.snapshot().formHeld).toHaveLength(0));
    return offline;
  };

  it('says that it was not saved, keeps what was typed, and saves it when it is saved again', async () => {
    const offline = await reopened();
    type('pay-amount', '150');
    press(/^Save payment/);
    expect((await screen.findByText(/^Not saved/)).textContent).toMatch(/Payment, Test Buyer 01, UGX.800/);
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
    expect(box('pay-amount').value).toBe('150');
    expect(offline.engine.snapshot().items.map((i) => i.totalMinor)).toEqual([800]);
    press(/^Save payment/);
    expect((await screen.findByTestId('kept-on-phone')).textContent).toMatch(/UGX.150/);
    const items = offline.engine.snapshot().items;
    expect(items.map((i) => i.totalMinor).sort()).toEqual([150, 800]);
    expect(new Set(items.map((i) => i.key)).size).toBe(2);
  });

  it('keeps one entry when the same one is saved again', async () => {
    const offline = await reopened('400');
    press(/^Save payment/);
    expect((await screen.findByTestId('kept-on-phone')).textContent).toMatch(/UGX.400/);
    expect(offline.engine.snapshot().items).toHaveLength(1);
  });

  it('sends the same shop again after an error, and starts afresh when the server says the key was used', async () => {
    payOnAccount.mockRejectedValueOnce(refused()).mockRejectedValueOnce(new RetailError('Used', 422, 'idempotency_key_reused')).mockResolvedValue({ receipt_no: 'RC-1', amount_minor: 100 });
    const offline = kit(true);
    await open(offline);
    type('pay-amount', '100');
    press(/^Save payment/);
    await screen.findByText('Test refusal');
    cleanup();
    await open(offline, B);
    press(/^Save payment/);
    await screen.findByText(/the form has been reset/);
    expect(box('pay-amount').value).toBe('');
    type('pay-amount', '100');
    press(/^Save payment/);
    await waitFor(() => expect(payOnAccount).toHaveBeenCalledTimes(3));
    const [one, two, three] = payOnAccount.mock.calls;
    expect([one?.[1], one?.[2]]).toEqual([two?.[1], two?.[2]]);
    expect(three?.[1]).toMatchObject({ branch_id: B });
    expect(three?.[2]).not.toBe(one?.[2]);
  });
});

describe('a repayment of an advance', () => {
  const owed = () => screen.getByText(/Still owed on this advance/).textContent;
  const open = async (offline: Kit) => {
    mount(<RepaymentForm branchId={A} advanceId="a1" />, offline);
    await screen.findByText(/Still owed on this advance/);
  };

  it('does not count its own request', async () => {
    const first = held<never>();
    repay.mockReturnValueOnce(first.promise);
    const offline = kit(true);
    await open(offline);
    type('repay-amount', '800');
    press(/^Save repayment/);
    await inFlight(offline);
    expect(owed()).toContain('1,000');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => first.fail(refused()));
    await screen.findByText('Test refusal');
  });

  it('takes a kept one off until the advances are read again after it was sent', async () => {
    const offline = kit(false);
    await open(offline);
    type('repay-amount', '800');
    press(/^Save repayment/);
    fireEvent.click(await screen.findByRole('button', { name: 'Record another' }));
    fireEvent.change(box('repay-advance'), { target: { value: 'a1' } });
    const before = reads;
    const slow = held<void>();
    slowRead = slow.promise;
    await later();
    offline.connectivity.set(true);
    await act(async () => { await offline.engine.syncNow(); });
    await waitFor(() => expect(reads).toBe(before + 1));
    expect(owed()).toContain('200');
    expect(screen.getByTestId('payment-sent').textContent).toContain('800');
    await later();
    await act(async () => slow.answer());
    await waitFor(() => expect(owed()).toContain('200'));
  });

  it('keeps one repayment of an earlier day when it is saved again offline, and says so when the day is another', async () => {
    for (const day of ['2026-04-08', '2026-04-07']) {
      const first = held<never>();
      repay.mockReturnValueOnce(first.promise);
      const offline = kit(true);
      await open(offline);
      type('repay-amount', '400');
      type('repay-date', '2026-04-08');
      if (box('repay-date-reason')) type('repay-date-reason', 'Test reason');
      press(/^Save repayment/);
      await inFlight(offline);
      expect(repay.mock.calls.at(-1)?.[1]).toMatchObject({ paid_on: '2026-04-08' });
      cleanup();
      await open(offline);
      type('repay-date', day);
      offline.connectivity.set(false);
      await act(async () => first.fail(markDropped(new TypeError('Failed to fetch'))));
      await waitFor(() => expect(offline.engine.snapshot().formHeld).toHaveLength(0));
      press(/^Save repayment/);
      if (day === '2026-04-08') await screen.findByTestId('kept-on-phone');
      else await screen.findByText(/^Not saved/);
      expect(offline.engine.snapshot().items).toHaveLength(1);
      cleanup();
      sessionStorage.clear();
    }
  });
});

describe('a payment the server had already, its answer lost', () => {
  /** The outbox sends it again under its key: the server gives the same record, and what is owed does not change. */
  const again = () => testOffline(admin, { online: false, deps: { send: async () => ({ status: 201, body: { id: 'p1' } }) } }) as Kit;
  /** Sends it, and answers the read that follows only once the sync is over, with the figures the screen has already. */
  const sentThenRead = async (offline: Kit) => {
    const slow = held<void>();
    slowRead = slow.promise;
    const before = reads;
    offline.connectivity.set(true);
    await act(async () => { await offline.engine.syncNow(); });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(screen.getByTestId('payment-sent').textContent).toContain('300');
    await later();
    await act(async () => slow.answer());
    await waitFor(() => expect(screen.queryByTestId('payment-sent')).toBeNull());
  };

  it('comes off once on a sale', async () => {
    const offline = again();
    mount(<SaleOnScreen />, offline);
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
    type('pay-s1-amount', '300');
    press(/^Save payment/);
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    await sentThenRead(offline);
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(box('pay-s1-amount').value).toBe('1,000');
  });

  it('comes off once on an account', async () => {
    const offline = again();
    await openAccountPay(offline);
    type('pay-amount', '300');
    press(/^Save payment/);
    fireEvent.click(await screen.findByRole('button', { name: 'Take another payment' }));
    await sentThenRead(offline);
    expect(screen.getByText(/^Up to/).textContent).toContain('1,000');
  });

  it('comes off once on an advance', async () => {
    const offline = again();
    mount(<RepaymentForm branchId={A} advanceId="a1" />, offline);
    await screen.findByText(/Still owed on this advance/);
    type('repay-amount', '300');
    press(/^Save repayment/);
    fireEvent.click(await screen.findByRole('button', { name: 'Record another' }));
    fireEvent.change(box('repay-advance'), { target: { value: 'a1' } });
    await sentThenRead(offline);
    expect(screen.getByText(/Still owed on this advance/).textContent).toContain('1,000');
  });
});
