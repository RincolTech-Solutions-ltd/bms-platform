// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a href="#top">{children}</a>,
}));

import { businessToday, daysBefore, retail, type Product, type Sale } from '../api/retail';
import { showDayMonth } from '../api/business-day';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { StaffContext } from '../areas/staff/context';
import { AddManyForm } from '../areas/staff/retail/add-many';
import type { Me } from '../api/client';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { PriceForm } from '../areas/staff/retail/catalogue-products';
import { CustomerPaymentScreen } from '../areas/staff/retail/customer-payment';
import { ExpenseForm } from '../areas/staff/retail/expenses';
import { writeLastGroup } from '../areas/staff/retail/quick-add';
import { RestockForm } from '../areas/staff/retail/restock';
import { PayPanel, payDraftOf } from '../areas/staff/retail/sale-actions';
import { SavingsForm } from '../areas/staff/retail/savings';
import { StocktakePage } from '../areas/staff/retail/stocktake';
import { COUNT_FIX_DRAFT } from '../areas/staff/retail/count-save-state';
import { TransferForm } from '../areas/staff/retail/transfer';
import { UsageForm } from '../areas/staff/retail/usage';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { rememberOnline } from './connectivity';
import { changedEntry, offlineEntry, type EntrySpec } from './entries';
import { EntryState, SETTLED_WORDS } from './entry-state';
import { KeptOnPhone } from './keep-entry';
import { OfflineProvider, useOutbox } from './offline-context';
import type { OutboxItem } from './outbox';
import { testOffline } from './test-kit';

// Second and third review of #1806 (issue #1741): Fix of an entry that waits keeps every choice in it (the money, the shop, the day, the supplier, the
// customer), and a change that comes too late is said in every form, with a way on. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

const LATE = 'It was already on its way, so it was not changed. When it is recorded, you can change it in its list.';
// With customer accounts on, for the payment on account.
const me = { ...mockMe('admin'), module_capabilities: { retail: ['customer_accounts'] } } as Me;
const [branch = '', other = ''] = (me.branches ?? []).map((b) => b.id ?? '');
const uid = me.user_id ?? '';
const today = businessToday();
const yesterday = daysBefore(today, 1);
const product = { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100, sell_minor: 100, cost_minor: 60, version: 3 } as unknown as Product;
const sale = { id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: yesterday, status: 'completed', payment_method: 'credit', total_minor: 900, sale_balance_minor: 900, balance_minor: 900, paid_minor: 0, lines: [] } as unknown as Sale;
let countedWhenPaid = false;
const online = vi.fn(async () => ({ id: 'x1' }));
const imported = vi.fn(async (csv: string) => {
  const rows = csv.trim().split('\n').slice(1).map((_, i) => ({ line: i + 2, outcome: 'added' }));
  return { added: rows.length, rows };
});

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  sessionStorage.clear();
  localStorage.clear();
  online.mockClear();
  countedWhenPaid = false;
  imported.mockClear();
  Object.assign(retail, createMockRetail(), {
    createExpense: online, createWithdrawal: online, createBanking: online, createAdvance: online, createTransfer: online, createPurchase: online, createStocktake: online, createUsage: online,
    createRepayment: online, createSavings: online, paySale: online, editPrices: online, importProducts: imported,
    bankingExpected: async () => ({ business_date: today, cash_expected_minor: 400, banked_so_far_minor: 0 }), cashDaily: async () => ({ items: [] }), listOpenStocktakes: async () => [],
    listCategories: async () => [{ id: 'c1', name: 'Test Drinks', active: true }, { id: 'c2', name: 'Test Soaps', active: true }],
    listUnits: async () => [{ id: 'u1', name: 'Piece', active: true }],
    listSuppliers: async () => [{ id: 's1', name: 'Test Supplier 01', active: true }],
    listAdvances: async () => [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }],
    getProduct: async () => product,
    payOnAccount: online,
    customerBalance: async () => ({ customer_id: 'c1', currency: 'UGX', balance_minor: 900, open_sales: [{ sale_id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: yesterday, total_minor: 900, balance_minor: 900, counted_when_paid: countedWhenPaid }] }),
    customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer 01', currency: 'UGX', balance_minor: 900, version: 1, covers: { every: true, count: 2, of: 2 } }), listSales: async () => ({ items: [sale] }),
  });
});
afterEach(cleanup);

function phoneOf(options: Parameters<typeof testOffline>[1] = {}) {
  const phone = testOffline(me, { online: false, ...options });
  if (!phone) throw new Error('they work offline');
  // Nothing goes before a test says so.
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  return Object.assign(phone, { items: () => phone.engine.snapshot().items });
}
type Phone = ReturnType<typeof phoneOf>;
const Waiting = () => <div data-testid="rows">{useOutbox().items.map((i) => <EntryState key={i.id} item={i} />)}</div>;
function show(phone: Phone, node: ReactElement, at = branch, chooseBranch: (id: string) => boolean | void = () => undefined, who = me, branchHeld: () => boolean = () => false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'o1', name: 'Test Owner 01', kind: 'owner', active: true }, { id: 'o2', name: 'Test Owner 02', kind: 'owner', active: true }]);
  client.setQueryData(['retail', 'stock', branch, '', false], [{ product_id: 'p1', code: 'TST-1', description: 'Test Soap', unit: 'pc', qty: '10' }]);
  client.setQueryData(['retail', 'advances', 'open'], [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }]);
  return render(
    <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch: at, chooseBranch, branchHeld }}><OfflineProvider value={phone}>{node}</OfflineProvider></StaffContext.Provider></QueryClientProvider>,
  );
}
const typed = (name: string, draft: object, key = 'k-1') => {
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key, draft }));
  sessionStorage.setItem(`retail-draft-busy:${name}`, '1');
};
const rows = () => within(screen.getByTestId('rows'));
const fix = () => act(async () => void fireEvent.click(rows().getByRole('button', { name: 'Fix' })));
const submit = async (name: RegExp) => {
  const button = await waitFor(() => {
    const found = screen.getAllByRole('button', { name }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    expect(found.disabled || found.getAttribute('aria-disabled') === 'true' || found.hasAttribute('data-not-ready')).toBe(false);
    return found;
  });
  await act(async () => void fireEvent.click(button));
};
/** What the server is told, without the block that says it was made offline. */
const bodyOf = (item: OutboxItem | undefined) => { const { offline, ...body } = item?.entry?.body ?? {}; void offline; return { path: item?.entry?.path, body, branchId: item?.branchId }; };

const line = { product, qty: '2' };
interface Form { form: string; name: string; draft: object; node: () => ReactElement; button: RegExp }
const FORMS: Form[] = [
  { form: 'an expense', name: `expense:${uid}:${branch}`, draft: { date: today, categoryId: 'c1', itemId: 'i1', partyId: 'o1', amount: '400', explanation: 'Test why' }, node: () => <ExpenseForm branchId={branch} />, button: /^Save expense/ },
  { form: 'a banking', name: `banking:${uid}:${branch}`, draft: { date: today, amount: '350', reference: 'Test ref' }, node: () => <BankingForm branchId={branch} />, button: /^Save banking/ },
  { form: 'a withdrawal', name: `withdrawal:${uid}:${branch}`, draft: { date: today, amount: '400', purpose: 'Test change' }, node: () => <WithdrawalForm branchId={branch} />, button: /^Save withdrawal/ },
  { form: 'a savings record', name: `savings:${uid}:${branch}`, draft: { date: today, amount: '', reason: '', other: '' }, node: () => <SavingsForm branchId={branch} />, button: /^Save savings/ },
  { form: 'an advance', name: `advance:${uid}:${branch}`, draft: { date: today, partyId: 'o1', takenById: 'o2', principal: '400', purpose: 'Test trip' }, node: () => <AdvanceForm branchId={branch} />, button: /^Save advance/ },
  { form: 'a repayment', name: `repayment:${uid}:${branch}`, draft: { date: today, advanceId: 'a1', method: 'mobile_money', amount: '300' }, node: () => <RepaymentForm branchId={branch} />, button: /^Save repayment/ },
  { form: 'a delivery', name: `restock:${uid}`, draft: { supplierId: 's1', purchasedOn: today, method: 'credit', lines: [{ product, cost: '70', sell: '150', qtyByBranch: { [branch]: '5', [other]: '3' } }] }, node: () => <RestockForm />, button: /^Save the purchase/ },
  { form: 'a stock move', name: `transfer:${uid}:${branch}`, draft: { toBranchId: other, transferDate: today, note: 'Test note', lines: [line] }, node: () => <TransferForm fromBranchId={branch} />, button: /^(Move|Send|Save)/ },
  { form: 'damaged stock', name: `usage:${uid}:${branch}`, draft: { kind: 'damaged', reason: 'Test broken', lines: [line] }, node: () => <UsageForm branchId={branch} />, button: /^Record damage/ },
  { form: 'a payment of a sale', name: payDraftOf(uid, 'sale-1', 'part'), draft: { amount: '300', method: 'mobile_money', paidOn: yesterday }, node: () => <PayPanel sale={sale} full={false} onDone={() => undefined} />, button: /^Save payment/ },
  { form: 'a payment on account', name: `account-payment:${uid}:c1`, draft: { amount: '300', method: 'mobile_money', manual: true, rows: [{ saleId: 'sale-1', text: '300' }], branchId: other, paidOn: yesterday }, node: () => <CustomerPaymentScreen customerId="c1" />, button: /^Save payment/ },
];

describe('Fix keeps every choice of the entry: saved again as it is, the server is told the same', () => {
  it.each(FORMS.flatMap((f) => [{ ...f, net: 'offline' }, { ...f, net: 'online' }]))('$form, changed $net', async ({ name, draft, node, button, net }) => {
    const phone = phoneOf();
    typed(name, draft);
    const { unmount } = show(phone, node());
    await submit(button);
    await screen.findByTestId('kept-on-phone');
    const first = bodyOf(phone.items()[0]);
    unmount();
    if (net === 'online') phone.connectivity.set(true);
    show(phone, <><Waiting />{node()}</>);
    await fix();
    await screen.findByTestId('being-changed');
    await submit(button);
    await screen.findByTestId('kept-on-phone');
    expect(phone.items()).toHaveLength(1);
    expect(phone.items()[0]?.id).not.toBe('k-1');
    expect(bodyOf(phone.items()[0])).toEqual({ ...first, body: 'client_ref' in first.body ? { ...first.body, client_ref: first.body.client_ref } : first.body });
    expect(online).not.toHaveBeenCalled();
  });

  it('a banking keeps the amount that the form filled in, also when the cash to bank is another one by then', async () => {
    const phone = phoneOf();
    const { unmount } = show(phone, <BankingForm branchId={branch} />);
    await waitFor(() => expect((screen.getByLabelText(/^Amount banked/) as HTMLInputElement).value.replace(/\D/g, '')).toBe('400'));
    await submit(/^Save banking/);
    await screen.findByTestId('kept-on-phone');
    unmount();
    Object.assign(retail, { bankingExpected: async () => ({ business_date: today, cash_expected_minor: 900, banked_so_far_minor: 0 }) });
    show(phone, <><Waiting /><BankingForm branchId={branch} /></>);
    await fix();
    await screen.findByTestId('being-changed');
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect((screen.getByLabelText(/^Amount banked/) as HTMLInputElement).value.replace(/\D/g, '')).toBe('400');
  });

  it('goes to the shop of the entry when another one is in use, or its form would open empty', async () => {
    const phone = phoneOf();
    const [expense] = FORMS;
    typed(expense!.name, expense!.draft);
    const { unmount } = show(phone, expense!.node());
    await submit(expense!.button);
    await screen.findByTestId('kept-on-phone');
    unmount();
    const choose = vi.fn();
    show(phone, <Waiting />, other, choose);
    await fix();
    expect(choose.mock.calls).toEqual([[branch]]);
  });

  /** An expense of the first shop, kept with no internet; the other shop is in use after it. */
  async function ofAnotherShop(phone: Phone, chooseBranch: (id: string) => boolean | void, who = me, branchHeld?: () => boolean) {
    const [expense] = FORMS;
    typed(expense!.name, expense!.draft);
    const { unmount } = show(phone, expense!.node());
    await submit(expense!.button);
    await screen.findByTestId('kept-on-phone');
    unmount();
    return show(phone, <Waiting />, other, chooseBranch, who, branchHeld);
  }
  const draftThere = () => sessionStorage.getItem(`retail-draft:${FORMS[0]!.name}`) ?? '';

  it('says so when Sell cannot leave its shop, and changes nothing until it can', async () => {
    const phone = phoneOf();
    let held = true;
    const choose = vi.fn(() => true);
    await ofAnotherShop(phone, choose, me, () => held);
    await fix();
    expect(rows().getByRole('alert').textContent).toBe(`This entry is of ${phone.items()[0]!.branchName}, and the shop cannot be switched now: a count on your sale is not saved. Connect to the internet, save the count in Sell or press Not now, then tap Fix again.`);
    expect(phone.items()[0]?.fixing).toBeUndefined();
    expect(draftThere()).not.toContain('Test why');
    expect(rows().getByText('Waiting to be sent')).toBeTruthy();
    expect(choose).not.toHaveBeenCalled();
    held = false;
    await fix();
    expect(rows().queryByRole('alert')).toBeNull();
    expect(choose.mock.calls).toEqual([[branch]]);
    expect(phone.items()[0]?.fixing).toHaveLength(1);
    expect(draftThere()).toContain('Test why');
    // Opened again while it is being changed, it asks for its shop again.
    held = true;
    await fix();
    expect(rows().getByRole('alert').textContent).toContain('the shop cannot be switched now');
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it('a count begun in Sell in the same moment: the entry is marked, says why no form opens, and opens on the next Fix', async () => {
    const phone = phoneOf();
    let answers = false;
    await ofAnotherShop(phone, () => answers);
    await fix();
    expect(rows().getByRole('alert').textContent).toContain('the shop cannot be switched now');
    expect(phone.items()[0]?.fixing).toHaveLength(1);
    answers = true;
    await fix();
    expect(rows().queryByRole('alert')).toBeNull();
    expect(draftThere()).toContain('Test why');
  });

  it('a count begun in Sell in the same moment: a refused entry stays in the list and says why, and opens on the next Fix', async () => {
    const phone = phoneOf();
    let answers = false;
    await ofAnotherShop(phone, () => answers);
    await phone.store.putItem({ ...phone.items()[0]!, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
    await act(() => phone.engine.load());
    const [before] = phone.items();
    await fix();
    expect(phone.items()).toEqual([before]);
    expect(rows().getByRole('alert').textContent).toContain('the shop cannot be switched now');
    expect(draftThere()).not.toContain('Test why');
    answers = true;
    await fix();
    expect(phone.items()).toEqual([]);
    expect(draftThere()).toContain('Test why');
  });

  /** No room for the draft of the form; the rest of the phone works. */
  const noRoom = () => {
    const put = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(this: Storage, k: string, v: string) {
      if (k.startsWith('retail-draft')) throw new Error('full');
      put.call(this, k, v);
    });
  };
  it.each(['on its way already', 'refused, and put right in another tab', 'waiting, with no room on the phone', 'refused, with no room on the phone'])('leaves the shop in use as it is when no form opens: %s', async (why) => {
    const phone = phoneOf();
    const choose = vi.fn(() => true);
    await ofAnotherShop(phone, choose);
    const [first] = phone.items();
    if (why.startsWith('refused')) {
      await phone.store.putItem({ ...first!, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
      await act(() => phone.engine.load());
    }
    if (why.startsWith('on its way')) await phone.store.putItem({ ...first!, state: 'sending' });
    if (why.endsWith('another tab')) {
      const tabB = phoneOf({ store: phone.store });
      await tabB.engine.load();
      await tabB.engine.takeBack(first!.id, 'fixed');
    }
    const full = why.endsWith('no room on the phone') ? noRoom() : null;
    await fix();
    full?.mockRestore();
    expect(choose).not.toHaveBeenCalled();
    expect(draftThere()).not.toContain('Test why');
  });

  it.each([['waiting', false], ['refused', false], ['waiting', true], ['refused', true]])('says so when the person no longer has the shop, and a %s entry stays as it is (the owner: %s)', async (state, owner) => {
    const phone = phoneOf();
    const choose = vi.fn();
    const without = { ...me, is_owner: owner, all_branches: false, branches: (me.branches ?? []).filter((b) => b.id !== branch) } as Me;
    await ofAnotherShop(phone, choose, without);
    if (state === 'refused') {
      await phone.store.putItem({ ...phone.items()[0]!, state: 'failed', attempts: 1, error: { code: 'forbidden', message: 'Test refusal.' } });
      await act(() => phone.engine.load());
    }
    const [before] = phone.items();
    await fix();
    expect(rows().getByRole('alert').textContent).toBe(owner
      ? `${before!.branchName} is not one of your shops now, so this entry cannot be changed here. If it was closed, reopen it in Branches, then tap Fix again.`
      : `You no longer have ${before!.branchName}, so this entry cannot be changed here. Ask the owner to give you that shop again.`);
    expect(phone.items()).toEqual([before]);
    expect(draftThere()).not.toContain('Test why');
    expect(choose).not.toHaveBeenCalled();
    expect(rows().getByRole('button', { name: 'Discard' })).toBeTruthy();
  });

  it('stays in the shop in use for a form that is not of one shop', async () => {
    const phone = phoneOf();
    const delivery = FORMS.find((f) => f.form === 'a delivery')!;
    typed(delivery.name, delivery.draft);
    const { unmount } = show(phone, delivery.node());
    await submit(delivery.button);
    await screen.findByTestId('kept-on-phone');
    unmount();
    const choose = vi.fn();
    show(phone, <Waiting />, other, choose);
    await fix();
    expect(choose).not.toHaveBeenCalled();
  });

  it('stock used keeps the place where it was recorded, as it keeps the time', () => {
    const spec = (location?: object): EntrySpec & { scope: string } => ({ kind: 'usage', key: 'k-1', scope: 's', branchId: branch, branchName: 'Test Shop A', body: { branch_id: branch, kind: 'used', lines: [], ...(location ? { location } : {}) } });
    const place = { latitude: 1, longitude: 2, accuracy_m: 5 };
    const old = offlineEntry({ ...spec(place), now: new Date() });
    expect(changedEntry(old, { ...spec({ ...place, latitude: 9 }), key: 'k-2' }).entry?.body.location).toEqual(place);
    const nowhere = offlineEntry({ ...spec(), now: new Date() });
    expect(changedEntry(nowhere, { ...spec(place), key: 'k-2' }).entry?.body).not.toHaveProperty('location');
  });
});

describe('a change that comes too late is said in every form, and nothing goes', () => {
  /** The entry of the form is marked, the older app wrote its copy back, and the form has the draft. */
  async function late(phone: Phone, name: string, draft: object) {
    const [first] = phone.items();
    await phone.engine.change(first!.id, 'form-1');
    typed(name, draft, 'form-1');
    await phone.store.putItem({ ...first!, state: 'sending' });
  }
  it.each(FORMS.flatMap((f) => [{ ...f, net: 'offline' }, { ...f, net: 'online' }]))('$form, $net', async ({ name, draft, node, button, net }) => {
    const phone = phoneOf();
    typed(name, draft);
    const { unmount } = show(phone, node());
    await submit(button);
    await screen.findByTestId('kept-on-phone');
    unmount();
    await late(phone, name, draft);
    if (net === 'online') phone.connectivity.set(true);
    show(phone, node());
    for (let tries = 0; tries < 2; tries += 1) {
      await submit(button);
      expect(await screen.findAllByText(LATE)).toHaveLength(1);
    }
    expect(screen.queryByText(/Send it again to check/)).toBeNull();
    expect(online).not.toHaveBeenCalled();
    expect((await phone.store.outbox(phone.scope)).map((i) => i.id)).toEqual(['k-1']);
    // The way on to a new entry.
    expect(screen.getAllByRole('button', { name: /^(This is a new|Start again|Clear this)/ }).length).toBeGreaterThan(0);
  });

  it('a price change, whose way on is Cancel', async () => {
    const phone = phoneOf();
    const price = <PriceForm product={product} onSaved={() => undefined} onCancel={() => undefined} />;
    const { unmount } = show(phone, <><Waiting />{price}</>);
    const save = async (sell: string) => {
      fireEvent.change(document.getElementById('price-sell')!, { target: { value: sell } });
      const why = document.getElementById('price-reason');
      if (why) fireEvent.change(why, { target: { value: 'Test reason' } });
      await submit(/^Save/);
    };
    await save('120');
    await screen.findByTestId('kept-on-phone');
    const [first] = phone.items();
    unmount();
    const again = show(phone, <Waiting />);
    await fix();
    again.unmount();
    show(phone, price);
    expect((document.getElementById('price-sell') as HTMLInputElement).value.replace(/\D/g, '')).toBe('120');
    await phone.store.putItem({ ...first!, state: 'sending' });
    await save('130');
    expect(await screen.findByText(LATE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });
});

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(input(id), { target: { value } });
const HAD = 'Stock I had before using the app';
const checked = (name: string) => screen.getByRole('radio', { name }).getAttribute('aria-checked');
const saveList = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save the list' })); await new Promise((r) => setTimeout(r, 20)); });
const row = (n: number, name: string, qty = '3', sell = '800') => { type(`am-name-${n}`, name); type(`am-qty-${n}`, qty); type(`am-cost-${n}`, '100'); type(`am-sell-${n}`, sell); };

describe('Add many items', () => {
  /** A list with how many there are, kept with no internet: it is always stock the shop had. */
  async function keptList(phone: Phone, more?: () => void) {
    const view = show(phone, <><Waiting /><AddManyForm /></>);
    await screen.findByText('Stock goes to', { exact: false });
    fireEvent.click(screen.getByRole('radio', { name: HAD }));
    row(1, 'Test Basin');
    more?.();
    await saveList();
    await waitFor(() => expect(phone.items()).toHaveLength(1));
    return view;
  }

  it('one price put right online leaves stock the shop had as it is: no money goes out', async () => {
    const phone = phoneOf();
    await keptList(phone);
    const first = bodyOf(phone.items()[0]);
    expect(first.body).not.toHaveProperty('paid_from');
    phone.connectivity.set(true);
    await fix();
    await waitFor(() => expect(input('am-name-1').value).toBe('Test Basin'));
    expect(checked(HAD)).toBe('true');
    type('am-sell-1', '900');
    await saveList();
    await waitFor(() => expect(phone.items()[0]?.entry?.body.csv).toContain('900'));
    const { csv, ...rest } = bodyOf(phone.items()[0]).body;
    const { csv: before, ...was } = first.body;
    expect(rest).toEqual(was);
    expect(csv).toBe(String(before).replace('800', '900'));
    expect(phone.items()).toHaveLength(1);
  });

  it.each([
    ['nothing said of it', {}, HAD, undefined],
    ['on credit', { paid_from: 'credit', supplier_id: 's1' }, 'On credit', 's1'],
    ['mobile money', { paid_from: 'mobile_money' }, 'Mobile money', undefined],
  ])('an entry kept before this version is read from what it says: %s', async (_, paid, chosen, supplier) => {
    const phone = phoneOf();
    const rowsOf = [{ key: 1, name: 'Test Basin', categoryId: '', categoryChosen: false, unitId: '', qty: '3', cost: '100', sell: '800' }, { key: 2, name: 'Test left', categoryId: '', categoryChosen: false, unitId: '', qty: '', cost: '', sell: '' }];
    await phone.engine.queue(offlineEntry({
      kind: 'items', key: 'k-1', scope: phone.scope, branchId: other, branchName: 'Test Shop B', body: { csv: 'name\nTest Basin', branch_id: other, ...paid }, now: new Date(),
      fix: { to: '/staff/retail/catalogue/import', draftName: `add-many:${uid}`, draft: { rows: rowsOf, where: null, pending: null, keys: [1] } },
    }));
    phone.connectivity.set(true);
    show(phone, <><Waiting /><AddManyForm /></>);
    await fix();
    await waitFor(() => expect(input('am-name-1').value).toBe('Test Basin'));
    expect(checked(chosen)).toBe('true');
    if (supplier) await waitFor(() => expect((screen.getByLabelText(/^Supplier/) as HTMLSelectElement).value).toBe(supplier));
    // Only what was in the entry.
    expect(input('am-name-2')).toBeNull();
    await saveList();
    await waitFor(() => expect(phone.items()[0]?.id).not.toBe('k-1'));
    expect(phone.items()[0]?.entry?.body).toMatchObject({ branch_id: other, ...paid });
    if (chosen === HAD) expect(phone.items()[0]?.entry?.body).not.toHaveProperty('paid_from');
  });

  it('keeps the shop and the categories that the form filled in by itself', async () => {
    writeLastGroup(uid, branch, 'c1');
    const phone = phoneOf();
    // The second row has a category chosen, which the form remembers as the last one once the list is saved.
    typed(`add-many:${uid}`, { rows: [1, 2].map((key) => ({ key, name: '', categoryId: key === 2 ? 'c2' : '', categoryChosen: key === 2, unitId: '', qty: '', cost: '', sell: '' })), where: null, pending: null });
    const view = await keptList(phone, () => row(2, 'Test Bar'));
    const first = bodyOf(phone.items()[0]).body;
    expect(first.csv).toMatch(/Test Basin.*Test Drinks/);
    expect(first.csv).toMatch(/Test Bar.*Test Soaps/);
    view.unmount();
    // Later, with another shop in use.
    show(phone, <><Waiting /><AddManyForm /></>, other);
    await fix();
    await waitFor(() => expect(input('am-name-1').value).toBe('Test Basin'));
    await saveList();
    await waitFor(() => expect(phone.items()[0]?.id).not.toBe(undefined));
    expect(phone.items()).toHaveLength(1);
    expect(bodyOf(phone.items()[0]).body).toEqual(first);
  });

  it('Fix from the list while the page is open: the line about the last list goes', async () => {
    const phone = phoneOf();
    await keptList(phone);
    expect(screen.getByTestId('am-result').textContent).toContain('1 item saved on this phone');
    await fix();
    await waitFor(() => expect(input('am-name-1').value).toBe('Test Basin'));
    expect(screen.queryByTestId('am-result')).toBeNull();
    expect(phone.items()[0]?.fixing).toHaveLength(1);
  });

  it('holds only the rows that were saved, and what was left in the form stays there', async () => {
    const phone = phoneOf();
    await keptList(phone, () => row(2, 'Test wrong', '3', 'abc'));
    const draft = phone.items()[0]?.entry?.fix?.draft as { rows: { name: string }[] };
    expect(draft.rows.map((r) => r.name)).toEqual(['Test Basin']);
    expect(input('am-name-2').value).toBe('Test wrong');
    await fix();
    // Its form has other work in it: nothing is written over, and nothing is there twice.
    expect(screen.getByText(/That form has other work in it/)).toBeTruthy();
    expect(input('am-name-2').value).toBe('Test wrong');
    expect(phone.items()[0]?.fixing).toBeUndefined();
  });

  it.each(['offline', 'online'])('%s, a change that comes too late is said, with the way to a new list', async (net) => {
    const phone = phoneOf();
    const view = await keptList(phone);
    const [copy] = phone.items();
    if (net === 'online') phone.connectivity.set(true);
    await fix();
    await waitFor(() => expect(input('am-name-1').value).toBe('Test Basin'));
    type('am-sell-1', '900');
    await phone.store.putItem({ ...copy!, state: 'sending' });
    for (let tries = 0; tries < 2; tries += 1) {
      await saveList();
      expect(await screen.findAllByText(LATE)).toHaveLength(1);
    }
    expect(screen.queryByText(/Send it again to check/)).toBeNull();
    expect((await phone.store.outbox(phone.scope)).map((i) => i.id)).toEqual([copy!.id]);
    expect(imported.mock.calls.filter((c) => (c as unknown[])[1] === false)).toEqual([]);
    expect(input('am-sell-1').value.replace(/\D/g, '')).toBe('900');
    // Also when the page is opened again.
    view.unmount();
    show(phone, <AddManyForm />);
    expect(await screen.findAllByText(LATE)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Start a new list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear it' }));
    await waitFor(() => expect(input('am-name-1').value).toBe(''));
    expect(input('am-name-1').closest('fieldset')?.disabled).toBe(false);
    expect(screen.queryByText(LATE)).toBeNull();
  });

  it('left as it was from another tab: said too', async () => {
    const phone = phoneOf();
    await keptList(phone);
    await fix();
    await waitFor(() => expect(input('am-name-1').value).toBe('Test Basin'));
    const tabB = phoneOf({ store: phone.store });
    await tabB.engine.load();
    await tabB.engine.leaveAsItWas(phone.items()[0]!.id);
    await saveList();
    expect(await screen.findByText(/The entry was left as it was, so this change is not saved/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start a new list' })).toBeTruthy();
  });
});

it('a count whose first one went meanwhile says that it is saved as a new one', async () => {
  rememberOnline(new Date(Date.now() - 3_600_000).toUTCString());
  const phone = phoneOf();
  await phone.engine.queue(offlineEntry({
    kind: 'stocktake', key: 'k-1', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', now: new Date(), body: { branch_id: branch, commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] },
    fix: { to: '/staff/retail/stocktake', draftName: COUNT_FIX_DRAFT, draft: { branchId: branch, counts: { p1: '8' }, packCounts: {}, listed: ['p1'], done: ['p1'] } },
  }));
  const [copy] = phone.items();
  const list = show(phone, <Waiting />);
  await fix();
  list.unmount();
  show(phone, <StocktakePage />);
  await screen.findByTestId('being-changed');
  const words = 'The first count was already sent. This is saved as a new count.';
  expect(screen.queryByText(words)).toBeNull();
  await phone.store.putItem({ ...copy!, state: 'sending' });
  await act(() => phone.engine.load());
  expect(screen.queryByTestId('being-changed')).toBeNull();
  expect(screen.getByText(words)).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Review the count/ })));
  await screen.findByTestId('count-phone-review');
  expect(screen.getByText(words)).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save the count' })));
  await screen.findByTestId('kept-on-phone');
  expect(phone.items()).toHaveLength(2);
});

it('a stock count opened with Fix and saved unchanged is the same count', async () => {
  rememberOnline(new Date(Date.now() - 3_600_000).toUTCString());
  const phone = phoneOf();
  const body = { branch_id: branch, commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] };
  await phone.engine.queue(offlineEntry({
    kind: 'stocktake', key: 'k-1', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', now: new Date(), body,
    fix: { to: '/staff/retail/stocktake', draftName: COUNT_FIX_DRAFT, draft: { branchId: branch, counts: { p1: '8' }, packCounts: {}, listed: ['p1'], done: ['p1'] } },
  }));
  const saveAgain = async () => {
    const id = phone.items()[0]!.id;
    const list = show(phone, <Waiting />);
    await fix();
    list.unmount();
    const page = show(phone, <StocktakePage />);
    await screen.findByTestId('being-changed');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Review the count/ })));
    await screen.findByTestId('count-phone-review');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save the count' })));
    await screen.findByTestId('kept-on-phone');
    page.unmount();
    expect(phone.items()).toHaveLength(1);
    expect(phone.items()[0]!.id).not.toBe(id);
    return bodyOf(phone.items()[0]);
  };
  // From here on it is a count that the page itself has written.
  const first = await saveAgain();
  expect(first).toMatchObject({ branchId: branch, body });
  const { occurredAt } = phone.items()[0]!;
  // The new count says when its items were counted, so that the server judges the sales since then (ADR-154). That time stays, however often it is opened.
  const lines = [{ ...body.lines[0], since: { occurred_at: occurredAt, online_as_of: expect.any(String) } }];
  const second = await saveAgain();
  expect(second).toEqual({ ...first, body: { ...first.body, lines } });
  expect(await saveAgain()).toEqual(second);
});

describe('what a form says of the first entry', () => {
  const DATED_TODAY = 'If you save the change, the payment is dated today.';
  const KEEPS = `${DATED_TODAY} To keep the first day, tap Send as it was.`;
  const ONLY_TODAY = `${KEEPS} It must be sent today: tomorrow that day is too far back.`;
  const TOO_OLD = `${DATED_TODAY} Send as it was would be refused, because that day cannot be kept.`;
  const noBackdate = { ...me, permissions: (me.permissions ?? []).filter((p) => p !== 'retail.entry.backdate') } as Me;
  const payment = FORMS.find((f) => f.form === 'a payment of a sale')!;
  const onAccount = FORMS.find((f) => f.form === 'a payment on account')!;

  /** A payment taken `days` ago, and kept on the phone that day. */
  async function takenBefore(phone: Phone, form: Form, days = 1) {
    typed(form.name, { ...form.draft, paidOn: daysBefore(today, days) });
    const { unmount } = show(phone, form.node());
    await submit(form.button);
    await screen.findByTestId('kept-on-phone');
    const [item] = phone.items();
    expect(item?.entry?.body.paid_on).toBe(daysBefore(today, days));
    unmount();
    await phone.store.putItem({ ...item!, occurredAt: new Date(Date.parse(item!.occurredAt) - days * 86_400_000).toISOString() });
    await act(() => phone.engine.load());
  }

  it.each([true, false])('a payment of a sale counted when the buyer pays (%s) says that it gets the new day', async (counted) => {
    const phone = phoneOf();
    await takenBefore(phone, payment);
    show(phone, <><Waiting /><PayPanel sale={{ ...sale, counted_when_paid: counted } as Sale} full={false} onDone={() => undefined} /></>);
    await fix();
    const note = await screen.findByTestId('being-changed');
    expect(note.textContent?.includes(`The money was taken on ${showDayMonth(yesterday)}. ${KEEPS}`)).toBe(counted);
    await submit(payment.button);
    await screen.findByTestId('kept-on-phone');
    expect(phone.items()[0]?.entry?.body.paid_on).toBe(counted ? today : yesterday);
  });

  it('so does a payment on account that pays such a sale', async () => {
    const phone = phoneOf();
    await takenBefore(phone, onAccount);
    countedWhenPaid = true;
    show(phone, <><Waiting />{onAccount.node()}</>);
    await fix();
    const note = await screen.findByTestId('being-changed');
    await waitFor(() => expect(note.textContent).toContain(`The money was taken on ${showDayMonth(yesterday)}. ${KEEPS}`));
  });

  // The server keeps the day of a payment sent later only one day back, or for someone who may enter earlier days (ADR-152 decision 2).
  it.each([
    ['a payment of a sale', 1, 'may enter earlier days', me, KEEPS],
    ['a payment of a sale', 3, 'may enter earlier days', me, KEEPS],
    ['a payment of a sale', 1, 'may not', noBackdate, ONLY_TODAY],
    ['a payment of a sale', 3, 'may not', noBackdate, TOO_OLD],
    ['a payment on account', 3, 'may enter earlier days', me, KEEPS],
    ['a payment on account', 1, 'may not', noBackdate, ONLY_TODAY],
    ['a payment on account', 3, 'may not', noBackdate, TOO_OLD],
  ])('%s of %i days ago, for someone who %s, says what Send as it was does', async (which, days, _, who, words) => {
    const phone = phoneOf();
    const old = { ...sale, sale_date: daysBefore(today, 5) } as Sale;
    const openSales = retail.customerBalance;
    Object.assign(retail, { customerBalance: async (id: string) => { const b = await openSales(id); return { ...b, open_sales: (b.open_sales ?? []).map((s) => ({ ...s, sale_date: old.sale_date })) }; } });
    const ofSale = which === 'a payment of a sale';
    const form = ofSale ? { ...payment, node: () => <PayPanel sale={old} full={false} onDone={() => undefined} /> } : onAccount;
    await takenBefore(phone, form, days);
    countedWhenPaid = true;
    show(phone, <><Waiting />{ofSale ? <PayPanel sale={{ ...old, counted_when_paid: true } as Sale} full={false} onDone={() => undefined} /> : form.node()}</>, branch, undefined, who);
    await fix();
    const note = await screen.findByTestId('being-changed');
    const said = `The money was taken on ${showDayMonth(daysBefore(today, days))}. ${words}`;
    await waitFor(() => expect([...note.querySelectorAll('p')].map((p) => p.textContent)).toContain(said));
  });

  const suggest = (minor: number) => Object.assign(retail, { savingsSuggestion: async () => ({ ...(await createMockRetail().savingsSuggestion({ branchId: branch, date: today })), existing_id: undefined, may_change_amount: true, suggested_minor: minor, available_minor: 2000, daily_profit_minor: 2000 }) });
  it.each([[900, true], [400, false]])('savings left to the suggestion, which is %i now', async (now, differs) => {
    const phone = phoneOf();
    suggest(400);
    const savings = FORMS.find((f) => f.form === 'a savings record')!;
    typed(savings.name, savings.draft);
    const { unmount } = show(phone, savings.node());
    await submit(savings.button);
    await screen.findByTestId('kept-on-phone');
    unmount();
    suggest(now);
    show(phone, <><Waiting />{savings.node()}</>);
    await fix();
    await screen.findByTestId('being-changed');
    await screen.findByLabelText(/^Amount to save/);
    const note = () => screen.queryByTestId('first-suggestion')?.textContent;
    if (!differs) return expect(note()).toBeUndefined();
    expect(note()).toBe('The suggestion was UGX 400 when you first saved this. It is UGX 900 now, and that is saved if you leave the amount blank.');
    // With an amount typed the suggestion is not what is saved.
    type('savings-amount', '400');
    expect(note()).toBeUndefined();
  });
});

describe('Discard under Saved on this phone', () => {
  async function kept(phone: Phone) {
    const [expense] = FORMS;
    typed(expense!.name, expense!.draft);
    show(phone, expense!.node());
    await submit(expense!.button);
    return screen.findByTestId('kept-on-phone');
  }

  it('says to the one who just did it that it is discarded, not that it was already', async () => {
    const phone = phoneOf();
    const panel = await kept(phone);
    fireEvent.click(within(panel).getByRole('button', { name: 'Discard' }));
    await act(async () => void fireEvent.click(within(panel).getByRole('button', { name: 'Discard' })));
    expect(within(panel).getByRole('status').textContent).toBe('Discarded. It is not sent.');
  });

  it('says that it was already when another tab did it, or an earlier visit', async () => {
    const phone = phoneOf();
    const panel = await kept(phone);
    const [item] = phone.items();
    const tabB = phoneOf({ store: phone.store });
    await tabB.engine.load();
    await tabB.engine.takeBack(item!.id, 'discarded');
    await act(() => phone.engine.load());
    expect(within(panel).getByRole('status').textContent).toBe(SETTLED_WORDS.discarded);
    cleanup();
    const later = phoneOf({ store: phone.store });
    await later.engine.load();
    show(later, <KeptOnPhone item={item!} onNew={() => undefined} />);
    expect(screen.getByRole('status').textContent).toBe(SETTLED_WORDS.discarded);
  });
});
