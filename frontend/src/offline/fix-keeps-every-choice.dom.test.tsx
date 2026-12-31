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
import { createMockRetail, mockMe } from '../api/retail-mock';
import { StaffContext } from '../areas/staff/context';
import { AddManyForm } from '../areas/staff/retail/add-many';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { PriceForm } from '../areas/staff/retail/catalogue-products';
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
import { EntryState } from './entry-state';
import { OfflineProvider, useOutbox } from './offline-context';
import type { OutboxItem } from './outbox';
import { testOffline } from './test-kit';

// Second and third review of #1806 (issue #1741): Fix of an entry that waits keeps every choice in it (the money, the shop, the day, the supplier, the
// customer), and a change that comes too late is said in every form, with a way on. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

const LATE = 'It was already on its way, so it was not changed. When it is recorded, you can change it in its list.';
const me = mockMe('admin');
const [branch = '', other = ''] = (me.branches ?? []).map((b) => b.id ?? '');
const uid = me.user_id ?? '';
const today = businessToday();
const yesterday = daysBefore(today, 1);
const product = { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100, sell_minor: 100, cost_minor: 60, version: 3 } as unknown as Product;
const sale = { id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: yesterday, status: 'completed', payment_method: 'credit', total_minor: 900, sale_balance_minor: 900, balance_minor: 900, paid_minor: 0, lines: [] } as unknown as Sale;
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
function show(phone: Phone, node: ReactElement, at = branch, chooseBranch: (id: string) => void = () => undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'o1', name: 'Test Owner 01', kind: 'owner', active: true }, { id: 'o2', name: 'Test Owner 02', kind: 'owner', active: true }]);
  client.setQueryData(['retail', 'stock', branch, '', false], [{ product_id: 'p1', code: 'TST-1', description: 'Test Soap', unit: 'pc', qty: '10' }]);
  client.setQueryData(['retail', 'advances', 'open'], [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }]);
  return render(
    <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: at, chooseBranch }}><OfflineProvider value={phone}>{node}</OfflineProvider></StaffContext.Provider></QueryClientProvider>,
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
