// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LendingError, lending } from '../../../api/lending';
import { RetailError, businessToday, retail, type Sale } from '../../../api/retail';
import { APP_UPDATING } from '../../../api/retail-errors';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { savings } from '../../../api/savings';
import { markSent, SENT_EARLIER_WORDS } from '../../../api/sent-keys';
import { mayForget, refusedForCertain } from '../../../offline/keep-entry';
import { RepaymentForm } from '../lending/actions';
import { MoneyForm } from '../lending/savings-forms';
import { StaffContext } from '../context';
import { AddManyForm } from './add-many';
import { blankCredit } from './credits-state';
import { EditSaleAction } from './edit-sale';
import { ReceiveBlindPage } from './goods-receive';
import { loadDraft, saveDraft } from './idempotency';
import { LandedCostNewPage } from './landed-cost-new';
import { blankLanded } from './landed-state';
import { OrderForm } from './orders';
import { blankBill, blankPayment } from './payables-state';
import { PurchaseOrderNewPage } from './purchase-order-form';
import { blankOrder, blankReceipt, blindLineFor, orderLineFor } from './purchasing-state';
import { QuotationForm } from './quotations';
import { RestockForm } from './restock';
import { SaleForm } from './sale';
import { PaySaleAction, WriteOffSaleAction } from './sale-actions';
import { SupplierBillNewPage } from './supplier-bill-new';
import { SupplierCreditNewPage } from './supplier-credit-new';
import { SupplierPaymentNewPage } from './supplier-payment-new';
import { TransferForm } from './transfer';
import { UsageForm } from './usage';

// Issue #1571: a form throws its Idempotency-Key away only when nothing sent under it can have been recorded. Every money form with a
// Clear or a Cancel, retail and lending. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20000 });

const admin = { ...mockMe('admin'), modules: ['retail', 'lending'], module_capabilities: { retail: ['purchasing'] } };
const BRANCH = admin.branches?.[0]?.id ?? '';
const ME = admin.user_id ?? '';
const today = businessToday();
const wait = { timeout: 8000 };
const WRONG = 'Something went wrong.';
const answered = (status: number, code?: string) => async () => ({ response: new Response(null, { status }), error: { code } });
/** As the API client does: the key is marked when the request goes, and the server answers 500. */
const down = async (...sent: unknown[]) => {
  await markSent(String(sent[2]), answered(500));
  throw new RetailError(WRONG, 500);
};

beforeEach(async () => {
  sessionStorage.clear();
  Object.assign(retail, createMockRetail());
  const read = await retail.capabilities();
  await retail.changeCapabilities({ purchasing: true }, read.version);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(node: ReactElement) {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: '/', component: () => node });
  const rest = createRoute({ getParentRoute: () => root, path: '$', component: () => null });
  const router = createRouter({ routeTree: root.addChildren([page, rest]), history: createMemoryHistory({ initialEntries: ['/'] }) });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: admin, branch: BRANCH }}>
        <RouterProvider router={router as never} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const bulb = async () => (await retail.listProducts({ query: 'P003' }))[0]!;
const loan = { id: 'ln-1', loan_no: 'LN-000001', currency: 'UGX', status: 'active' as const };
const account = { id: 'sa-1', account_no: 'SV-000001', currency: 'UGX', balance_minor: 80_000, available_minor: 80_000, status: 'active' as const };
const line = async () => ({ product: await bulb(), qty: '1', price: '100' });

const FORMS: { form: string; name: string; button?: string; draft: () => unknown; node: () => ReactElement }[] = [
  { form: 'a supplier payment', name: `supplier-payment:${ME}`, draft: () => ({ ...blankPayment('', BRANCH), amount: '100' }), node: () => <SupplierPaymentNewPage /> },
  { form: 'a supplier credit note', name: `supplier-credit:${ME}`, draft: () => blankCredit(today, 'b1'), node: () => <SupplierCreditNewPage /> },
  {
    form: 'a supplier invoice', name: `supplier-bill:${ME}`, node: () => <SupplierBillNewPage />,
    draft: () => ({ ...blankBill(today), lines: [{ receiptLineId: 'r1', receiptNo: 'GR-1', code: 'P003', description: 'Test bulb', unit: 'pc', unbilledQty: '1', receivedCostMinor: 100, ticked: true, qty: '1', price: '100' }] }),
  },
  { form: 'goods received', name: `goods-received:${ME}:blind`, draft: async () => ({ ...blankReceipt(BRANCH), lines: [blindLineFor(await bulb(), false, 'l1')] }), node: () => <ReceiveBlindPage /> },
  { form: 'a landed cost', name: `landed-cost:${ME}`, draft: () => ({ ...blankLanded(today), receipts: [{ id: 'g1', receiptNo: 'GR-1', supplierName: 'Test Supplier 01', receivedOn: today }] }), node: () => <LandedCostNewPage /> },
  { form: 'a purchase order', name: `purchase-order:${ME}`, button: 'Clear this order', draft: async () => ({ ...blankOrder(BRANCH), lines: [orderLineFor(await bulb(), false)] }), node: () => <PurchaseOrderNewPage /> },
  { form: 'a purchase', name: `restock:${ME}`, button: 'Clear this purchase', draft: async () => ({ supplierId: '', purchasedOn: today, method: 'cash', lines: [{ product: await bulb(), cost: '100', sell: '200', qtyByBranch: { [BRANCH]: '1' } }] }), node: () => <RestockForm /> },
  { form: 'a stock move', name: `transfer:${ME}:${BRANCH}`, draft: () => ({ toBranchId: 'elsewhere', transferDate: today, note: '', lines: [] }), node: () => <TransferForm fromBranchId={BRANCH} /> },
  { form: 'usage and damage', name: `usage:${ME}:${BRANCH}`, draft: () => ({ kind: 'used', reason: 'Test reason', lines: [] }), node: () => <UsageForm branchId={BRANCH} /> },
  {
    form: 'a customer order', name: `order:${ME}:${BRANCH}`, button: 'Clear this order', node: () => <OrderForm branchId={BRANCH} onSaved={() => undefined} />,
    draft: async () => ({ branchId: BRANCH, source: 'phone', phone: '', customerId: '', name: '', place: '', deliveryDate: today, fee: '', notes: '', lines: [await line()] }),
  },
  {
    form: 'a quotation', name: `quotation:${ME}:${BRANCH}`, button: 'Clear this quotation', node: () => <QuotationForm branchId={BRANCH} onSaved={() => undefined} />,
    draft: async () => ({ branchId: BRANCH, customerId: '', buyerName: '', buyerContact: '', validUntil: today, notes: '', lines: [await line()] }),
  },
  { form: 'a loan repayment', name: `lending-repay:${ME}:ln-1`, draft: () => ({ amount: '400', valueDate: today, method: 'cash', reference: '', startedOn: today }), node: () => <RepaymentForm loan={loan} onDone={() => undefined} /> },
  { form: 'a savings deposit', name: `savings-deposit:${ME}:sa-1`, draft: () => ({ amount: '400', method: 'cash', reference: '' }), node: () => <MoneyForm account={account} kind="deposit" /> },
];

describe('Clear', () => {
  it.each(FORMS)('$form: opened again after an answer that was not certain, it asks before it clears; settled, it clears', async ({ name, button = 'Clear this form', draft, node }) => {
    saveDraft(sessionStorage, name, { key: 'key-1', draft: await draft() });
    await markSent('key-1', () => Promise.reject(new TypeError('lost'))).catch(() => undefined);
    show(node());
    await screen.findByTestId('maybe-saved', undefined, wait);
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(screen.getByTestId('confirm-clear')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(loadDraft(sessionStorage, name, null).key).toBe('key-1');
    cleanup();
    await markSent('key-1', answered(422, 'idempotency_key_reused'));
    show(node());
    fireEvent.click(await screen.findByRole('button', { name: button }, wait));
    await waitFor(() => expect(loadDraft(sessionStorage, name, null).key).not.toBe('key-1'));
  });

  it.each([
    ...FORMS.map(({ form, name, button = 'Clear this form', node }) => ({ form, name, button, node })),
    { form: 'a sale', name: `sale:${ME}:${BRANCH}`, button: 'Start a new sale', node: () => <SaleForm branchId={BRANCH} onSaved={() => undefined} /> },
    { form: 'a list of items', name: `add-many:${ME}`, button: 'Start a new list', node: () => <AddManyForm /> },
  ])('$form: sent more than 6 days ago, with nothing typed left on the phone: it says to check it (#1734)', async ({ name, button, node }) => {
    sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key: 'key-1' }));
    sessionStorage.setItem('retail-draft-busy:' + name, '1');
    sessionStorage.setItem('bms-key-sent:key-1', String(-Date.now()));
    show(node());
    const says = await screen.findByTestId('maybe-saved', undefined, wait);
    expect(says.textContent).toContain(SENT_EARLIER_WORDS);
    // Among the rows of a form it may stand folded.
    fireEvent.click(within(says).getByRole('button', { name: button, hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear it', hidden: true }));
    await waitFor(() => expect(loadDraft(sessionStorage, name, null).key).not.toBe('key-1'));
    expect(sessionStorage.getItem('bms-key-sent:key-1')).toBeNull();
  });

  it('lets the person out of a form the server answers with an error each time, under a new key', async () => {
    const name = `lending-repay:${ME}:ln-1`;
    vi.spyOn(lending, 'repay').mockImplementation(down as never);
    show(<RepaymentForm loan={loan} onDone={() => undefined} />);
    fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /^Record repayment/ }));
    await screen.findByTestId('maybe-saved');
    const { key } = loadDraft(sessionStorage, name, null);
    fireEvent.click(screen.getByRole('button', { name: 'Clear this form' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear it' }));
    await waitFor(() => expect(loadDraft(sessionStorage, name, null).key).not.toBe(key));
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('');
  });

  it('asks while the error on the screen may hide a repayment that went through, also after a refusal of the second try', async () => {
    const repay = vi.spyOn(lending, 'repay').mockImplementationOnce(down as never).mockImplementationOnce((async (...sent: unknown[]) => {
      await markSent(String(sent[2]), answered(423, 'tenant_suspended'));
      throw new LendingError('Refused.', 423, 'tenant_suspended');
    }) as never);
    show(<RepaymentForm loan={loan} onDone={() => undefined} />);
    fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /^Record repayment/ }));
    await screen.findByTestId('maybe-saved');
    fireEvent.click(screen.getByRole('button', { name: /^Record repayment/ }));
    await screen.findByText('Refused.');
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
    expect(repay.mock.calls[1]?.[2]).toBe(repay.mock.calls[0]?.[2]);
  });

  it('asks on a savings deposit too, when Change goes back to the form', async () => {
    vi.spyOn(savings, 'deposit').mockRejectedValue(new LendingError(WRONG, 503));
    show(<MoneyForm account={account} kind="deposit" />);
    fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /^Review deposit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Confirm deposit/ }));
    await screen.findByText(WRONG);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
  });

  it('asks first on Sell after an error that may hide the sale', async () => {
    const name = `sale:${ME}:${BRANCH}`;
    saveDraft(sessionStorage, name, { key: 'key-1', draft: { branchId: BRANCH, method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', lines: [await line()] } });
    await markSent('key-1', async () => ({ response: new Response(null, { status: 500 }) }));
    show(<SaleForm branchId={BRANCH} />);
    fireEvent.click(await screen.findByRole('button', { name: /Clear this sale/ }, wait));
    expect(screen.getByTestId('confirm-clear')).toBeTruthy();
    expect(loadDraft(sessionStorage, name, null).key).toBe('key-1');
  });
});

const credit: Sale = { id: 's1', sale_no: 'S-000001', branch_id: BRANCH, sale_date: today, payment_method: 'credit', status: 'completed', buyer_name: 'Test Buyer 01', total_minor: 1200, paid_minor: 0, balance_minor: 1200, lines: [] };
const cash: Sale = { ...credit, payment_method: 'cash', paid_minor: 1200, balance_minor: 0, lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test item', qty: '1.000', unit_price_minor: 1200, line_total_minor: 1200 }] };
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('Cancel', () => {
  /** Sends the form as `fill` leaves it, cancels after a 5xx, opens it again and sends it once more. The two keys. */
  async function sentTwice(sent: ReturnType<typeof vi.fn>, form: { open: string; fill: () => void; send: string | RegExp; cancel: string }) {
    fireEvent.click(await screen.findByRole('button', { name: form.open }));
    form.fill();
    press(form.send);
    await screen.findByText(WRONG);
    press(form.cancel);
    press(form.open);
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
    press(form.send);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    return sent.mock.calls.map((c) => c[2] as string);
  }

  it('on a payment of a sale keeps the key after a 5xx, also when the form is opened and cancelled again', async () => {
    const paySale = vi.fn(down);
    Object.assign(retail, { paySale });
    show(<PaySaleAction sale={credit} read={{ dataUpdatedAt: 0 } as never} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
    fireEvent.change(screen.getByLabelText('Amount received'), { target: { value: '400' } });
    press('Save payment');
    await screen.findByText(WRONG);
    press('Cancel');
    press('Record payment');
    press('Cancel');
    press('Record payment');
    expect((screen.getByLabelText('Amount received') as HTMLInputElement).value).toBe('400');
    press('Save payment');
    await waitFor(() => expect(paySale).toHaveBeenCalledTimes(2));
    const keys = (paySale.mock.calls as unknown[][]).map((c) => c[2]);
    expect(keys[1]).toBe(keys[0]);
  });

  /** A server that keeps one payment for each key and answers the first with an error. */
  function keyedServer() {
    const paid = new Map<string, number>();
    const pay = async (_id: string, body: { amount_minor: number }, key: string) => {
      const first = paid.size === 0;
      if (!paid.has(key)) paid.set(key, body.amount_minor);
      if (first) return down(_id, body, key);
      await markSent(key, answered(200));
      return { sale_balance_minor: 400, amount_minor: body.amount_minor, allocations: [] };
    };
    return { paid, pay };
  }

  it('on a payment of a sale: a second payment of the same amount is recorded too, once the person says it is a new one', async () => {
    const { paid, pay } = keyedServer();
    Object.assign(retail, { paySale: pay });
    show(<PaySaleAction sale={credit} read={{ dataUpdatedAt: 0 } as never} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
    fireEvent.change(screen.getByLabelText('Amount received'), { target: { value: '400' } });
    press('Save payment');
    await screen.findByText(WRONG);
    press('Cancel');
    press('Record payment');
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
    press('This is a new payment');
    press('Clear it');
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    fireEvent.change(screen.getByLabelText('Amount received'), { target: { value: '400' } });
    press('Save payment');
    await waitFor(() => expect([...paid.values()]).toEqual([400, 400]));
  });

  it('on a write-off keeps the key after a 5xx', async () => {
    const writeOffSale = vi.fn(down);
    Object.assign(retail, { writeOffSale });
    show(<WriteOffSaleAction sale={credit} />);
    const fill = () => fireEvent.change(screen.getByLabelText(/^Why will this buyer/), { target: { value: 'Test buyer moved away' } });
    const keys = await sentTwice(writeOffSale, { open: 'Write off', fill, send: 'Write off', cancel: 'Keep the debt' });
    expect(keys[1]).toBe(keys[0]);
  });

  it('on an edited sale keeps the key after a 5xx', async () => {
    const editSale = vi.fn(down);
    Object.assign(retail, { editSale, checkPriceFloor: async () => ({ ok: true }) });
    show(<EditSaleAction sale={cash} />);
    const fill = () => {
      fireEvent.change(screen.getByLabelText('Selling price'), { target: { value: '1300' } });
      fireEvent.change(screen.getByLabelText('Why is it being changed?'), { target: { value: 'Wrong price typed' } });
    };
    const keys = await sentTwice(editSale, { open: 'Edit this sale', fill, send: /^Save the corrected sale/, cancel: 'Keep the sale as it is' });
    expect(keys[1]).toBe(keys[0]);
  });
});

describe('a key', () => {
  it('is thrown away only when nothing can have been recorded, or the person was told that it was', () => {
    expect(mayForget(null, 'k')).toBe(true);
    expect(mayForget(new LendingError('x', 422, 'validation_failed'), 'k')).toBe(true);
    expect(mayForget(new RetailError(APP_UPDATING, 503, 'app_updating'), 'k')).toBe(true);
    expect(mayForget(new RetailError('x', 422, 'idempotency_key_reused'), 'k')).toBe(true);
    for (const e of [new RetailError('x', 500), new LendingError('x', 503), new RetailError('x', 409, 'idempotency_in_progress'), new RetailError('x', 409, 'app_updating'), new TypeError('lost')]) {
      expect(mayForget(e, 'k')).toBe(false);
      expect(refusedForCertain(e)).toBe(false);
    }
  });
});
