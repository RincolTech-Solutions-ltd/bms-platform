// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Advance, Product, Sale } from '../api/retail';
import type { OutboxItem } from './outbox';

// The second slice of issue #1055 (ADR-152, FR-RET-112, NFR-OFF-14): a payment on a credit sale and on a customer's account,
// the reversal of an account payment, a price change, an advance and a repayment, made with no network, are each kept on the
// phone under the form's key, say so in the form's place, and are sent once when the phone is back online. The forms that
// keep an entry say so at the top before anything is typed. Every request fails as with no network. Fabricated names.

vi.setConfig({ testTimeout: 20000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));

const online = vi.fn();
const receipt = { id: 'r-1', receipt_no: 'RC00000001', customer_id: 'c1', branch_id: 'b1', amount_minor: 500, method: 'cash', paid_on: '2026-04-01', allocation: 'oldest_first', status: 'posted', allocations: [] };
vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  const called = (name: string) => (...a: unknown[]) => online(name, ...a);
  return {
    ...real,
    retail: {
      ...real.retail,
      createAdvance: called('createAdvance'),
      createRepayment: called('createRepayment'),
      editPrices: called('editPrices'),
      paySale: called('paySale'),
      payOnAccount: called('payOnAccount'),
      reverseAccountPayment: called('reverseAccountPayment'),
      priceHistory: () => new Promise(() => undefined),
      customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer 01', currency: 'UGX', balance_minor: 3000, version: 1 }),
      customerBalance: async () => ({ customer_id: 'c1', currency: 'UGX', balance_minor: 3000, open_sales: [{ sale_id: 's1', sale_no: 'RS-1', branch_id: 'b1', sale_date: '2026-04-01', balance_minor: 3000, total_minor: 3000 }] }),
      // Received at the person's own branch, so they may reverse it there.
      listAccountPayments: async () => ({ items: [{ ...receipt, branch_id: (await import('../api/retail-mock')).mockMe('admin').branches?.[0]?.id }] }),
      customerStatement: () => new Promise(() => undefined),
      listCustomerPage: async () => ({ items: [] }),
    },
  };
});

const { businessToday, daysBefore } = await import('../api/retail');
const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { AdvanceForm, RepaymentForm } = await import('../areas/staff/retail/advances');
const { Editing, PRICE_NOT_ON_PHONE, PRICE_WAITS, PriceForm } = await import('../areas/staff/retail/catalogue-products');
const { REVERSE_OFFLINE_BEFORE } = await import('../areas/staff/retail/account');
const { PaySaleAction } = await import('../areas/staff/retail/sale-actions');
const { AccountScreen } = await import('../areas/staff/retail/account');
const { CustomerPaymentScreen } = await import('../areas/staff/retail/customer-payment');
const { StocktakePage, COUNT_OFFLINE_BEFORE } = await import('../areas/staff/retail/stocktake');
const { OfflineProvider } = await import('./offline-context');
const { testOffline } = await import('./test-kit');

const admin = { ...mockMe('admin'), module_capabilities: { retail: ['customer_accounts'] } };
const uid = admin.user_id ?? '';
const branch = admin.branches?.[0]?.id ?? '';
const today = businessToday();

afterEach(() => {
  cleanup();
  online.mockReset();
  sessionStorage.clear();
});

function seed(name: string, key: string, draft: unknown) {
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key, draft }));
  // The mark the app keeps beside a draft somebody changed.
  sessionStorage.setItem(`retail-draft-busy:${name}`, '1');
}

/** A server that records each key once: a repeated key answers the same record. */
function server(refuse?: (item: OutboxItem) => { status: number; body: unknown } | undefined) {
  const recorded = new Map<string, string>();
  const sends: OutboxItem[] = [];
  return {
    sends,
    recorded,
    send: async (item: OutboxItem) => {
      sends.push(item);
      const no = refuse?.(item);
      if (no) return no;
      if (!recorded.has(item.key)) recorded.set(item.key, `rec-${recorded.size + 1}`);
      return { status: 201, body: { id: recorded.get(item.key) } };
    },
  };
}

function mount(form: ReactNode, offline: ReturnType<typeof testOffline>, prime?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'o1', name: 'Test Owner 01', kind: 'owner', active: true }]);
  prime?.(client);
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <OfflineProvider value={offline}>{form}</OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const advance = { id: 'a1', advance_no: 'RA00000001', party_name: 'Test Owner 01', branch_id: branch, principal_minor: 50000, balance_minor: 50000, business_date: today } as Advance;
const soap = { id: 'p1', code: 'TST-1', description: 'Test Soap', category: 'Test Soaps', unit: 'pc', sell_minor: 1500, cost_minor: 1000, version: 4, active: true } as Product;
const sale = { id: 's1', sale_no: 'RS-1', branch_id: branch, payment_method: 'credit', status: 'completed', total_minor: 3000, paid_minor: 0, balance_minor: 3000, sale_date: daysBefore(today, 2) } as Sale;

const submit = (name: string | RegExp) => {
  const button = screen.getAllByRole('button', { name: typeof name === 'string' ? new RegExp(`^${name}`) : name }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
  fireEvent.click(button);
};

const FORMS = [
  {
    kind: 'advance', path: '/api/v1/retail/advances', key: 'k-advance', save: 'Save advance', dated: true,
    seed: () => seed(`advance:${uid}:${branch}`, 'k-advance', { date: today, partyId: 'o1', takenById: '', principal: '50000', purpose: 'Test float' }),
    form: () => <AdvanceForm branchId={branch} />,
    fix: { to: '/staff/retail/advances/new' },
  },
  {
    kind: 'repayment', path: '/api/v1/retail/advances/a1/repayments', key: 'k-repayment', save: 'Save repayment', dated: true,
    seed: () => seed(`repayment:${uid}:${branch}`, 'k-repayment', { date: today, advanceId: 'a1', method: 'cash', amount: '20000' }),
    form: () => <RepaymentForm branchId={branch} />,
    prime: (client: QueryClient) => client.setQueryData(['retail', 'advances', 'open'], [advance]),
    fix: { to: '/staff/retail/advances/repay' },
  },
  {
    kind: 'sale-payment', path: '/api/v1/retail/sales/s1/payments', key: 'k-sale-payment', save: 'Save payment', dated: true,
    seed: () => seed(`sale-pay:${uid}:s1:part`, 'k-sale-payment', { amount: '1000', method: 'cash', paidOn: today }),
    form: () => <PaySaleAction sale={sale} read={{ data: undefined, dataUpdatedAt: 0 }} />,
    open: 'Record payment',
    fix: { to: '/staff/retail/sales/s1' },
  },
] as const;

describe('the second slice of entries kept on the phone (issue #1055)', () => {
  it.each(FORMS)('keeps the $kind on the phone, says so before it starts, and sends it once online', async (f) => {
    f.seed();
    const api = server();
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
    if ('open' in f) fireEvent.click(screen.getByRole('button', { name: f.open }));
    expect(screen.getByTestId('offline-form-note')).toBeTruthy();
    submit(f.save);
    await screen.findByTestId('kept-on-phone');
    expect(screen.getByText('Waiting to be sent')).toBeTruthy();
    expect(online).not.toHaveBeenCalled();

    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.entry?.kind).toBe(f.kind);
    expect(item?.entry?.path).toBe(f.path);
    expect(item?.key).toBe(f.key);
    const body = item?.entry?.body as Record<string, unknown>;
    // Dated by when it was made, never by the day it arrives (NFR-OFF-14).
    expect((body.offline as { occurred_at?: string }).occurred_at).toBe(item?.occurredAt);
    expect(body.business_date).toBeUndefined();
    expect(item?.entry?.fix).toMatchObject(f.fix);

    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    expect(api.sends.map((s) => s.key)).toEqual([f.key]);
    await waitFor(() => expect(screen.getByText('Sent. It is recorded.')).toBeTruthy());
  });

  it('a repayment kept from the page of one advance goes back to that page to be fixed, where its draft is (ADR-239)', async () => {
    const name = `repayment:${uid}:${branch}:a1`;
    seed(name, 'k-own', { date: today, advanceId: 'a1', method: 'cash', amount: '20000' });
    const offline = testOffline(admin, { online: false });
    mount(<RepaymentForm branchId={branch} advanceId="a1" />, offline, (client) => client.setQueryData(['retail', 'advances', 'open'], [advance]));
    submit('Save repayment');
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.key).toBe('k-own');
    expect(item?.entry?.fix).toMatchObject({ to: '/staff/retail/advances/repay', search: { advance: 'a1' }, draftName: name, draft: { amount: '20000' } });
  });

  it('keeps the day a sale payment was taken as chosen in the form (never re-dated)', async () => {
    const yesterday = daysBefore(today, 1);
    seed(`sale-pay:${uid}:s1:part`, 'k-chosen', { amount: '1000', method: 'cash', paidOn: yesterday });
    const offline = testOffline(admin, { online: false });
    mount(<PaySaleAction sale={sale} read={{ data: undefined, dataUpdatedAt: 0 }} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    submit('Save payment');
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect((item?.entry?.body as Record<string, unknown>).paid_on).toBe(yesterday);
  });

  it('keeps a price change with the version it was made against and no day, and sends it with If-Match', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<PriceForm product={soap} onSaved={() => undefined} onCancel={() => undefined} />, offline);
    expect(screen.getByTestId('offline-form-note').textContent).toContain('price change');
    expect(screen.getByText('The price history shows when the phone is back online.')).toBeTruthy();
    fireEvent.change(document.getElementById('price-sell') as HTMLInputElement, { target: { value: '1800' } });
    fireEvent.change(document.getElementById('price-reason') as HTMLInputElement, { target: { value: 'Test new price' } });
    submit('Save the new price');
    await screen.findByTestId('kept-on-phone');
    expect(online).not.toHaveBeenCalled();
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.entry?.kind).toBe('price');
    expect(item?.entry?.path).toBe('/api/v1/retail/products/p1/prices');
    expect(item?.entry?.headers).toEqual({ 'If-Match': '"4"' });
    const body = item?.entry?.body as Record<string, unknown>;
    expect(body.sell_minor).toBe(1800);
    // A price has no day: it goes as sent online.
    expect(body.offline).toBeUndefined();
    expect(item?.entry?.fix).toMatchObject({ to: '/staff/retail/catalogue/products', search: { price: 'p1' }, draft: { sell: '1800', reason: 'Test new price' } });
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    expect(api.sends.map((s) => s.entry?.headers?.['If-Match'])).toEqual(['"4"']);
  });

  it('opens a price change in the same form with Fix, without closing it first (issue #1844)', async () => {
    const offline = testOffline(admin, { online: false });
    const closed = vi.fn();
    mount(<PriceForm product={soap} onSaved={() => undefined} onCancel={closed} />, offline);
    fireEvent.change(document.getElementById('price-sell') as HTMLInputElement, { target: { value: '1800' } });
    fireEvent.change(document.getElementById('price-reason') as HTMLInputElement, { target: { value: 'Test new price' } });
    submit('Save the new price');
    await screen.findByTestId('kept-on-phone');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Fix' })));
    await screen.findByTestId('being-changed');
    expect((document.getElementById('price-sell') as HTMLInputElement).value.replace(/\D/g, '')).toBe('1800');
    expect(closed).not.toHaveBeenCalled();
  });

  it('shows a stale price change refused in plain words with Fix, and it never holds up a repayment after it', async () => {
    const api = server((item) => (item.entry?.kind === 'price' ? { status: 409, body: { code: 'version_conflict', detail: 'The resource changed since it was read; the current version is 5.' } } : undefined));
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<PriceForm product={soap} onSaved={() => undefined} onCancel={() => undefined} />, offline);
    fireEvent.change(document.getElementById('price-sell') as HTMLInputElement, { target: { value: '1800' } });
    fireEvent.change(document.getElementById('price-reason') as HTMLInputElement, { target: { value: 'Test new price' } });
    submit('Save the new price');
    await screen.findByTestId('kept-on-phone');
    cleanup();
    seed(`repayment:${uid}:${branch}`, 'k-after', { date: today, advanceId: 'a1', method: 'cash', amount: '20000' });
    mount(<RepaymentForm branchId={branch} />, offline, (client) => client.setQueryData(['retail', 'advances', 'open'], [advance]));
    submit('Save repayment');
    await screen.findByTestId('kept-on-phone');
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    const items = offline?.engine.snapshot().items ?? [];
    const price = items.find((i) => i.entry?.kind === 'price');
    const repayment = items.find((i) => i.entry?.kind === 'repayment');
    expect(price?.state).toBe('failed');
    expect(price?.error?.message).toContain('The price of this item was changed after this change was made on the phone');
    expect(repayment?.state).toBe('sent');
  });

  it('keeps an account payment and a reversal on the phone, each under its own key, and sends both once', async () => {
    seed(`account-payment:${uid}:c1`, 'k-account', { branchId: branch, amount: '1000', method: 'cash', paidOn: today, manual: false, rows: [] });
    const api = server();
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<CustomerPaymentScreen customerId="c1" />, offline);
    await screen.findByRole('button', { name: /^Save payment/ });
    expect(screen.getByTestId('offline-form-note').textContent).toContain('payment');
    submit('Save payment');
    await screen.findByTestId('kept-on-phone');
    cleanup();
    mount(<AccountScreen customerId="c1" me={admin} />, offline);
    // Before Reverse is pressed, it says the reversal is checked against the account when it is sent (ADR-152 decision 3).
    expect((await screen.findByTestId('reverse-offline-before')).textContent).toBe(REVERSE_OFFLINE_BEFORE);
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse payment RC00000001' }));
    fireEvent.change(screen.getByLabelText(/Why is it reversed/), { target: { value: 'Test wrong buyer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reverse this payment' }));
    await waitFor(() => expect(offline?.engine.snapshot().items.length).toBe(2));
    expect(online).not.toHaveBeenCalled();
    // Review of #1057: the reversal kept is not offered again, and the payment kept is said on the account.
    expect((await screen.findByTestId('reversal-waiting')).textContent).toContain('Reversal saved on this phone');
    expect(screen.queryByRole('button', { name: 'Reverse payment RC00000001' })).toBeNull();
    expect(screen.getByTestId('payments-waiting').textContent).toContain('saved on this phone and not sent yet');
    const items = offline?.engine.snapshot().items ?? [];
    const pay = items.find((i) => i.entry?.kind === 'account-payment');
    const reversal = items.find((i) => i.entry?.kind === 'payment-reversal');
    expect(pay?.key).toBe('k-account');
    expect(pay?.entry?.path).toBe('/api/v1/retail/customers/c1/payments');
    expect(reversal?.entry?.path).toBe('/api/v1/retail/customers/c1/payments/r-1/reverse');
    expect(reversal?.entry?.body).toEqual({ reason: 'Test wrong buyer' });
    expect(reversal?.key).not.toBe(pay?.key);
    expect(pay?.entry?.fix?.to).toBe('/staff/retail/credit-sales/pay/c1');
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    expect(api.recorded.size).toBe(2);
    expect(new Set(api.sends.map((s) => s.key)).size).toBe(2);
  });

  it('says on Count stock, before anything is counted, what is kept on the phone and what waits for the internet', async () => {
    const offline = testOffline(admin, { online: false });
    mount(<StocktakePage />, offline);
    expect(screen.getByTestId('count-offline-before').textContent).toBe(COUNT_OFFLINE_BEFORE);
  });

  // Review of #1057: offline, Change price opens from Items through Editing on the item as the phone's copy has it.
  const catalogue = (products: Product[]) => ({ pricesAsOf: new Date().toISOString(), products: { [branch]: products }, customers: [] });

  it('changes a price offline from Items on the phone copy, with the version that copy carries', async () => {
    const offline = testOffline(admin, { online: false, catalogue: catalogue([{ ...soap, version: 7 }]) });
    mount(<Editing id="p1" mode="price" onSaved={() => undefined} onCancel={() => undefined} onOpen={() => undefined} />, offline);
    await screen.findByTestId('offline-form-note');
    fireEvent.change(document.getElementById('price-sell') as HTMLInputElement, { target: { value: '1700' } });
    fireEvent.change(document.getElementById('price-reason') as HTMLInputElement, { target: { value: 'Test new price' } });
    submit('Save the new price');
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.entry?.headers).toEqual({ 'If-Match': '"7"' });
    expect(item?.branchId).toBe(branch);
    expect(online).not.toHaveBeenCalled();
  });

  it('says before anything is typed that an item without its version on the phone cannot be changed offline', async () => {
    const { version: _v, ...noVersion } = soap;
    const offline = testOffline(admin, { online: false, catalogue: catalogue([noVersion as Product]) });
    mount(<Editing id="p1" mode="price" onSaved={() => undefined} onCancel={() => undefined} onOpen={() => undefined} />, offline);
    expect((await screen.findByTestId('item-offline-before')).textContent).toBe(PRICE_NOT_ON_PHONE);
    expect(document.getElementById('price-sell')).toBeNull();
  });

  it('shows the earlier day left in an advance draft offline too, and sends it with its reason (issue #1864)', async () => {
    const day = daysBefore(today, 3);
    seed(`advance:${uid}:${branch}`, 'k-stale-day', { date: day, dateReason: 'Test late entry', partyId: 'o1', takenById: '', principal: '50000', purpose: '' });
    const offline = testOffline(admin, { online: false });
    mount(<AdvanceForm branchId={branch} />, offline);
    expect((document.getElementById('advance-date') as HTMLInputElement).value).toBe(day);
    submit('Save advance');
    await screen.findByTestId('kept-on-phone');
    const body = offline?.engine.snapshot().items[0]?.entry?.body as Record<string, unknown>;
    expect(body).toMatchObject({ business_date: day, date_reason: 'Test late entry' });
    expect((body.offline as { occurred_at?: string }).occurred_at).toBeTruthy();
  });

  it('counts a sale payment kept on the phone off what the sale still owes there (review of #1057)', async () => {
    seed(`sale-pay:${uid}:s1:full`, 'k-full', { amount: '3000', method: 'cash', paidOn: today });
    const offline = testOffline(admin, { online: false });
    mount(<PaySaleAction sale={sale} read={{ data: undefined, dataUpdatedAt: 0 }} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as paid' }));
    submit('Mark as paid');
    await waitFor(() => expect(offline?.engine.snapshot().items.length).toBe(1));
    // The whole balance waits on the phone: no second payment is offered, and the sale says what waits.
    expect((await screen.findByTestId('sale-payment-waiting')).textContent).toContain('saved on this phone');
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
  });

  it('never says a refused sale payment is waiting, nor counts it off the balance (third review of #1057)', async () => {
    seed(`sale-pay:${uid}:s1:part`, 'k-refused', { amount: '1000', method: 'cash', paidOn: today });
    const api = server(() => ({ status: 422, body: { code: 'sale_not_payable', detail: 'Only a completed credit sale takes payments.' } }));
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<PaySaleAction sale={sale} read={{ data: undefined, dataUpdatedAt: 0 }} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    submit('Save payment');
    await screen.findByTestId('sale-payment-waiting');
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    expect(offline?.engine.snapshot().items[0]?.state).toBe('failed');
    await waitFor(() => expect(screen.queryByTestId('sale-payment-waiting')).toBeNull());
  });

  it('says before typing that a price change of the item already waits on the phone, and keeps no second one (fourth review of #1057)', async () => {
    const offline = testOffline(admin, { online: false });
    mount(<PriceForm product={soap} onSaved={() => undefined} onCancel={() => undefined} />, offline);
    fireEvent.change(document.getElementById('price-sell') as HTMLInputElement, { target: { value: '18000' } });
    fireEvent.change(document.getElementById('price-reason') as HTMLInputElement, { target: { value: 'Test typo' } });
    submit('Save the new price');
    await screen.findByTestId('kept-on-phone');
    cleanup();
    // The owner opens Change price again to put the typo right: it says the first change waits, and saves nothing.
    mount(<PriceForm product={soap} onSaved={() => undefined} onCancel={() => undefined} />, offline);
    expect(screen.getByTestId('price-waits').textContent).toBe(PRICE_WAITS);
    fireEvent.change(document.getElementById('price-sell') as HTMLInputElement, { target: { value: '1800' } });
    fireEvent.change(document.getElementById('price-reason') as HTMLInputElement, { target: { value: 'Test fix' } });
    submit('Save the new price');
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(offline?.engine.snapshot().items.length).toBe(1);
  });

  it('counts a repayment kept on the phone off what the advance still owes there (fourth review of #1057)', async () => {
    seed(`repayment:${uid}:${branch}`, 'k-first', { date: today, advanceId: 'a1', method: 'cash', amount: '30000' });
    const offline = testOffline(admin, { online: false });
    const prime = (client: QueryClient) => client.setQueryData(['retail', 'advances', 'open'], [advance]);
    mount(<RepaymentForm branchId={branch} />, offline, prime);
    submit('Save repayment');
    await screen.findByTestId('kept-on-phone');
    cleanup();
    seed(`repayment:${uid}:${branch}`, 'k-second', { date: today, advanceId: 'a1', method: 'cash', amount: '30000' });
    mount(<RepaymentForm branchId={branch} />, offline, prime);
    // 50,000 owed less the 30,000 kept: a second 30,000 is more than the 20,000 still owed here.
    expect(screen.getByRole('alert').textContent).toMatch(/more than the .*20,000 still owed/);
  });
});
