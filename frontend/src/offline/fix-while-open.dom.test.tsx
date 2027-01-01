// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { RetailError, businessToday, daysBefore, retail, type Product, type Sale } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { router as appRouter } from '../app/router';
import { tabWork } from '../app/tab-work';
import { StaffContext } from '../areas/staff/context';
import { AddAdvanceScreen, RepayAdvanceScreen } from '../areas/staff/retail/advances';
import { AddBankingScreen } from '../areas/staff/retail/banking';
import { PriceForm, priceFixName } from '../areas/staff/retail/catalogue-products';
import { COUNT_FIX_DRAFT, countKey, writeCount } from '../areas/staff/retail/count-save-state';
import { CustomerPaymentScreen } from '../areas/staff/retail/customer-payment';
import { RecordExpenseScreen } from '../areas/staff/retail/expenses';
import { saveDraft, sayRestored } from '../areas/staff/retail/idempotency';
import { RestockPage } from '../areas/staff/retail/restock';
import { PaySaleAction, PaymentsNotSaved, payDraftOf } from '../areas/staff/retail/sale-actions';
import { AddSavingsScreen } from '../areas/staff/retail/savings';
import { StocktakePage } from '../areas/staff/retail/stocktake';
import { MoveStock } from '../areas/staff/retail/transfer';
import { DoneToast } from '../areas/staff/retail/toast';
import { UsagePage } from '../areas/staff/retail/usage';
import { AddWithdrawalScreen } from '../areas/staff/retail/withdrawals';
import { ENTRY_ANSWER_MS, NoAnswer, rememberOnline } from './connectivity';
import { offlineEntry, type EntrySpec } from './entries';
import { applyOutcome, classifyEntry } from './outbox';
import { EntryState } from './entry-state';
import { OfflineProvider, useOutbox } from './offline-context';
import { testOffline } from './test-kit';

// Review of #1818 (issue #1815): Fix is tapped in the list behind the dot while the page of the form is already open, so its draft is written after the
// page was drawn. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

const me = { ...mockMe('admin'), module_capabilities: { retail: ['customer_accounts'] } } as Me;
const [branch = '', other = ''] = (me.branches ?? []).map((b) => b.id ?? '');
const uid = me.user_id ?? '';
const today = businessToday();
const product = { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100, sell_minor: 100, cost_minor: 60, version: 3 } as unknown as Product;
const sale = { id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: daysBefore(today, 1), status: 'completed', payment_method: 'credit', total_minor: 900, sale_balance_minor: 900, balance_minor: 900, paid_minor: 0, lines: [] } as unknown as Sale;
const online = vi.fn(async () => ({ id: 'x1' }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  sessionStorage.clear();
  localStorage.clear();
  online.mockClear();
  rememberOnline(new Date(Date.now() - 3_600_000).toUTCString());
  Object.assign(retail, createMockRetail(), {
    createExpense: online, createWithdrawal: online, createBanking: online, createAdvance: online, createTransfer: online, createPurchase: online, createStocktake: online, createUsage: online,
    createRepayment: online, createSavings: online, paySale: online, editPrices: online,
    bankingExpected: async () => ({ business_date: today, cash_expected_minor: 400, banked_so_far_minor: 0 }), cashDaily: async () => ({ items: [] }), listOpenStocktakes: async () => [],
    listSuppliers: async () => [{ id: 's1', name: 'Test Supplier 01', active: true }],
    listAdvances: async () => [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }],
    getProduct: async () => product,
    // The counted item is on the sheet of the shop, or the sheet leaves it out once it is read.
    listStock: async () => [{ product_id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000' }],
  });
});
afterEach(cleanup);

function phoneOf(isOnline = false) {
  const phone = testOffline(me, { online: isOnline });
  if (!phone) throw new Error('they work offline');
  // Nothing goes before a test says so.
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  return Object.assign(phone, { items: () => phone.engine.snapshot().items });
}
type Phone = ReturnType<typeof phoneOf>;

const Waiting = () => <div>{useOutbox().items.map((i) => <div key={i.id} data-testid={`row-${i.id}`}><EntryState item={i} /></div>)}</div>;
/** The page with the list beside it, and a shop in use that Fix can switch, as in the staff layout. */
function Shell({ page, at, chosen }: { page: ReactElement; at: string; chosen: (id: string) => boolean | void }) {
  const [inUse, setInUse] = useState(at);
  return (
    <StaffContext.Provider value={{ me, branch: inUse, chooseBranch: (id) => { if (chosen(id) === false) return false; setInUse(id); return true; } }}>
      <Waiting />
      <div data-testid="page">{page}</div>
      <DoneToast />
    </StaffContext.Provider>
  );
}
let router: ReturnType<typeof createRouter>;
function open(phone: Phone, page: ReactElement, at = branch, chosen = vi.fn((_: string): boolean | void => undefined), address = '/staff/retail/stock') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'o1', name: 'Test Owner 01', kind: 'owner', active: true }, { id: 'o2', name: 'Test Owner 02', kind: 'owner', active: true }]);
  client.setQueryData(['retail', 'advances', 'open'], [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }]);
  router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [address] }) }) as never;
  render(
    <RouterContextProvider router={router as never}><QueryClientProvider client={client}><OfflineProvider value={phone}><Shell page={page} at={at} chosen={chosen} /></OfflineProvider></QueryClientProvider></RouterContextProvider>,
  );
  return chosen;
}
const page = () => within(screen.getByTestId('page'));
/** What the app says, whichever page is open. */
const toasts = () => [...document.querySelectorAll('.toast-words')].map((t) => t.textContent).join(' ');
const rowOf = (id: string) => screen.queryByTestId(`row-${id}`);
const fixOf = (id: string) => act(async () => void fireEvent.click(within(screen.getByTestId(`row-${id}`)).getByRole('button', { name: 'Fix' })));
const typed = (name: string, draft: object, key = 'k-typed') => {
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key, draft }));
  sessionStorage.setItem(`retail-draft-busy:${name}`, '1');
};
const submit = async (name: RegExp) => {
  const button = await waitFor(() => {
    const found = page().getAllByRole('button', { name }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    expect(found.disabled || found.getAttribute('aria-disabled') === 'true' || found.hasAttribute('data-not-ready')).toBe(false);
    return found;
  });
  await act(async () => void fireEvent.click(button));
};

/** A count of `at` that waits on the phone, or that the server refused. */
async function countOn(phone: Phone, at: string, refused = false, key = 'k-count') {
  const now = new Date();
  const entry = offlineEntry({
    kind: 'stocktake', key, scope: phone.scope, branchId: at, branchName: 'Test Shop', now, body: { branch_id: at, commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] },
    fix: { to: '/staff/retail/stocktake', draftName: COUNT_FIX_DRAFT, draft: { branchId: at, counts: { p1: '8' }, packCounts: {}, listed: ['p1'], done: ['p1'], madeAt: now.getTime(), onlineAsOf: new Date(now.getTime() - 60_000).toISOString() } },
  });
  await phone.store.putItem(refused ? { ...entry, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } } : entry);
  await act(() => phone.engine.load());
}
const counted = () => page().findByRole('button', { name: /\(1 counted\)/ });

describe('Fix of a stock count while Count stock is already open', () => {
  it.each([['another shop', other, false], ['another shop', other, true], ['the same shop', branch, false], ['the same shop', branch, true]])('of %s (%s, refused: %s) opens the sheet with what was counted', async (_, at, refused) => {
    const phone = phoneOf();
    await countOn(phone, at, refused);
    const chosen = open(phone, <StocktakePage />);
    await page().findByRole('button', { name: /\(0 counted\)/ });
    await fixOf('k-count');
    expect(await counted()).toBeTruthy();
    expect(chosen.mock.calls).toEqual(at === branch ? [] : [[at]]);
    if (refused) expect(phone.items()).toEqual([]);
    else expect(page().getByTestId('being-changed')).toBeTruthy();
    // Taken in by the sheet, so nothing waits for the next one that opens.
    expect(sessionStorage.getItem(`retail-draft:${COUNT_FIX_DRAFT}`)).toBeNull();
  });

  it('from Saved on this phone, right after it was saved, and again from the list', async () => {
    const phone = phoneOf();
    await countOn(phone, branch);
    open(phone, <StocktakePage />);
    await page().findByRole('button', { name: /\(0 counted\)/ });
    await fixOf('k-count');
    await counted();
    const save = async () => {
      await act(async () => void fireEvent.click(page().getByRole('button', { name: /Review the count/ })));
      await screen.findByTestId('count-phone-review');
      await act(async () => void fireEvent.click(page().getByRole('button', { name: 'Save the count' })));
      return screen.findByTestId('kept-on-phone');
    };
    const panel = await save();
    await act(async () => void fireEvent.click(within(panel).getByRole('button', { name: 'Fix' })));
    expect(await counted()).toBeTruthy();
    expect(page().getByTestId('being-changed')).toBeTruthy();
    await save();
    await fixOf(phone.items()[0]!.id);
    expect(await counted()).toBeTruthy();
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
    expect(phone.items()).toHaveLength(1);
  });
});

const line = { product, qty: '2' };
interface Form { form: string; kind: EntrySpec['kind']; name: string; draft: object; to: string; page: () => ReactElement; button: RegExp }
const FORMS: Form[] = [
  { form: 'an expense', kind: 'expense', name: `expense:${uid}:${branch}`, draft: { date: today, categoryId: 'c1', itemId: 'i1', partyId: 'o1', amount: '400', explanation: 'Test why' }, to: '/staff/retail/expenses/new', page: () => <RecordExpenseScreen />, button: /^Save expense/ },
  { form: 'a banking', kind: 'banking', name: `banking:${uid}:${branch}`, draft: { date: today, amount: '350', reference: 'Test ref' }, to: '/staff/retail/banking/new', page: () => <AddBankingScreen />, button: /^Save banking/ },
  { form: 'a withdrawal', kind: 'withdrawal', name: `withdrawal:${uid}:${branch}`, draft: { date: today, amount: '400', purpose: 'Test change' }, to: '/staff/retail/withdrawals/new', page: () => <AddWithdrawalScreen />, button: /^Save withdrawal/ },
  { form: 'a savings record', kind: 'savings', name: `savings:${uid}:${branch}`, draft: { date: today, amount: '', reason: '', other: '' }, to: '/staff/retail/savings/new', page: () => <AddSavingsScreen />, button: /^Save savings/ },
  { form: 'an advance', kind: 'advance', name: `advance:${uid}:${branch}`, draft: { date: today, partyId: 'o1', takenById: 'o2', principal: '400', purpose: 'Test trip' }, to: '/staff/retail/advances/new', page: () => <AddAdvanceScreen />, button: /^Save advance/ },
  { form: 'a repayment', kind: 'repayment', name: `repayment:${uid}:${branch}`, draft: { date: today, advanceId: 'a1', method: 'mobile_money', amount: '300' }, to: '/staff/retail/advances/repay', page: () => <RepayAdvanceScreen />, button: /^Save repayment/ },
  { form: 'a delivery', kind: 'purchase', name: `restock:${uid}`, draft: { supplierId: 's1', purchasedOn: today, method: 'credit', lines: [{ product, cost: '70', sell: '150', qtyByBranch: { [branch]: '5', [other]: '3' } }] }, to: '/staff/retail/restock', page: () => <RestockPage />, button: /^Save the purchase/ },
  { form: 'a stock move', kind: 'transfer', name: `transfer:${uid}:${branch}`, draft: { toBranchId: other, transferDate: today, note: 'Test note', lines: [line] }, to: '/staff/retail/transfer', page: () => <MoveStock />, button: /^(Move|Send|Save)/ },
  { form: 'damaged stock', kind: 'usage', name: `usage:${uid}:${branch}`, draft: { kind: 'damaged', reason: 'Test broken', lines: [line] }, to: '/staff/retail/usage', page: () => <UsagePage />, button: /^Record damage/ },
];
/** Another entry of the same form, waiting on the phone. */
async function anotherOf(phone: Phone, { kind, name, draft, to }: Pick<Form, 'kind' | 'name' | 'draft' | 'to'>) {
  await phone.store.putItem(offlineEntry({ kind, key: 'k-wait', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', body: { branch_id: branch }, now: new Date(), fix: { to, draftName: name, draft } }));
  await act(() => phone.engine.load());
}

/** A payment that waits on the phone, or that the server refused. */
async function paymentOf(phone: Phone, { kind, name, draft, to }: Pick<Form, 'kind' | 'name' | 'draft' | 'to'>, refused: boolean, key = 'k-wait') {
  const { amount, method } = draft as { amount: string; method: string };
  const path = kind === 'sale-payment' ? '/api/v1/retail/sales/sale-1/payments' : kind === 'account-payment' ? '/api/v1/retail/customers/c1/payments' : '/api/v1/retail/advances/a1/repayments';
  const entry = offlineEntry({ kind, key, path, scope: phone.scope, branchId: branch, branchName: 'Test Shop A', body: { branch_id: branch, amount_minor: Number(amount), method }, amountMinor: Number(amount), now: new Date(), fix: { to, draftName: name, draft } });
  await phone.store.putItem(refused ? { ...entry, state: 'failed', attempts: 1, error: { code: 'payment_exceeds_balance', message: 'Test refusal.' } } : entry);
  await act(() => phone.engine.load());
}

describe('Fix while the page of the form is open and something else stands in the place of the form', () => {
  it.each(FORMS)('$form: the page still says that the last one is saved', async (f) => {
    const phone = phoneOf(true);
    typed(f.name, f.draft);
    open(phone, f.page());
    await submit(f.button);
    await waitFor(() => expect(page().queryAllByRole('button', { name: f.button }).filter((b) => b.getAttribute('type') === 'submit')).toEqual([]));
    expect(online).toHaveBeenCalledTimes(1);
    await anotherOf(phone, f);
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
  });

  it.each(FORMS.flatMap((f) => [{ ...f, which: 'another one' }, { ...f, which: 'that same one' }]))('$form: one was just saved on this phone, and $which is fixed from the list', async ({ which, ...f }) => {
    const phone = phoneOf();
    typed(f.name, f.draft);
    open(phone, f.page());
    await submit(f.button);
    await page().findByTestId('kept-on-phone');
    if (which === 'another one') await anotherOf(phone, f);
    await fixOf(which === 'another one' ? 'k-wait' : 'k-typed');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
    expect(page().queryByTestId('kept-on-phone')).toBeNull();
  });

  it('an expense: the page still says that the last one was sent for approval', async () => {
    const phone = phoneOf(true);
    const f = FORMS[0]!;
    online.mockResolvedValueOnce({ approval_id: 'ap-1', status: 'pending', amount_minor: 400 } as never);
    typed(f.name, f.draft);
    open(phone, f.page());
    await submit(f.button);
    await page().findByRole('region', { name: 'Expense sent for approval' });
    await anotherOf(phone, f);
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
    expect(page().queryByRole('region', { name: 'Expense sent for approval' })).toBeNull();
  });

  it('a refused entry of another shop that the phone could not take off stays in the list, and the form of its shop is empty', async () => {
    const phone = phoneOf();
    const f = FORMS[0]!;
    await anotherOf(phone, f);
    await phone.store.putItem({ ...phone.items()[0]!, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
    await act(() => phone.engine.load());
    open(phone, f.page(), other);
    const takeBack = vi.spyOn(phone.engine, 'takeBack').mockRejectedValueOnce(new Error('full'));
    await fixOf('k-wait');
    expect(within(screen.getByTestId('row-k-wait')).getByRole('alert').textContent).toBe('This could not be changed. Try again.');
    expect(sessionStorage.getItem(`retail-draft:${f.name}`) ?? '').not.toContain('Test why');
    takeBack.mockRestore();
    await fixOf('k-wait');
    expect(phone.items()).toEqual([]);
    expect(await page().findByDisplayValue('400')).toBeTruthy();
  });

  // Issue #1770: another tab may have been first. Then only an entry that still stands as not recorded says that the tap changed nothing.
  it.each([['still not recorded', 'failed', true], ['waiting to be sent again', 'queued', false]] as const)('Fix that takes nothing off, of an entry that is %s', async (_, state, said) => {
    const phone = phoneOf();
    const f = FORMS[0]!;
    await anotherOf(phone, f);
    const refused = { ...phone.items()[0]!, state: 'failed' as const, attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } };
    await phone.store.putItem(refused);
    await act(() => phone.engine.load());
    open(phone, f.page(), other);
    vi.spyOn(phone.store, 'settle').mockImplementationOnce(async () => {
      await phone.store.putItem(state === 'failed' ? refused : { ...refused, state, attempts: 0, error: undefined });
      return undefined;
    });
    await fixOf('k-wait');
    expect(phone.items().map((i) => i.state)).toEqual([state]);
    expect(within(screen.getByTestId('row-k-wait')).queryByText('This could not be changed. Try again.') !== null).toBe(said);
  });

  it.each(['part', 'full'] as const)('a payment of a sale (%s): its page shows only the two buttons, or opens after Fix', async (way) => {
    const phone = phoneOf();
    const pay = { kind: 'sale-payment' as const, name: payDraftOf(uid, 'sale-1', way), draft: { amount: way === 'part' ? '300' : '900', method: 'cash', paidOn: today }, to: '/staff/retail/sales/sale-1' };
    await anotherOf(phone, pay);
    const salePage = <PaySaleAction sale={sale} read={{ dataUpdatedAt: Date.now() } as never} />;
    open(phone, salePage);
    expect(page().getByRole('button', { name: 'Record payment' })).toBeTruthy();
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
    expect(page().getByRole('form', { name: way === 'part' ? 'Record a payment' : 'Mark as paid' })).toBeTruthy();
    // The same when the page is opened by Fix.
    cleanup();
    open(phone, salePage);
    expect(await page().findByTestId('being-changed')).toBeTruthy();
    // And from Saved on this phone, which stands there while the sale still owes something.
    if (way === 'full') return;
    await submit(/^Save payment/);
    await act(async () => void fireEvent.click(within(await page().findByTestId('kept-on-phone')).getByRole('button', { name: 'Fix' })));
    expect(await page().findByTestId('being-changed')).toBeTruthy();
  });

  // Issue #1829: the panel stayed the one of the other way of paying, with its own draft and key, so saving sent that one.
  it.each([['part', 'full'], ['full', 'part']] as const)('a payment of a sale (%s), with the other form (%s) open: the form shows the payment that Fix was tapped on, and saving changes that one', async (way, before) => {
    const phone = phoneOf();
    const draft = { amount: way === 'part' ? '300' : '900', method: 'mobile_money', paidOn: today };
    await anotherOf(phone, { kind: 'sale-payment', name: payDraftOf(uid, 'sale-1', way), draft, to: '/staff/retail/sales/sale-1' });
    open(phone, <PaySaleAction sale={sale} read={{ dataUpdatedAt: Date.now() } as never} />);
    fireEvent.click(page().getByRole('button', { name: before === 'part' ? 'Record payment' : 'Mark as paid' }));
    const formOf = (which: 'part' | 'full') => page().queryByRole('form', { name: which === 'part' ? 'Record a payment' : 'Mark as paid' });
    expect(formOf(before)).toBeTruthy();
    if (before === 'part') fireEvent.change(page().getByLabelText(/^Amount/), { target: { value: '70' } });
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
    expect(formOf(way)).toBeTruthy();
    expect(formOf(before)).toBeNull();
    expect(page().getByRole('radio', { name: 'Mobile money' }).getAttribute('aria-checked')).toBe('true');
    if (way === 'part') expect(page().getByLabelText(/^Amount/)).toHaveProperty('value', '300');
    // What was typed in the other form is still that form's.
    if (before === 'part') expect(sessionStorage.getItem(`retail-draft:${payDraftOf(uid, 'sale-1', 'part')}`)).toContain('"70"');
    await submit(way === 'part' ? /^Save payment/ : /^Mark as paid/);
    await waitFor(() => expect(phone.items().map((i) => i.id)).not.toContain('k-wait'));
    expect(phone.items().map((i) => i.entry?.body)).toEqual([expect.objectContaining({ amount_minor: way === 'part' ? 300 : 900, method: 'mobile_money' })]);
  });

  // The form is closed by what the other way paid, and the page says why the payment that was being changed is not there any more.
  it('a payment of a sale being changed, and then the sale owes nothing more: the page says why the form went, until that payment is discarded', async () => {
    const COVERED = 'A payment of UGX 300 (cash) is not saved. Another payment that waits on this phone covers what this sale owes.';
    const CLOSED = 'A payment of UGX 300 (cash) is not saved. This sale owes nothing more.';
    const says = () => page().queryByTestId('payment-not-saved')?.querySelector('p')?.textContent ?? '';
    const phone = phoneOf();
    const read = { dataUpdatedAt: Date.now() } as never;
    const pay = { kind: 'sale-payment' as const, name: payDraftOf(uid, 'sale-1', 'part'), draft: { amount: '300', method: 'cash', paidOn: today }, to: '/staff/retail/sales/sale-1' };
    open(phone, <PaySaleAction sale={sale} read={read} />);
    fireEvent.click(page().getByRole('button', { name: 'Mark as paid' }));
    await submit(/^Mark as paid/);
    await waitFor(() => expect(phone.items()).toHaveLength(1));
    // Nothing is being changed yet, so nothing is said of it.
    expect(says()).toBe('');
    await paymentOf(phone, pay, false);
    expect(says()).toBe('');
    await fixOf('k-wait');
    expect(says()).toBe(COVERED);
    expect(page().queryByRole('form')).toBeNull();
    // The same when the server says that nothing is owed.
    cleanup();
    open(phone, <PaySaleAction sale={{ ...sale, balance_minor: 0 }} read={read} />);
    expect(says()).toBe(CLOSED);
    // While the sale owes, the form is there and the line is not.
    cleanup();
    await act(async () => void await phone.engine.takeBack(phone.items().find((i) => i.id !== 'k-wait')!.id, 'discarded'));
    open(phone, <PaySaleAction sale={sale} read={read} />);
    expect(says()).toBe('');
    cleanup();
    open(phone, <PaySaleAction sale={{ ...sale, balance_minor: 0 }} read={read} />);
    fireEvent.click(page().getByRole('button', { name: 'Discard' }));
    await act(async () => void fireEvent.click(page().getByRole('button', { name: 'Discard it' })));
    await waitFor(() => expect(phone.items()).toEqual([]));
    expect(says()).toBe('');
  });

  // Review of #1830: a refused payment left the list with Fix, and its form could not open. The page held it nowhere anybody could see.
  describe('a payment whose form cannot open, because nothing is owed any more', () => {
    const salePay = (way: 'part' | 'full', method: string) => ({
      kind: 'sale-payment' as const, name: payDraftOf(uid, 'sale-1', way), draft: { amount: way === 'part' ? '300' : '900', method, paidOn: today }, to: '/staff/retail/sales/sale-1',
    });
    const line = () => page().queryAllByTestId('payment-not-saved').map((e) => e.querySelector('p')?.textContent);
    const read = (more: object = {}) => ({ dataUpdatedAt: Date.now(), ...more }) as never;
    const paid = { ...sale, balance_minor: 0 };
    const press = (name: string) => act(async () => void fireEvent.click(page().getByRole('button', { name })));
    const said = (amount: number, way: string, why = 'This sale owes nothing more.') => `A payment of UGX ${amount} (${way}) is not saved. ${why}`;

    const CASES = (['part', 'full'] as const).flatMap((form) => ([['cash', 'cash'], ['mobile_money', 'mobile money'], ['bank', 'bank']] as const).flatMap(([method, way]) => [true, false].map((refused) => ({ form, method, way, refused }))));
    it.each(CASES)('sale ($form, $method, refused: $refused): Fix leaves it in the list and the page says so, also after a reload, until it is discarded', async ({ form, method, way, refused }) => {
      const phone = phoneOf();
      await paymentOf(phone, salePay(form, method), refused);
      open(phone, <PaySaleAction sale={paid} read={read()} />);
      await fixOf('k-wait');
      expect(phone.items().map((i) => i.id)).toEqual(['k-wait']);
      expect(rowOf('k-wait')).toBeTruthy();
      expect(page().queryByRole('form')).toBeNull();
      expect(line()).toEqual([said(form === 'part' ? 300 : 900, way)]);
      // The app was closed: what the tab held is gone, and the phone has it all the same.
      cleanup();
      sessionStorage.clear();
      open(phone, <PaySaleAction sale={paid} read={read()} />);
      expect(line()).toEqual([said(form === 'part' ? 300 : 900, way)]);
      await press('Discard');
      expect(phone.items()).toHaveLength(1);
      await press('Discard it');
      await waitFor(() => expect(phone.items()).toEqual([]));
      expect(line()).toEqual([]);
    });

    it('sale: with two of them each is named, and one that is only waiting its turn is not', async () => {
      const phone = phoneOf();
      await paymentOf(phone, salePay('part', 'cash'), true, 'k-1');
      await paymentOf(phone, salePay('full', 'bank'), true, 'k-2');
      await paymentOf(phone, salePay('part', 'mobile_money'), false, 'k-3');
      open(phone, <PaySaleAction sale={paid} read={read()} />);
      expect(line().sort()).toEqual([said(300, 'cash'), said(900, 'bank')]);
    });

    it.each(['part', 'full'] as const)('sale (%s): while it owes, the form of the refused one opens and the payment stays in the list, also while the sale is read again', async (form) => {
      const phone = phoneOf();
      await paymentOf(phone, salePay(form, 'bank'), true);
      let done = () => {};
      const Reading = () => {
        const [fetching, setFetching] = useState(true);
        done = () => setFetching(false);
        return <PaySaleAction sale={sale} read={read({ isFetching: fetching })} />;
      };
      open(phone, <Reading />);
      await fixOf('k-wait');
      await act(async () => done());
      expect(phone.items().map((i) => [i.id, i.state])).toEqual([['k-wait', 'failed']]);
      expect(await page().findByRole('form', { name: form === 'part' ? 'Record a payment' : 'Mark as paid' })).toBeTruthy();
      expect(page().getByRole('radio', { name: 'Bank' }).getAttribute('aria-checked')).toBe('true');
      expect(line()).toEqual([]);
    });

    it('sale: a payment typed in its form is said too when the sale is paid meanwhile, and goes with Discard', async () => {
      const phone = phoneOf();
      typed(payDraftOf(uid, 'sale-1', 'part'), { amount: '300', method: 'cash' });
      open(phone, <PaySaleAction sale={paid} read={read()} />);
      expect(line()).toEqual(['The payment of UGX 300 (cash) you typed is not saved. This sale owes nothing more.']);
      await press('Discard');
      await press('Discard it');
      expect(line()).toEqual([]);
      expect(sessionStorage.getItem(`retail-draft:${payDraftOf(uid, 'sale-1', 'part')}`)).toBeNull();
    });

    it('sale: on the copy saved on the phone nothing opens, and the refused payment is still in the list', async () => {
      const phone = phoneOf();
      await paymentOf(phone, salePay('part', 'cash'), true);
      open(phone, <PaymentsNotSaved saleId="sale-1" />);
      await fixOf('k-wait');
      expect(phone.items()).toHaveLength(1);
      expect(line()).toEqual([said(300, 'cash', 'It can be put right here once the phone is online and the sale is read again.')]);
    });

    it.each([true, false])('a payment on account (refused: %s): the same', async (refused) => {
      Object.assign(retail, { customerBalance: async () => ({ customer_id: 'c1', balance_minor: 0, open_sales: [] }), customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer', as_of: today, lines: [] }) });
      const phone = phoneOf(true);
      await paymentOf(phone, { kind: 'account-payment', name: `account-payment:${uid}:c1`, draft: { amount: '300', method: 'mobile_money', paidOn: today, branchId: branch, manual: false, rows: [] }, to: '/staff/retail/credit-sales/pay/c1' }, refused);
      open(phone, <CustomerPaymentScreen customerId="c1" />);
      await page().findByText('Nothing is left to pay here.', { selector: '.empty-line *' });
      await fixOf('k-wait');
      expect(phone.items()).toHaveLength(1);
      expect(line()).toEqual([said(300, 'mobile money', 'This customer owes nothing more.')]);
      await press('Discard');
      await press('Discard it');
      await waitFor(() => expect(phone.items()).toEqual([]));
      expect(line()).toEqual([]);
    });

    it('a refused repayment of an advance that is repaid by now stays in the list, and the page says so; of one that owes it opens', async () => {
      const phone = phoneOf(true);
      const repay = (advanceId: string) => ({ kind: 'repayment' as const, name: `repayment:${uid}:${branch}`, draft: { date: today, advanceId, method: 'bank', amount: '300' }, to: '/staff/retail/advances/repay' });
      await paymentOf(phone, repay('gone'), true, 'k-gone');
      open(phone, <RepayAdvanceScreen />, branch, undefined, '/staff/retail/advances/repay');
      await waitFor(() => expect(page().getByRole('option', { name: /A-1/ })).toBeTruthy());
      await fixOf('k-gone');
      expect(phone.items().map((i) => i.id)).toEqual(['k-gone']);
      // Its form is there for any advance, and says why this one cannot be saved.
      expect((await page().findByTestId('advance-repaid')).textContent).toContain('The advance it is for is not one that still owes. What you typed is not saved.');
      expect(line()).toEqual([]);
      await paymentOf(phone, repay('a1'), true, 'k-owes');
      // The form holds the change of the first, so that one is left as it was before the other can be changed.
      await act(async () => void fireEvent.click(within(screen.getByTestId('row-k-gone')).getByRole('button', { name: 'Leave as it was' })));
      await fixOf('k-owes');
      await waitFor(() => expect(page().getByLabelText('Advance being repaid')).toHaveProperty('value', 'a1'));
      expect(phone.items().map((i) => i.id).sort()).toEqual(['k-gone', 'k-owes']);
      expect(line()).toEqual(['A repayment of UGX 300 (bank) is not saved. The advance it is for is not one that still owes.']);
      expect((page().getByLabelText('Amount repaid') as HTMLInputElement).value).toBe('300');
      expect((page().getByLabelText('Advance being repaid') as HTMLSelectElement).value).toBe('a1');
    });

    it('a repayment being changed, of an advance that is repaid by now: its form says why it cannot be saved', async () => {
      const phone = phoneOf(true);
      await paymentOf(phone, { kind: 'repayment', name: `repayment:${uid}:${branch}`, draft: { date: today, advanceId: 'gone', method: 'bank', amount: '300' }, to: '/staff/retail/advances/repay' }, false);
      open(phone, <RepayAdvanceScreen />, branch, undefined, '/staff/retail/advances/repay');
      await fixOf('k-wait');
      expect((await page().findByTestId('advance-repaid')).textContent).toContain('The advance it is for is not one that still owes. What you typed is not saved.');
      expect((page().getByLabelText('Amount repaid') as HTMLInputElement).value).toBe('300');
      expect(phone.items()).toHaveLength(1);
    });
  });

  // Second review of #1830. A payment never leaves the list by Fix: it stays, marked as being changed, until the change is saved or it is discarded.
  describe('Fix never takes a payment off the list', () => {
    const SALE = { kind: 'sale-payment' as const, to: '/staff/retail/sales/sale-1' };
    const ACCOUNT = { kind: 'account-payment' as const, name: `account-payment:${uid}:c1`, to: '/staff/retail/credit-sales/pay/c1' };
    const draftOf = (kind: string, amount: string) => (kind === 'sale-payment' ? { amount, method: 'cash', paidOn: today } : { amount, method: 'cash', paidOn: today, branchId: branch, manual: false, rows: [] });
    const wholeOf = { ...SALE, name: payDraftOf(uid, 'sale-1', 'full') };
    const partOf = { ...SALE, name: payDraftOf(uid, 'sale-1', 'part') };
    const lines = () => page().queryAllByTestId('payment-not-saved').map((e) => e.querySelector('p')?.textContent ?? '');
    const salePage = () => <PaySaleAction sale={sale} read={{ dataUpdatedAt: Date.now() } as never} />;
    const accountPage = () => <CustomerPaymentScreen customerId="c1" />;
    const amount = async () => ((await page().findByLabelText(/^Amount/)) as HTMLInputElement).value;
    /** The same phone, seen by another tab: its own list and its own tab storage. */
    const secondTab = async (phone: Phone) => {
      const tab = testOffline(me, { online: false, store: phone.store });
      if (!tab) throw new Error('they work offline');
      vi.spyOn(tab.engine, 'sync').mockResolvedValue(undefined as never);
      await tab.engine.load();
      return tab;
    };
    const ids = (phone: Phone) => phone.items().map((i) => i.id).sort();
    beforeEach(() => {
      const open = [{ sale_id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: sale.sale_date, total_minor: 900, balance_minor: 900 }];
      Object.assign(retail, { customerBalance: async () => ({ customer_id: 'c1', balance_minor: 900, open_sales: open }), customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer', as_of: today, lines: [] }) });
    });

    // The sale owes 900. A payment of 900 waits and is being changed, and one of 300 was refused.
    const BOTH = [{ on: 'a sale', first: wholeOf, second: partOf, at: salePage }, { on: 'an account', first: ACCOUNT, second: ACCOUNT, at: accountPage }];
    it.each(BOTH.flatMap((b) => (['this tab', 'another tab'] as const).map((where) => ({ ...b, where }))))('on $on, with another one being changed in $where that covers all that is owed: its form opens, and both are still there', async ({ first, second, at, where }) => {
      const phone = phoneOf();
      await paymentOf(phone, { ...first, draft: draftOf(first.kind, '900') }, false, 'k-900');
      await paymentOf(phone, { ...second, draft: draftOf(second.kind, '300') }, true, 'k-300');
      if (where === 'another tab') await (await secondTab(phone)).engine.change('k-900', 'k-other-tab');
      await act(() => phone.engine.load());
      open(phone, at());
      if (where === 'this tab') {
        await fixOf('k-900');
        // On an account the form has no Cancel: its draft goes with the tab.
        if (first === wholeOf) fireEvent.click(await page().findByRole('button', { name: 'Cancel' }));
        else { cleanup(); sessionStorage.clear(); open(phone, at()); }
      }
      await fixOf('k-300');
      expect(ids(phone)).toEqual(['k-300', 'k-900']);
      expect(await amount()).toBe('300');
      expect(page().getByTestId('being-changed')).toBeTruthy();
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toContain('A payment of UGX 900 (cash) is not saved.');
      // The page is opened again: the same.
      cleanup();
      open(phone, at());
      expect(await amount()).toBe('300');
      expect(lines()).toHaveLength(1);
      // The app was closed, so the tab holds nothing: no form of either, and both are named.
      cleanup();
      const held = new Map(Object.entries(sessionStorage));
      sessionStorage.clear();
      open(phone, at());
      await waitFor(() => expect(lines().map((l) => l.slice(0, 28)).sort()).toEqual(['A payment of UGX 300 (cash) ', 'A payment of UGX 900 (cash) ']));
      expect(ids(phone)).toEqual(['k-300', 'k-900']);
      // Saved, the changed one takes the place of the refused one in one step.
      cleanup();
      held.forEach((v, k) => sessionStorage.setItem(k, v));
      open(phone, at());
      await submit(/^Save payment/);
      await waitFor(() => expect(ids(phone)).not.toContain('k-300'));
      expect(phone.items().map((i) => [i.state, i.totalMinor]).sort()).toEqual([['queued', 300], ['queued', 900]]);
    });

    const EACH = [{ on: 'a sale', what: partOf, at: salePage }, { on: 'an account', what: ACCOUNT, at: accountPage }, { on: 'an advance', what: { kind: 'repayment' as const, name: `repayment:${uid}:${branch}`, to: '/staff/retail/advances/repay' }, at: () => <RepayAdvanceScreen /> }];
    const drafted = (what: (typeof EACH)[number]['what']) => ({ ...what, draft: what.kind === 'repayment' ? { date: today, advanceId: 'a1', method: 'cash', amount: '300' } : draftOf(what.kind, '300') });
    /** The server gave up answering: it may have the payment. */
    const gaveUp = async (phone: Phone, id = 'k-wait') => {
      await phone.store.putItem({ ...(await phone.store.outbox(phone.scope)).find((i) => i.id === id)!, state: 'failed', fixing: undefined, error: { code: 'not_taken_after_retries', message: 'Test no answer.' } });
      await act(() => phone.engine.load());
    };
    it.each(EACH)('on $on: a Fix that found no page is no question for later. One that may be recorded by then keeps its key, and has only Send again', async ({ what, at }) => {
      const phone = phoneOf();
      await paymentOf(phone, drafted(what), true);
      open(phone, <p>No sale here</p>);
      await fixOf('k-wait');
      expect(ids(phone)).toEqual(['k-wait']);
      // Left as it was, sent again, and no answer came.
      await gaveUp(phone);
      for (const reload of [false, true]) {
        cleanup();
        if (reload) sessionStorage.clear();
        open(phone, at(), branch, undefined, what.to);
        await act(async () => void await new Promise((done) => setTimeout(done, 60)));
        expect(phone.items().map((i) => [i.id, i.state])).toEqual([['k-wait', 'failed']]);
        const row = within(screen.getByTestId('row-k-wait'));
        expect(row.getAllByRole('button').map((b) => b.textContent)).toEqual(['Send again']);
        expect(page().queryByTestId('being-changed')).toBeNull();
      }
    });

    it.each(EACH)('on $on: sent again in another tab, it cannot be changed here; changed here, it is not sent again there', async ({ what, at }) => {
      const phone = phoneOf();
      await paymentOf(phone, drafted(what), true);
      const tab = await secondTab(phone);
      open(phone, at(), branch, undefined, what.to);
      await fixOf('k-wait');
      expect(await page().findByTestId('being-changed')).toBeTruthy();
      await tab.engine.sendAgain('k-wait');
      expect((await phone.store.outbox(phone.scope)).map((i) => [i.id, i.state])).toEqual([['k-wait', 'failed']]);
      // Left as it was there, and sent again from there: the form here saves nothing more.
      await tab.engine.leaveAsItWas('k-wait');
      await tab.engine.sendAgain('k-wait');
      await submit(/^Save (payment|repayment)/);
      await act(async () => void await new Promise((done) => setTimeout(done, 60)));
      expect((await phone.store.outbox(phone.scope)).map((i) => i.id)).toEqual(['k-wait']);
    });

    it.each([true, false])('on an account, with customer accounts switched off since (refused: %s): one line says so, with Discard', async (refused) => {
      const phone = phoneOf();
      await paymentOf(phone, { ...ACCOUNT, draft: draftOf('account-payment', '300') }, refused);
      const off = { ...me, module_capabilities: { retail: [] } } as Me;
      open(phone, <StaffContext.Provider value={{ me: off, branch, chooseBranch: () => true }}>{accountPage()}</StaffContext.Provider>);
      await fixOf('k-wait');
      await waitFor(() => expect(lines()).toEqual(['A payment of UGX 300 (cash) is not saved. Payments are taken on one sale at a time now. Enter it again on its sale.']));
      expect(ids(phone)).toEqual(['k-wait']);
      fireEvent.click(page().getByRole('button', { name: 'Discard' }));
      expect(page().getByText('Discard this payment?')).toBeTruthy();
      await act(async () => void fireEvent.click(page().getByRole('button', { name: 'Discard it' })));
      await waitFor(() => expect(phone.items()).toEqual([]));
      expect(lines()).toEqual([]);
    });

    // Third review of #1830: with the time of the first one the change was refused again, for ever.
    describe('a payment refused for its time', () => {
      const HOUR = 3_600_000;
      const AS_TODAY = 'It will be saved as an entry of today.';
      const before = (hours: number) => new Date(Date.now() - hours * HOUR);
      const problem = (field: string, code: string, message: string) => ({ code: 'validation_failed', detail: 'Test refusal.', errors: [{ field, code, message }] });
      const BEHIND = { why: 'the clock of the phone was behind', made: 5, asOf: 2, body: problem('offline.occurred_at', 'offline_clock_behind', 'Test clock.') };
      const OLD = { why: 'it was kept for 9 days', made: 9 * 24, asOf: 9 * 24 + 1, body: problem('offline.occurred_at', 'offline_entry_too_old', 'Test age.') };
      const NEVER = { why: 'the phone was never online before it', made: 5, asOf: undefined, body: problem('offline.online_as_of', 'invalid', 'Test never online.') };
      const CLOSED = { why: 'the till of its day is closed', made: 20, asOf: 21, body: problem('offline.occurred_at', 'offline_day_closed', 'Test closed.') };
      const OTHER = { why: 'the amount is too much', made: 20, asOf: 21, body: problem('amount_minor', 'payment_exceeds_balance', 'Test amount.') };
      type Why = typeof BEHIND | typeof NEVER;
      const dayOf = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(at);
      const seller = { ...me, permissions: me.permissions?.filter((p) => p !== 'retail.entry.backdate') } as Me;
      /** Kept offline at that time, sent, and refused by the server with that answer. */
      const refusedFor = async (phone: Phone, what: (typeof EACH)[number]['what'], { made, asOf, body }: Why, old = false) => {
        const { draft } = drafted(what);
        const day = dayOf(before(made));
        const dated = what.kind === 'repayment' ? { ...draft, date: day } : { ...draft, paidOn: day };
        const path = what.kind === 'sale-payment' ? '/api/v1/retail/sales/sale-1/payments' : what.kind === 'account-payment' ? '/api/v1/retail/customers/c1/payments' : '/api/v1/retail/advances/a1/repayments';
        const entry = offlineEntry({
          kind: what.kind, path, key: 'k-wait', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', amountMinor: 300, now: before(made), onlineAsOf: asOf === undefined ? undefined : before(asOf).toISOString(),
          body: { amount_minor: 300, method: 'cash', ...(what.kind === 'repayment' ? { branch_id: branch } : { paid_on: day }) }, fix: { to: what.to, draftName: what.name, draft: dated },
        });
        const failed = applyOutcome(entry, classifyEntry(422, body, what.kind), Date.now());
        expect(failed.state).toBe('failed');
        // As the version before kept it: with the words of the server and nothing else.
        await phone.store.putItem(old ? { ...failed, error: { code: 'validation_failed', message: 'Test. Fix it on the phone to save it as an entry of today.' } } : failed);
        await act(() => phone.engine.load());
        return entry;
      };
      const pageAs = (who: Me, page: ReactElement) => <StaffContext.Provider value={{ me: who, branch, chooseBranch: () => true }}>{page}</StaffContext.Provider>;
      const note = async () => (await page().findByTestId('being-changed')).textContent;
      const saveIt = async (phone: Phone) => {
        await submit(/^Save (payment|repayment)/);
        await waitFor(() => expect(ids(phone)).not.toContain('k-wait'));
        expect(phone.items()).toHaveLength(1);
        const [item] = phone.items();
        return { item: item!, offline: item!.entry?.body.offline as { occurred_at: string; online_as_of?: string } };
      };
      /** As the server judges the two times (OfflineEntry.java). */
      const taken = ({ occurred_at, online_as_of }: { occurred_at: string; online_as_of?: string }) =>
        online_as_of !== undefined && Date.parse(occurred_at) >= Date.parse(online_as_of) - 120_000 && Date.parse(occurred_at) > Date.now() - 7 * 24 * HOUR;
      const olderSale = { ...sale, sale_date: daysBefore(today, 20) };
      const pageOf = (what: (typeof EACH)[number]['what'], at: () => ReactElement) => (what.kind === 'sale-payment' ? <PaySaleAction sale={olderSale} read={{ dataUpdatedAt: Date.now() } as never} /> : at());
      beforeEach(() => {
        const open = [{ sale_id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: olderSale.sale_date, total_minor: 900, balance_minor: 900 }];
        Object.assign(retail, { customerBalance: async () => ({ customer_id: 'c1', balance_minor: 900, open_sales: open }) });
      });

      const CASES = EACH.flatMap((e) => [BEHIND, OLD, NEVER].flatMap((w) => [true, false].map((net) => ({ ...e, w, why: w.why, net }))));
      it.each(CASES)('$on, $why, online: $net: the change is an entry of now', async ({ what, at, w, net }) => {
        const phone = phoneOf(net);
        const first = await refusedFor(phone, what, w);
        const heard = new Date(Date.now() - 60_000);
        rememberOnline(heard.toUTCString());
        open(phone, pageAs(seller, pageOf(what, at)), branch, undefined, what.to);
        await fixOf('k-wait');
        // Nobody sees a date in the form of a repayment, so the form says the day. A payment shows its date, and says so when it is an earlier one.
        const earlier = what.kind !== 'repayment' && w === OLD;
        expect(await note()).toContain(earlier ? 'It will be dated 7 Dec. Check the date before you save it.' : AS_TODAY);
        if (what.kind === 'repayment') expect(page().queryByText('Date')).toBeNull();
        const from = Date.now();
        const { item, offline } = await saveIt(phone);
        expect(Date.parse(offline.occurred_at)).toBeGreaterThanOrEqual(from);
        expect(item.occurredAt).toBe(offline.occurred_at);
        expect(offline.online_as_of).toBe(new Date(Math.floor(heard.getTime() / 1000) * 1000).toISOString());
        expect(taken(offline)).toBe(true);
        expect(taken(first.entry?.body.offline as never)).toBe(false);
        expect(item.entry?.body.paid_on).toBe(what.kind === 'repayment' ? undefined : dayOf(before(w.made)));
        expect(item.nextAttemptAt).toBeLessThanOrEqual(Date.now());
      });

      it.each(EACH)('$on, with a phone clock that is still behind: online it is saved by the time of the server, and may go at once', async ({ what, at }) => {
        const phone = phoneOf(true);
        await refusedFor(phone, what, BEHIND);
        const server = Math.floor(Date.now() / 1000) * 1000 + 3 * HOUR;
        rememberOnline(new Date(server).toUTCString());
        open(phone, pageAs(seller, pageOf(what, at)), branch, undefined, what.to);
        await fixOf('k-wait');
        const { item, offline } = await saveIt(phone);
        expect([offline.occurred_at, offline.online_as_of]).toEqual([new Date(server).toISOString(), new Date(server).toISOString()]);
        expect(item.nextAttemptAt).toBeLessThanOrEqual(Date.now());
      });

      it.each(EACH)('$on, refused by the version before: its words are enough', async ({ what, at }) => {
        const phone = phoneOf();
        await refusedFor(phone, what, BEHIND, true);
        open(phone, pageAs(seller, pageOf(what, at)), branch, undefined, what.to);
        await fixOf('k-wait');
        expect(await note()).toContain(AS_TODAY);
        expect(taken((await saveIt(phone)).offline)).toBe(true);
      });

      it.each(EACH.flatMap((e) => [CLOSED, OTHER].flatMap((w) => [true, false].map((net) => ({ ...e, w, why: w.why, net })))))('$on, $why, online: $net: the change keeps its own time', async ({ what, at, w, net }) => {
        const phone = phoneOf(net);
        const first = await refusedFor(phone, what, w);
        open(phone, pageAs(seller, pageOf(what, at)), branch, undefined, what.to);
        await fixOf('k-wait');
        expect(await note()).not.toMatch(/entry of today|Check the date/);
        const { item, offline } = await saveIt(phone);
        expect(offline).toEqual(first.entry?.body.offline);
        expect(item.occurredAt).toBe(first.occurredAt);
        expect(item.entry?.body.paid_on).toBe(first.entry?.body.paid_on);
      });

      it('a repayment, by someone who may enter earlier days: the old day is asked a reason, as for a new one, and today needs none', async () => {
        const phone = phoneOf(true);
        const { what, at } = EACH[2]!;
        // Chosen by somebody. Of an entry that does not say so, a day that was today as it was made counts as chosen by nobody (third review of #1843).
        await refusedFor(phone, what, OLD);
        const [waits] = phone.items();
        await phone.store.putItem({ ...waits!, entry: { ...waits!.entry!, fix: { ...waits!.entry!.fix!, dayChosen: true } } });
        await act(() => phone.engine.load());
        open(phone, at(), branch, undefined, what.to);
        await fixOf('k-wait');
        expect(await note()).toContain('It will be dated 7 Dec. Check the date before you save it.');
        const why = page().getByLabelText(/^Why an earlier date/);
        fireEvent.change(why, { target: { value: 'Test reason' } });
        const { item } = await saveIt(phone);
        expect(item.entry?.body).toMatchObject({ paid_on: dayOf(before(OLD.made)), date_reason: 'Test reason' });
        expect(taken(item.entry?.body.offline as never)).toBe(true);
      });
    });

    it('on an account whose figures cannot be read: the payment is named all the same', async () => {
      Object.assign(retail, { customerBalance: async () => { throw new RetailError('Test down.', 500, 'internal', {}); } });
      const phone = phoneOf();
      await paymentOf(phone, { ...ACCOUNT, draft: draftOf('account-payment', '300') }, true);
      open(phone, accountPage());
      await fixOf('k-wait');
      await waitFor(() => expect(lines()).toEqual(['A payment of UGX 300 (cash) is not saved. It can be put right here once what they owe is read again.']));
    });

    it.each(EACH)('on $on: left as it was, it is refused as before, and is sent again only on purpose', async ({ what, at }) => {
      const phone = phoneOf();
      await paymentOf(phone, drafted(what), true);
      open(phone, at(), branch, undefined, what.to);
      await fixOf('k-wait');
      const note = within(await page().findByTestId('being-changed'));
      expect(note.getByRole('status').textContent).toContain('that was not recorded. It is not sent until you save the change.');
      await act(async () => void fireEvent.click(note.getByRole('button', { name: 'Leave as it was' })));
      expect(phone.items().map((i) => [i.id, i.state, i.fixing])).toEqual([['k-wait', 'failed', undefined]]);
      expect(within(screen.getByTestId('row-k-wait')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Fix', 'Send again', 'Discard']);
    });
  });

  describe('a repayment, where the address names the advance', () => {
    const REPAY = '/staff/retail/advances/repay';
    const base = `repayment:${uid}:${branch}`;
    const draftFor = (advanceId: string, amount: string) => ({ date: today, advanceId, method: 'mobile_money', amount });
    beforeEach(() => {
      Object.assign(retail, { listAdvances: async () => ['a1', 'a2'].map((id, n) => ({ id, advance_no: `A-${n + 1}`, party_name: `Test Owner 0${n + 1}`, balance_minor: 900, principal_minor: 900 })) });
    });
    /** A repayment that waits, started from the page of `advanceId`. */
    async function waits(phone: Phone, advanceId: string, amount: string) {
      await phone.store.putItem(offlineEntry({
        kind: 'repayment', key: `k-${advanceId}`, scope: phone.scope, branchId: branch, branchName: 'Test Shop A', body: { branch_id: branch, amount_minor: Number(amount) }, now: new Date(), path: `/api/v1/retail/advances/${advanceId}/repayments`,
        fix: { to: REPAY, search: { advance: advanceId }, draftName: `${base}:${advanceId}`, draft: draftFor(advanceId, amount) },
      }));
      await act(() => phone.engine.load());
    }
    /** The address has changed, as the app's router tells its pages. */
    const arrives = () => act(async () => {
      await router.load();
      const at = router.state.location;
      router.emit({ type: 'onResolved', fromLocation: at, toLocation: at, pathChanged: false, hrefChanged: true, hashChanged: false });
      await new Promise((done) => setTimeout(done, 20));
    });
    const advance = () => (page().getByLabelText('Advance being repaid') as HTMLSelectElement).value;
    const amount = () => (page().getByLabelText('Amount repaid') as HTMLInputElement).value;
    /** One is saved, from the page of an advance or not, and the next one is asked for. */
    async function another(phone: Phone, from: 'an advance' | 'no advance') {
      typed(from === 'an advance' ? `${base}:a1` : base, draftFor('a1', '300'));
      open(phone, <RepayAdvanceScreen />, branch, undefined, from === 'an advance' ? `${REPAY}?advance=a1` : REPAY);
      await submit(/^Save repayment/);
      await act(async () => void fireEvent.click(await page().findByRole('button', { name: 'Record another repayment' })));
      await arrives();
    }
    const FROM = ['an advance', 'no advance'] as const;

    it.each(FROM)('Record another repayment starts empty, and keeps the advance chosen then (opened from %s)', async (from) => {
      await another(phoneOf(true), from);
      expect([advance(), amount()]).toEqual(['', '']);
      expect(page().queryByTestId('being-changed')).toBeNull();
      expect(router.state.location.search).toEqual({});
      await waitFor(() => expect(page().getByRole('option', { name: /A-2/ })).toBeTruthy());
      fireEvent.change(page().getByLabelText('Advance being repaid'), { target: { value: 'a2' } });
      await arrives();
      expect(router.state.location.search).toEqual({ advance: 'a2' });
      expect([advance(), amount()]).toEqual(['a2', '']);
    });

    it.each(FROM)('Fix after Record another repayment opens the form with that entry, one advance after the other, and saving changes that one (opened from %s)', async (from) => {
      const phone = phoneOf(true);
      await another(phone, from);
      await waits(phone, 'a1', '270');
      await waits(phone, 'a2', '150');
      for (const [id, owed] of [['a1', '270'], ['a2', '150'], ['a1', '270']] as const) {
        await fixOf(`k-${id}`);
        await arrives();
        expect([advance(), amount()]).toEqual([id, owed]);
        expect(page().getByTestId('being-changed')).toBeTruthy();
      }
      await fixOf('k-a2');
      await arrives();
      await submit(/^Save repayment/);
      await waitFor(() => expect(phone.items().map((i) => i.id)).not.toContain('k-a2'));
      expect(phone.items().map((i) => [i.entry?.path, i.entry?.body.amount_minor])).toEqual([['/api/v1/retail/advances/a1/repayments', 270], ['/api/v1/retail/advances/a2/repayments', 150]]);
    });
  });

  it('a payment on account: the page still says which sales the last one paid', async () => {
    const phone = phoneOf(true);
    const owes = (id: string, days: number) => ({ sale_id: id, sale_no: id, branch_id: branch, sale_date: daysBefore(today, days), total_minor: 500, balance_minor: 500 });
    Object.assign(retail, {
      customerBalance: async () => ({ customer_id: 'c1', currency: 'UGX', balance_minor: 1000, open_sales: [owes('T-1', 2), owes('T-2', 1)] }),
      customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer 01', currency: 'UGX', balance_minor: 1000, version: 1, covers: { every: true, count: 2, of: 2 } }),
      payOnAccount: async () => ({ id: 'x1', amount_minor: 300, allocations: [{ sale_id: 'T-2', sale_no: 'T-2', branch_id: branch, amount_minor: 300 }] }),
    });
    const pay = { kind: 'account-payment' as const, name: `account-payment:${uid}:c1`, draft: { amount: '300', method: 'cash', manual: false, rows: [], branchId: branch, paidOn: today }, to: '/staff/retail/credit-sales/pay/c1' };
    typed(pay.name, pay.draft);
    open(phone, <CustomerPaymentScreen customerId="c1" />);
    await submit(/^Save payment/);
    await page().findByTestId('paid-otherwise');
    await anotherOf(phone, pay);
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
  });

  it.each([true, false])('a price change: the form of that item is open (something typed in it: %s)', async (before) => {
    const phone = phoneOf();
    await anotherOf(phone, { kind: 'price', name: priceFixName(uid, 'p1'), draft: { sell: '120', reason: 'Test reason' }, to: '/staff/retail/catalogue/products' });
    open(phone, <PriceForm product={product} onSaved={() => undefined} onCancel={() => undefined} />);
    if (before) fireEvent.change(document.getElementById('price-sell')!, { target: { value: '150' } });
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
    expect((document.getElementById('price-sell') as HTMLInputElement).value.replace(/\D/g, '')).toBe('120');
    // What was typed is gone, and that is said.
    expect(page().queryByText('You now see the price change that you are fixing, in place of what you had typed.') !== null).toBe(before);
  });
});

/** `takeBack` ends only when told, so that the page is drawn before it does. */
function slowly(phone: Phone) {
  const real = phone.engine.takeBack.bind(phone.engine);
  let end: (fails: boolean) => void = () => undefined;
  const told = new Promise<boolean>((resolve) => { end = resolve; });
  vi.spyOn(phone.engine, 'takeBack').mockImplementationOnce(async (id, how) => {
    if (await told) throw new Error('full');
    return real(id, how);
  });
  return async (fails: boolean) => act(async () => { end(fails); await new Promise((done) => setTimeout(done, 20)); });
}

// Third review of #1818: every step of Fix that can fail or be overtaken, with the page of the form open on another shop, for a count and for a money form.
describe('each step of Fix, with the page open on another shop', () => {
  const NOT_CHANGED = 'This could not be changed. Try again.';
  const HELD = 'the shop cannot be switched now';
  const expense = FORMS[0]!;
  const amount = async () => (await page().findByLabelText(/^Amount/) as HTMLInputElement).value.replace(/\D/g, '');
  const KINDS = [
    { what: 'a count', id: 'k-count', name: COUNT_FIX_DRAFT, page: () => <StocktakePage />, put: (phone: Phone, refused: boolean) => countOn(phone, branch, refused), shows: async (it: boolean) => { await page().findByRole('button', { name: it ? /\(1 counted\)/ : /\(0 counted\)/ }); } },
    {
      what: 'an expense', id: 'k-wait', name: expense.name, page: expense.page,
      put: async (phone: Phone, refused: boolean) => {
        await anotherOf(phone, expense);
        if (!refused) return;
        await phone.store.putItem({ ...phone.items()[0]!, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
        await act(() => phone.engine.load());
      },
      shows: async (it: boolean) => { await waitFor(async () => expect(await amount()).toBe(it ? '400' : '')); },
    },
  ];
  type Kind = (typeof KINDS)[number];
  const both = KINDS.flatMap((k) => [{ ...k, refused: false }, { ...k, refused: true }]);
  const inTab = (k: Kind) => sessionStorage.getItem(`retail-draft-busy:${k.name}`) === '1';
  const alertOf = (k: Kind) => within(screen.getByTestId(`row-${k.id}`)).queryByRole('alert')?.textContent ?? '';
  async function begin(k: Kind, refused: boolean, chosen?: Parameters<typeof open>[3]) {
    const phone = phoneOf();
    await k.put(phone, refused);
    const switched = open(phone, k.page(), other, chosen);
    await k.shows(false);
    return { phone, switched, before: phone.items() };
  }
  it.each(both)('keep: no room for the draft of $what (refused: $refused)', async ({ refused, ...k }) => {
    const { phone, switched, before } = await begin(k, refused);
    const put = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(this: Storage, key: string, v: string) {
      if (key.startsWith('retail-draft')) throw new Error('full');
      put.call(this, key, v);
    });
    await fixOf(k.id);
    full.mockRestore();
    expect(alertOf(k)).toBe(NOT_CHANGED);
    expect(phone.items().map((i) => [i.id, i.state, i.fixing ?? null])).toEqual(before.map((i) => [i.id, i.state, null]));
    expect(switched).not.toHaveBeenCalled();
    await k.shows(false);
  });

  it.each(KINDS)('mark: the phone cannot mark $what that waits, or it is on its way already', async (k) => {
    const { phone, switched, before } = await begin(k, false);
    vi.spyOn(phone.engine, 'change').mockRejectedValueOnce(new Error('full'));
    await fixOf(k.id);
    expect(alertOf(k)).toBe(NOT_CHANGED);
    expect(phone.items()).toEqual(before);
    await phone.store.putItem({ ...before[0]!, state: 'sending' });
    await fixOf(k.id);
    expect(inTab(k)).toBe(false);
    expect(switched).not.toHaveBeenCalled();
    await k.shows(false);
  });

  it.each(both)('switch: Sell begins to hold the shop of $what (refused: $refused)', async ({ refused, ...k }) => {
    let holds = true;
    const { phone, before } = await begin(k, refused, vi.fn(() => !holds));
    await fixOf(k.id);
    expect(alertOf(k)).toContain(HELD);
    expect(inTab(k)).toBe(!refused);
    if (refused) expect(phone.items()).toEqual(before);
    else expect(phone.items()[0]?.fixing).toHaveLength(1);
    await k.shows(false);
    holds = false;
    await fixOf(k.id);
    await k.shows(true);
    expect(phone.items()).toHaveLength(refused ? 0 : 1);
  });

  it.each(KINDS.flatMap((k) => [{ ...k, fails: true }, { ...k, fails: false }]))('take off: slowly, with the page drawn before it ends, $what (fails: $fails)', async ({ fails, ...k }) => {
    const { phone, before } = await begin(k, true);
    const end = slowly(phone);
    await fixOf(k.id);
    // The shop is switched, and its form has nothing yet; what was typed is in the tab, in case the app closes now.
    await k.shows(false);
    expect(phone.items()).toEqual(before);
    expect(inTab(k)).toBe(true);
    await end(fails);
    await k.shows(!fails);
    if (!fails) return expect(phone.items()).toEqual([]);
    expect(phone.items()).toEqual(before);
    expect(alertOf(k)).toBe(NOT_CHANGED);
    expect(inTab(k)).toBe(false);
    // Tried again, it opens.
    await fixOf(k.id);
    await k.shows(true);
    expect(phone.items()).toEqual([]);
  });

  it.each(KINDS.flatMap((k) => [{ ...k, when: 'before the tap' }, { ...k, when: 'while it is taken off' }]))('take off: another tab put $what right $when', async ({ when, ...k }) => {
    const { phone, switched } = await begin(k, true);
    const tabB = testOffline(me, { online: false, store: phone.store })!;
    await tabB.engine.load();
    if (when === 'before the tap') await tabB.engine.takeBack(k.id, 'fixed');
    const end = slowly(phone);
    await fixOf(k.id);
    if (when !== 'before the tap') await tabB.engine.takeBack(k.id, 'fixed');
    await end(false);
    expect(phone.items()).toEqual([]);
    expect(inTab(k)).toBe(false);
    await k.shows(false);
    if (when === 'before the tap') expect(switched).not.toHaveBeenCalled();
  });

  it.each(both)('open: $what is in its form, once (refused: $refused)', async ({ refused, ...k }) => {
    const { phone, switched } = await begin(k, refused);
    await fixOf(k.id);
    await k.shows(true);
    expect(switched.mock.calls).toEqual([[branch]]);
    expect(phone.items().filter((i) => i.fixing === undefined)).toEqual([]);
  });

  it.each([true, false])('counts typed in that shop before stay as they are (the take-off fails: %s)', async (fails) => {
    Object.assign(retail, { listStock: async () => [{ product_id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000' }, { product_id: 'p2', code: 'P2', description: 'Test other', unit: 'pc', qty: '4.000' }] });
    writeCount(countKey(window.location.host, branch, uid), { counts: { p2: '3' }, packCounts: {}, listed: ['p2'], done: ['p2'], at: { p2: Date.now() } });
    const { phone } = await begin(KINDS[0]!, true);
    const end = slowly(phone);
    await fixOf('k-count');
    await page().findByRole('button', { name: /\(1 counted\)/ });
    await end(fails);
    await page().findByRole('button', { name: fails ? /\(1 counted\)/ : /\(2 counted\)/ });
    expect(page().getByLabelText(/Test other/, { selector: 'input' })).toHaveProperty('value', '3');
  });

  it('what is typed in the form while the entry is taken off stays when that fails', async () => {
    const { phone } = await begin(KINDS[1]!, true);
    const end = slowly(phone);
    await fixOf('k-wait');
    await waitFor(async () => expect(await amount()).toBe(''));
    fireEvent.change(await page().findByLabelText(/^Amount/), { target: { value: '70' } });
    await end(true);
    expect(await amount()).toBe('70');
    expect(sessionStorage.getItem(`retail-draft:${expense.name}`)).toContain('"70"');
    // It is work of its own now, so Fix writes nothing over it.
    await fixOf('k-wait');
    expect(alertOf(KINDS[1]!)).toContain('That form has other work in it');
  });

  it('a refused advance, which stays on the phone while it is put right: the shop is held, then not', async () => {
    const phone = phoneOf();
    const f = FORMS.find((x) => x.form === 'an advance')!;
    await anotherOf(phone, f);
    await phone.store.putItem({ ...phone.items()[0]!, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
    await act(() => phone.engine.load());
    let holds = true;
    open(phone, f.page(), other, vi.fn(() => !holds));
    await fixOf('k-wait');
    expect(within(screen.getByTestId('row-k-wait')).getByRole('alert').textContent).toContain(HELD);
    holds = false;
    await fixOf('k-wait');
    expect(await page().findByDisplayValue('400')).toBeTruthy();
    expect(phone.items()).toHaveLength(1);
  });
});

// Fourth review of #1818: a save of the form is still without its answer when Fix puts another entry in that form. The end of the save is about what was sent.
describe('Fix while a save of that form has no answer yet', () => {
  const formOf = (form: string) => FORMS.find((f) => f.form === form)!;
  const inDraft = (f: Form) => sessionStorage.getItem(`retail-draft:${f.name}`) ?? '';
  const sent = { savings: { ...formOf('a savings record'), fixed: { date: today, amount: '270', reason: '', other: '' } }, banking: { ...formOf('a banking'), fixed: { date: today, amount: '270', reference: 'Test two' } }, withdrawal: { ...formOf('a withdrawal'), fixed: { date: today, amount: '270', purpose: 'Test two' } } };
  const ENDS = ['it is saved', 'no answer came, so it waits on the phone', 'it is refused'] as const;
  const MOVED = 'the suggestion is another one now';
  type End = (typeof ENDS)[number] | typeof MOVED;
  /** The next request waits until the test ends it. */
  function held() {
    let end: (how: End) => void = () => undefined;
    online.mockImplementationOnce(() => new Promise((resolve, reject) => {
      end = (how) => {
        if (how === 'it is saved') resolve({ id: 'x1', amount_minor: 100 } as never);
        else if (how === MOVED) reject(new RetailError('Test change.', 409, 'suggestion_changed', { suggestion: { suggested_minor: 90, suggestion_token: 't2' } }));
        else reject(how === 'it is refused' ? new RetailError('Test refusal.', 422, 'validation_failed') : new NoAnswer());
      };
    }));
    return async (how: End) => act(async () => { end(how); await new Promise((done) => setTimeout(done, 30)); });
  }
  async function refusedOne(phone: Phone, f: Form, draft: object) {
    await anotherOf(phone, { ...f, draft });
    await phone.store.putItem({ ...phone.items().find((i) => i.id === 'k-wait')!, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
    await act(() => phone.engine.load());
  }
  async function stands(f: Form) {
    // The entry that was fixed is only in the form now, so it is there, also after a reload, and nothing says that it is saved.
    expect(await page().findByDisplayValue('270')).toBeTruthy();
    expect(inDraft(f)).toContain('"270"');
    expect(sessionStorage.getItem(`retail-draft-busy:${f.name}`)).toBe('1');
    expect(page().queryByRole('region', { name: /recorded/i })).toBeNull();
    expect(page().queryByTestId('kept-on-phone')).toBeNull();
  }

  const PAY: Form = { form: 'a payment of a sale', kind: 'sale-payment', name: payDraftOf(uid, 'sale-1', 'part'), draft: { amount: '300', method: 'cash', paidOn: today }, to: '/staff/retail/sales/sale-1', page: () => <PaySaleAction sale={sale} read={{ dataUpdatedAt: Date.now() } as never} />, button: /^Save payment/ };
  const WAIT = 'The last entry from that form is still being saved. Wait a moment, then tap Fix again.';
  const rowSays = (id: string) => within(screen.getByTestId(`row-${id}`)).queryByRole('alert')?.textContent ?? '';

  it.each([...ENDS, MOVED] as End[])('savings left to the suggestion, of the same shop: Fix waits, and works again when %s', async (how) => {
    const phone = phoneOf(true);
    const f = sent.savings;
    await refusedOne(phone, f, f.fixed);
    const switched = open(phone, f.page());
    const end = held();
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    const before = phone.items().find((i) => i.id === 'k-wait');
    await fixOf('k-wait');
    expect(rowSays('k-wait')).toBe(WAIT);
    expect(phone.items().find((i) => i.id === 'k-wait')).toEqual(before);
    expect(inDraft(f)).not.toContain('"270"');
    expect(switched).not.toHaveBeenCalled();
    await end(how);
    await fixOf('k-wait');
    expect(rowOf('k-wait')).toBeNull();
    await stands(f);
    expect(phone.items()).toHaveLength(how === 'no answer came, so it waits on the phone' ? 1 : 0);
  });

  it.each(FORMS)('$form: an entry that waits is not marked, and nothing is switched, while another one is being saved', async (f) => {
    const phone = phoneOf(true);
    await anotherOf(phone, f);
    const before = phone.items();
    typed(f.name, f.draft);
    const switched = open(phone, f.page());
    const end = held();
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    await fixOf('k-wait');
    expect(rowSays('k-wait')).toBe(WAIT);
    expect(phone.items().find((i) => i.id === 'k-wait')).toEqual(before[0]);
    expect(switched).not.toHaveBeenCalled();
    await end('it is saved');
    // It goes by itself, once it is not so any more (issue #1829).
    expect(rowSays('k-wait')).toBe('');
    await fixOf('k-wait');
    expect(await page().findByTestId('being-changed')).toBeTruthy();
  });

  it.each(ENDS)('a payment of a sale, while the other way of paying has no answer yet: its form stays as Fix opened it when %s', async (how) => {
    const phone = phoneOf(true);
    await anotherOf(phone, PAY);
    open(phone, PAY.page());
    fireEvent.click(page().getByRole('button', { name: 'Mark as paid' }));
    const end = held();
    await submit(/^Mark as paid/);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    await fixOf('k-wait');
    expect(page().getByRole('form', { name: 'Record a payment' })).toBeTruthy();
    await end(how);
    // One that is on the phone now comes off what the sale still owes, so there is nothing to pay in the form.
    expect(inDraft(PAY)).toContain('"300"');
    expect(page().queryByTestId('kept-on-phone')).toBeNull();
    if (how !== ENDS[1]) expect(page().getByRole('form', { name: 'Record a payment' })).toBeTruthy();
  });

  it('a save that never gets an answer gives up by itself, and Fix works then', async () => {
    const phone = phoneOf(true);
    const f = sent.savings;
    await refusedOne(phone, f, f.fixed);
    open(phone, f.page());
    held();
    await page().findByRole('button', { name: f.button });
    await waitFor(() => expect(page().getByRole('button', { name: f.button }).hasAttribute('data-not-ready')).toBe(false));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      await submit(f.button);
      await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
      await act(() => vi.advanceTimersByTimeAsync(ENTRY_ANSWER_MS - 1_000));
      await fixOf('k-wait');
      expect(rowSays('k-wait')).toBe(WAIT);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      await fixOf('k-wait');
      await stands(f);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([sent.savings])('$form: the page was left and opened again before the answer', async (f) => {
    const phone = phoneOf(true);
    await refusedOne(phone, f, f.fixed);
    open(phone, f.page());
    const end = held();
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    cleanup();
    open(phone, f.page());
    await fixOf('k-wait');
    expect(rowSays('k-wait')).toBe(WAIT);
    await end('it is saved');
    await fixOf('k-wait');
    await stands(f);
  });

  // Fifth review of #1818: Count stock keeps no draft in the tab, so what it sent stayed on the sheet that Fix opened, and could be saved again.
  describe('a stock count', () => {
    const COUNT_WAIT = 'Your count is still being saved. Wait a moment, then tap Fix again.';
    const two = [{ product_id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000' }, { product_id: 'p2', code: 'P2', description: 'Test other', unit: 'pc', qty: '4.000' }];
    const key = countKey(window.location.host, branch, uid);
    const stored = () => Object.keys((JSON.parse(localStorage.getItem(key) ?? '{}') as { counts?: object }).counts ?? {});
    let answer: (how: End) => void = () => undefined;
    const waits = () => new Promise((resolve, reject) => {
      answer = (how) => how === 'it is saved' ? resolve({ id: 'st1', status: 'committed', lines: [{ product_id: 'p2', counted_qty: '3.000', description: 'Test other' }] })
        : reject(how === 'it is refused' ? new RetailError('Test refusal.', 422, 'validation_failed') : new NoAnswer());
    });
    const end = (how: End) => act(async () => { answer(how); await new Promise((done) => setTimeout(done, 30)); });
    const press = async (name: RegExp | string) => act(async () => void fireEvent.click(await page().findByRole('button', { name })));
    /** Item 2 is counted and its save is on its way, as a count of this page (commit), or with the times it was counted in (keep). */
    async function saving(way: string) {
      const phone = phoneOf(true);
      const commit = vi.fn(waits);
      Object.assign(retail, { listStock: async () => two, createStocktake: async () => ({ id: 'st1', branch_id: branch, status: 'draft', lines: [{ product_id: 'p2', counted_qty: '3.000', expected_qty: '4.000', variance_qty: '-1.000', description: 'Test other' }] }), commitStocktake: commit });
      writeCount(key, { counts: { p2: '3' }, packCounts: {}, listed: ['p2'], done: ['p2'], at: { p2: Date.now() } });
      await countOn(phone, branch, true);
      open(phone, <StocktakePage />);
      await counted();
      if (way === 'keep') {
        // Its lines carry their times once a refused count was put back.
        await fixOf('k-count');
        await page().findByRole('button', { name: /\(2 counted\)/ });
        await countOn(phone, branch, true, 'k-next');
        Object.assign(retail, { createStocktake: commit });
      }
      const review = async () => { await press(/Review the count/); };
      const save = async () => { await press('Save the count'); await waitFor(() => expect(commit).toHaveBeenCalledTimes(1)); };
      return { phone, id: way === 'keep' ? 'k-next' : 'k-count', review, save, commit };
    }

    it.each(['commit', 'keep'].flatMap((way) => ENDS.map((how) => [way, how] as const)))('%s: Fix waits for the save, and works again when %s', async (way, how) => {
      const { phone, id, review, save, commit } = await saving(way);
      await review();
      await save();
      const before = phone.items().find((i) => i.id === id);
      await fixOf(id);
      expect(rowSays(id)).toBe(COUNT_WAIT);
      expect(phone.items().find((i) => i.id === id)).toEqual(before);
      expect(sessionStorage.getItem(`retail-draft:${COUNT_FIX_DRAFT}`)).toBeNull();
      await end(how);
      // What went in, or waits on the phone, has left the sheet; what did not is still there.
      const gone = how === 'it is saved' || (way === 'keep' && how === ENDS[1]);
      expect(stored().includes('p2')).toBe(!gone);
      await fixOf(id);
      // Item 1 is in the count that waits on the phone now, so it comes back to be counted again (ADR-154).
      const left = way === 'keep' && how === ENDS[1] ? 0 : gone ? 1 : 2;
      await page().findByRole('button', { name: new RegExp(`\\(${left} counted\\)`) });
      expect(phone.items().some((i) => i.id === id)).toBe(false);
      expect(commit).toHaveBeenCalledTimes(1);
    });

    it('saved while the refused one is taken off the phone: the sheet opens again once the save has its answer', async () => {
      const { phone, id, review, save } = await saving('commit');
      await review();
      const takeOff = slowly(phone);
      await fixOf(id);
      await save();
      await takeOff(false);
      expect(page().queryByRole('button', { name: /Review the count/ })).toBeNull();
      expect(phone.items()).toEqual([]);
      expect(toasts()).toContain('Your count is still being saved. The one you are fixing opens after it.');
      await end('it is saved');
      await counted();
      expect(stored()).toEqual(['p1']);
    });
  });

  it.each([sent.savings, sent.banking, sent.withdrawal].flatMap((f) => ENDS.map((how) => ({ ...f, how }))))('$form saved while the refused one is taken off the phone: the entry stays in the form when $how', async ({ how, fixed, ...f }) => {
    const phone = phoneOf(true);
    await refusedOne(phone, f, fixed);
    open(phone, f.page(), other);
    const takeOff = slowly(phone);
    await fixOf('k-wait');
    if (f.kind !== 'savings') fireEvent.change(await page().findByLabelText(/^Amount/), { target: { value: '90' } });
    const end = held();
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    // It opens once the save has its answer. Its row is gone by then, so that is said by the app (issue #1829).
    expect(toasts()).toBe('');
    await takeOff(false);
    expect(rowOf('k-wait')).toBeNull();
    expect(toasts()).toContain('The last entry from that form is still being saved. The one you are fixing opens after it.');
    expect(page().queryByDisplayValue('270')).toBeNull();
    await end(how);
    await stands(f);
  });

  it.each([sent.savings, sent.banking, sent.withdrawal])('$form: an ordinary save still clears its own draft, and says so', async (f) => {
    const phone = phoneOf(true);
    typed(f.name, f.draft);
    open(phone, f.page());
    const end = held();
    await submit(f.button);
    await end('it is saved');
    await waitFor(() => expect(page().getByRole('region', { name: /recorded/i })).toBeTruthy());
    expect(inDraft(f)).toBe('');
  });

  it.each([...FORMS, PAY].flatMap((f) => (['it is saved', ENDS[1]] as const).map((how) => ({ ...f, how }))))('$form: the end of a save leaves a draft that came in meanwhile where it is, when $how', async ({ how, ...f }) => {
    const phone = phoneOf(true);
    typed(f.name, f.draft);
    open(phone, f.page());
    const pay = page().queryByRole('button', { name: 'Record payment' });
    if (f.kind === 'sale-payment' && pay) await act(async () => void fireEvent.click(pay));
    const end = held();
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    act(() => {
      saveDraft(tabWork, f.name, { key: 'k-fixed', draft: f.draft });
      sayRestored(f.name);
    });
    await end(how);
    expect(JSON.parse(inDraft(f) || '{}')).toMatchObject({ key: 'k-fixed' });
    expect(page().queryByTestId('kept-on-phone')).toBeNull();
    expect(page().getAllByRole('button', { name: f.button }).filter((b) => b.getAttribute('type') === 'submit')).toHaveLength(1);
  });

  // Issue #1827: what is said of an entry that Fix opened, and what stays of it.
  describe('savings of a day that has savings already, opened with Fix', () => {
    const day = (extra: object) => Object.assign(retail, { savingsSuggestion: async () => ({ business_date: today, suggested_minor: 90, suggestion_token: 't1', total_sold_minor: 500, daily_profit_minor: 90, existing_id: 'sv-1', existing_amount_minor: 500, may_change_amount: true, ...extra }) });
    const line = () => page().findByTestId('savings-cannot');

    it.each([['typed', '270', undefined, 'UGX 270'], ['left to the suggestion', '', 120, 'UGX 120']])('a refused one whose amount was %s: says so with the amount, and Clear empties the form', async (_, amount, suggested, words) => {
      day({});
      const phone = phoneOf(true);
      await refusedOne(phone, sent.savings, { date: today, amount, reason: '', other: '', ...(suggested ? { suggested } : {}) });
      open(phone, sent.savings.page());
      await page().findByText(/Savings are already recorded for this shop on this day/);
      expect(page().queryByTestId('savings-cannot')).toBeNull();
      await fixOf('k-wait');
      expect((await line()).textContent).toContain(`The savings of ${words} in this form cannot be saved, because this day has savings already.`);
      await act(async () => void fireEvent.click(page().getByRole('button', { name: 'Clear this form' })));
      expect(page().queryByTestId('savings-cannot')).toBeNull();
      expect(sessionStorage.getItem(`retail-draft-busy:${sent.savings.name}`)).toBeNull();
      expect(inDraft(sent.savings)).not.toContain('"270"');
    });

    it('one that waits on the phone: says so, and its own box has the way to leave it', async () => {
      day({});
      const phone = phoneOf(true);
      await anotherOf(phone, { ...sent.savings, draft: sent.savings.fixed });
      open(phone, sent.savings.page());
      await fixOf('k-wait');
      expect((await line()).textContent).toContain('UGX 270');
      expect(page().queryByRole('button', { name: 'Clear this form' })).toBeNull();
      expect(within(page().getByTestId('being-changed')).getByRole('button', { name: 'Send as it was' })).toBeTruthy();
    });

    it('a day without savings has no such line', async () => {
      day({ existing_id: undefined, existing_amount_minor: undefined });
      const phone = phoneOf(true);
      await refusedOne(phone, sent.savings, sent.savings.fixed);
      open(phone, sent.savings.page());
      await fixOf('k-wait');
      expect(await page().findByDisplayValue('270')).toBeTruthy();
      expect(page().queryByTestId('savings-cannot')).toBeNull();
    });
  });

  /** The form holds another entry by the time the answer comes, as from Fix. */
  const replace = (f: Form) => act(() => {
    saveDraft(tabWork, f.name, { key: 'k-fixed', draft: f.draft });
    sayRestored(f.name);
  });

  it('an expense that waits for an administrator, when the form holds another one by then: the app says it', async () => {
    const f = FORMS[0]!;
    const phone = phoneOf(true);
    typed(f.name, f.draft);
    open(phone, f.page());
    let end: (v: unknown) => void = () => undefined;
    online.mockImplementationOnce(() => new Promise((resolve) => { end = resolve as never; }));
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    replace(f);
    await act(async () => { end({ approval_id: 'ap-1', status: 'pending', amount_minor: 400 }); await new Promise((done) => setTimeout(done, 30)); });
    expect(toasts()).toContain('The expense of UGX 400 is sent for approval. It is not in the cash book until an administrator approves it.');
    expect(page().queryByRole('region', { name: 'Expense sent for approval' })).toBeNull();
    expect(JSON.parse(inDraft(f))).toMatchObject({ key: 'k-fixed' });
  });

  it.each(['an expense', 'a delivery', 'damaged stock'].flatMap((form) => (['it is saved', ENDS[1]] as const).map((how) => ({ ...formOf(form), how }))))('$form with a photo, when $how and the form holds another one by then: its photo goes with it, and a photo chosen since stays', async ({ how, ...f }) => {
    const photo = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
    const added = vi.fn(async () => undefined);
    const ahead = vi.fn(async () => ({ photo_id: 'doc-1' }));
    Object.assign(retail, { sendExpenseReceiptPhoto: ahead, addReceiptPhoto: added });
    const phone = phoneOf(true);
    typed(f.name, f.draft);
    open(phone, f.page());
    const pick = async (label: string, file: File) => fireEvent.change(await page().findByLabelText(label), { target: { files: [file] } });
    const [first, second] = [photo('first.png'), photo('second.png')];
    await pick('Add receipt photo', first);
    const end = held();
    await submit(f.button);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    replace(f);
    // The photo of the one that is on its way is not one of the entry that came in.
    await pick('Add receipt photo', second);
    await end(how);
    expect(page().getByLabelText('Change receipt photo')).toBeTruthy();
    if (f.kind === 'expense') expect(ahead.mock.calls.map((c) => (c as unknown[])[0])).toEqual([first]);
    else expect(added.mock.calls.map((c) => (c as unknown[])[2])).toEqual(how === 'it is saved' ? [first] : []);
  });
});
