// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { retail, type Sale } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { forgetServerTime, hearServerTime, learnServerTime, serverNow } from '../api/server-time';
import { router as appRouter } from '../app/router';
import { MARK, tabWork } from '../app/tab-work';
import { StaffContext } from '../areas/staff/context';
import { PayoffQuotePanel } from '../areas/staff/lending/actions';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { ExpenseForm } from '../areas/staff/retail/expenses';
import { ReceiveBlindPage } from '../areas/staff/retail/goods-receive';
import { sayRestored } from '../areas/staff/retail/idempotency';
import { LandedCostNewPage } from '../areas/staff/retail/landed-cost-new';
import { RestockForm } from '../areas/staff/retail/restock';
import { PayPanel, payDraftOf } from '../areas/staff/retail/sale-actions';
import { SavingsForm } from '../areas/staff/retail/savings';
import { SupplierBillNewPage } from '../areas/staff/retail/supplier-bill-new';
import { SupplierCreditNewPage } from '../areas/staff/retail/supplier-credit-new';
import { TransferForm } from '../areas/staff/retail/transfer';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { rememberOnline } from './connectivity';
import { OfflineProvider } from './offline-context';
import { testOffline } from './test-kit';

// Issue #1842, review of #1843: a day that nobody chose is today, when the form is drawn and when it is saved, also when the server's time is heard after the
// form was opened. A day that somebody chose stays. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 30000 });

const HOUR = 3_600_000;
const me = { ...mockMe('admin'), modules: ['retail', 'lending'], module_capabilities: { retail: ['purchasing'] } } as Me;
const uid = me.user_id ?? '';
const branch = me.branches?.[0]?.id ?? '';
const other = me.branches?.[1]?.id ?? '';
const realNow = Date.now.bind(Date);
const realPage = performance.now.bind(performance);
const dayOf = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(at);
const dayBack = (days: number) => dayOf(realNow() - days * 24 * HOUR);
const TODAY = dayBack(0);

/** The phone's clock is `hours` wrong; `page`: the hours that its page clock went on, which stands still while the phone sleeps. */
function phoneIs(hours: number, page = 0) {
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + hours * HOUR);
  vi.spyOn(performance, 'now').mockImplementation(() => realPage() + page * HOUR);
}
const serverSays = (hours = 0) => act(() => hearServerTime(new Date(realNow() + hours * HOUR).toUTCString()));
const lookedAt = () => act(() => void window.dispatchEvent(new Event('focus')));

const product = { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100, sell_minor: 100, cost_minor: 60, version: 3 };
const CATEGORIES = [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }];
const sent = vi.fn();
const takes = (id = 'x1') => async (...args: unknown[]) => { sent(args.find((a) => typeof a === 'object' && a !== null)); return { id }; };
beforeEach(async () => {
  forgetServerTime();
  sessionStorage.clear();
  localStorage.clear();
  sent.mockClear();
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
  rememberOnline(new Date(realNow() - 60_000).toUTCString());
  Object.assign(retail, createMockRetail(), {
    createExpense: takes(), createSavings: takes(), createBanking: takes(), createWithdrawal: takes(), createAdvance: takes(), createRepayment: takes(), createPurchase: takes(), createTransfer: takes(), paySale: takes(),
    savingsSuggestion: async ({ date }: { date: string }) => ({ business_date: date, suggestion_token: `t-${date}`, suggested_minor: 500, available_minor: 900, daily_profit_minor: 900, may_change_amount: true }),
    bankingExpected: async ({ date }: { date: string }) => ({ business_date: date, expected_minor: 900, banked_so_far_minor: 0 }),
    listAdvances: async () => [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }],
    listExpenseCategories: async () => CATEGORIES,
    listCashParties: async () => [{ id: 'y1', name: 'Test Owner 01', active: true }],
    listSuppliers: async () => [{ id: 's1', name: 'Test Supplier', active: true }],
    getSupplierBill: async () => ({ id: 'b1', bill_no: 'B-1', supplier_name: 'Test Supplier', status: 'posted', open_minor: 900, total_minor: 900, lines: [] }),
    listSupplierCredits: async () => ({ items: [] }),
  });
  const read = await retail.capabilities();
  await retail.changeCapabilities({ purchasing: true }, read.version);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function open(page: ReactElement, to = '/staff/retail', online = true) {
  const phone = testOffline(me, { online })!;
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], CATEGORIES);
  const history = createMemoryHistory({ initialEntries: [to] });
  const around = (inside: ReactElement) => (
    <QueryClientProvider client={client}><OfflineProvider value={phone}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}>{inside}</StaffContext.Provider>
    </OfflineProvider></QueryClientProvider>
  );
  // A page of its own reads its route; a form in a page does not.
  if (to !== '/staff/retail') {
    const root = createRootRoute();
    const own = createRoute({ getParentRoute: () => root, path: to, component: () => page });
    const rest = createRoute({ getParentRoute: () => root, path: '$', component: () => null });
    const router = createRouter({ routeTree: root.addChildren([own, rest]), history });
    return { phone, ...render(around(<RouterProvider router={router as never} />)) };
  }
  const router = createRouter({ routeTree: appRouter.routeTree, history });
  const shown = render(<RouterContextProvider router={router as never}>{around(page)}</RouterContextProvider>);
  return { phone, ...shown };
}

interface Form { on: string; id: string; name: string; date: string; typed: Record<string, unknown>; at: () => ReactElement; to?: string; body?: string }
const FORMS: Form[] = [
  { on: 'an expense', id: 'expense-date', name: `expense:${uid}:${branch}`, date: 'date', typed: { categoryId: 'c1', itemId: 'i1', amount: '300' }, at: () => <ExpenseForm branchId={branch} />, body: 'business_date' },
  { on: 'savings', id: 'savings-date', name: `savings:${uid}:${branch}`, date: 'date', typed: { amount: '300', reason: 'Test reason' }, at: () => <SavingsForm branchId={branch} />, body: 'business_date' },
  { on: 'a banking', id: 'banking-date', name: `banking:${uid}:${branch}`, date: 'date', typed: { amount: '300' }, at: () => <BankingForm branchId={branch} />, body: 'business_date' },
  { on: 'a withdrawal', id: 'withdrawal-date', name: `withdrawal:${uid}:${branch}`, date: 'date', typed: { amount: '300' }, at: () => <WithdrawalForm branchId={branch} />, body: 'business_date' },
  { on: 'an advance', id: 'advance-date', name: `advance:${uid}:${branch}`, date: 'date', typed: { partyId: 'y1', principal: '300' }, at: () => <AdvanceForm branchId={branch} />, body: 'business_date' },
  { on: 'a repayment', id: 'repay-date', name: `repayment:${uid}:${branch}`, date: 'date', typed: { advanceId: 'a1', amount: '300' }, at: () => <RepaymentForm branchId={branch} />, body: 'paid_on' },
  { on: 'a delivery', id: 'bought-on', name: `restock:${uid}`, date: 'purchasedOn', typed: { supplierId: 's1', lines: [{ product, cost: '60', sell: '100', qtyByBranch: { [branch]: '1' } }] }, at: () => <RestockForm />, body: 'purchased_on' },
  { on: 'a move', id: 'transfer-date', name: `transfer:${uid}:${branch}`, date: 'transferDate', typed: { toBranchId: other, lines: [{ product, qty: '1' }] }, at: () => <TransferForm fromBranchId={branch} />, body: 'transfer_date' },
];
// Their date box always stands, and what it shows is what is sent.
const PAPERS: Form[] = [
  { on: 'a supplier invoice', id: 'bill-date', name: `supplier-bill:${uid}`, date: 'billDate', typed: { supplierRef: 'T-1' }, at: () => <SupplierBillNewPage />, to: '/staff/retail/supplier-bills/new' },
  { on: 'a supplier credit note', id: 'credit-date', name: `supplier-credit:${uid}`, date: 'creditDate', typed: { billId: 'b1' }, at: () => <SupplierCreditNewPage />, to: '/staff/retail/supplier-credits/new' },
  { on: 'goods received', id: 'receive-date', name: `goods-received:${uid}:blind`, date: 'receivedOn', typed: { deliveryRef: 'T-1' }, at: () => <ReceiveBlindPage />, to: '/staff/retail/goods-received/new' },
  { on: 'a landed cost', id: 'landed-date', name: `landed-cost:${uid}`, date: 'costDate', typed: { supplierRef: 'T-1' }, at: () => <LandedCostNewPage />, to: '/staff/retail/landed-costs/new' },
];

const box = (id: string) => document.getElementById(id) as HTMLInputElement | null;
const kept = (name: string) => JSON.parse(tabWork.getItem(`retail-draft:${name}`) ?? '{}') as { key: string; draft: Record<string, unknown> };
/** Types in the form: its own draft, with the day it holds, and what was typed in it. */
async function type(form: Form, more: Record<string, unknown> = {}) {
  await waitFor(() => expect(kept(form.name).key).toBeTruthy());
  const own = kept(form.name);
  tabWork.setItem(`retail-draft:${form.name}`, JSON.stringify({ ...own, draft: { ...own.draft, ...form.typed, ...more } }));
  tabWork.setItem(`retail-draft-busy:${form.name}`, '1');
  act(() => sayRestored(form.name));
  await waitFor(() => expect(box(form.id)).toBeTruthy());
}
const submit = () => waitFor(() => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button[type=submit]')].find((b) => /^(Save|Move|Send|Record)/.test(b.textContent ?? ''));
  expect(button).toBeTruthy();
  expect(button!.disabled || button!.getAttribute('aria-disabled') === 'true' || button!.hasAttribute('data-not-ready')).toBe(false);
  fireEvent.click(button!);
});
async function body(form: Form): Promise<{ day: string; reason: unknown }> {
  await submit();
  await waitFor(() => expect(sent).toHaveBeenCalled());
  const b = sent.mock.calls[0]![0] as Record<string, unknown>;
  return { day: (b[form.body!] as string | undefined) ?? TODAY, reason: b.date_reason };
}

const WRONG = [{ phone: 'a day behind', hours: -30 }, { phone: 'a day ahead', hours: 30 }];
const WHEN = [
  { when: 'opened before the server is heard', before: (hours: number) => phoneIs(hours) },
  // Heard, then asleep for two hours: the page's own clock stood still.
  { when: 'opened after the phone slept', before: (hours: number) => { phoneIs(hours - 2); serverSays(-2); phoneIs(hours); } },
];
const CASES = WRONG.flatMap((w) => WHEN.map((t) => ({ ...w, ...t })));

describe.each(CASES)('phone $phone, the form $when: the day nobody chose follows the server', ({ hours, before }) => {
  it.each(FORMS)('$on is saved on today, with no earlier day and no reason', async (form) => {
    before(hours);
    open(form.at(), form.to);
    await type(form);
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
    expect(await body(form)).toEqual({ day: TODAY, reason: undefined });
  });

  it.each(PAPERS)('$on shows today', async (form) => {
    before(hours);
    open(form.at(), form.to);
    await type(form);
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
  });

  it('the day to pay off a loan is today', () => {
    before(hours);
    open(<PayoffQuotePanel loan={{ id: 'l1' } as never} />);
    serverSays();
    expect(box('payoff-date')?.value).toBe(TODAY);
  });
});

describe.each(WRONG)('phone $phone: a day that somebody chose stays', ({ hours }) => {
  it.each(FORMS)('$on', async (form) => {
    phoneIs(hours);
    open(form.at(), form.to);
    await type(form, { [form.date]: dayBack(4), dateReason: 'Test reason here' });
    expect(box(form.id)?.value).toBe(dayBack(4));
    serverSays();
    expect(box(form.id)?.value).toBe(dayBack(4));
    expect((await body(form)).day).toBe(dayBack(4));
  });

  it.each(PAPERS)('$on', async (form) => {
    phoneIs(hours);
    open(form.at(), form.to);
    await type(form, { [form.date]: dayBack(4) });
    serverSays();
    expect(box(form.id)?.value).toBe(dayBack(4));
  });
});

describe('a normal midnight, with the form open (issue #1552)', () => {
  const yesterdayEvening = () => { phoneIs(-24, -24); serverSays(-24); };
  const nextDay = () => { phoneIs(0); lookedAt(); };

  it.each(FORMS)('$on: the day nobody chose goes on to today', async (form) => {
    yesterdayEvening();
    open(form.at(), form.to);
    await type(form);
    expect(box(form.id)?.value).toBe(dayBack(1));
    nextDay();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
    expect(await body(form)).toEqual({ day: TODAY, reason: undefined });
  });

  it.each(PAPERS)('$on: the day nobody chose goes on to today', async (form) => {
    yesterdayEvening();
    open(form.at(), form.to);
    await type(form);
    nextDay();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
  });

  it.each([...FORMS, ...PAPERS])('$on: a day tapped in the calendar stays', async (form) => {
    yesterdayEvening();
    open(form.at(), form.to);
    await type(form);
    fireEvent.change(box(form.id)!, { target: { value: dayBack(3) } });
    expect(box(form.id)?.value).toBe(dayBack(3));
    nextDay();
    expect(box(form.id)?.value).toBe(dayBack(3));
  });

  it.each(FORMS)('$on sent with no answer, and sent again the next day, goes as it first went', async (form) => {
    yesterdayEvening();
    const fails = async (...args: unknown[]) => { sent(args.find((a) => typeof a === 'object' && a !== null)); throw Object.assign(new Error('Test'), { status: 500 }); };
    Object.assign(retail, { createExpense: fails, createSavings: fails, createBanking: fails, createWithdrawal: fails, createAdvance: fails, createRepayment: fails, createPurchase: fails, createTransfer: fails });
    open(form.at(), form.to);
    await type(form);
    // The mark that the client sets as a request goes (api/sent-keys.ts); the mock is called in its place.
    tabWork.setItem(MARK + kept(form.name).key, String(realNow() - 24 * HOUR));
    await submit();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    nextDay();
    await submit();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls[1]![0]).toEqual(sent.mock.calls[0]![0]);
  });
});

describe('a draft that an older version left on the phone', () => {
  const left = (form: Form, draft: Record<string, unknown>, busy: boolean) => {
    tabWork.setItem(`retail-draft:${form.name}`, JSON.stringify({ key: 'k-old', draft }));
    if (busy) tabWork.setItem(`retail-draft-busy:${form.name}`, '1');
  };
  /** The draft as a version before this one kept it: with the day the form was opened on. */
  async function asOnce(form: Form, day: string, typed: Record<string, unknown>) {
    const first = open(form.at(), form.to);
    await waitFor(() => expect(kept(form.name).key).toBeTruthy());
    const { draft } = kept(form.name);
    first.unmount();
    sessionStorage.clear();
    return { ...draft, ...typed, [form.date]: day };
  }

  it.each(FORMS)('$on: with something typed it opens, and keeps its day, which may have been chosen', async (form) => {
    serverSays();
    left(form, await asOnce(form, dayBack(2), { ...form.typed, dateReason: 'Test reason here' }), true);
    open(form.at(), form.to);
    await waitFor(() => expect(box(form.id)?.value).toBe(dayBack(2)));
    expect((await body(form)).day).toBe(dayBack(2));
  });

  it.each([...FORMS, ...PAPERS.filter((f) => f.id !== 'credit-date')])('$on: one that was only looked at opens on today', async (form) => {
    serverSays();
    left(form, await asOnce(form, dayBack(2), {}), false);
    open(form.at(), form.to);
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
  });
});

describe('Save just after a long sleep, before the server has answered', () => {
  const sale = { id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: dayBack(5), status: 'completed', payment_method: 'credit', total_minor: 900, balance_minor: 900, paid_minor: 0, lines: [] } as unknown as Sale;
  const PAY: Form = { on: 'a payment', id: 'pay-sale-1-date', name: payDraftOf(uid, 'sale-1', 'part'), date: 'paidOn', typed: { amount: '300', method: 'cash' }, at: () => <PayPanel sale={sale} full={false} onDone={() => undefined} />, body: 'paid_on' };
  const answers = (ms: number, headers: Record<string, string> = { 'Bms-Build': 'test' }) =>
    vi.stubGlobal('fetch', vi.fn((_: string, init?: RequestInit) => new Promise((done, fail) => {
      init?.signal?.addEventListener('abort', () => fail(new DOMException('Test', 'TimeoutError')));
      setTimeout(() => done(new Response('{}', { status: 200, headers: { Date: new Date(realNow()).toUTCString(), ...headers } })), ms);
    })));
  async function asleep(form: Form, online = true) {
    phoneIs(-32);
    serverSays(-2);
    open(form.at(), form.to, online);
    await type(form);
    phoneIs(-30);
  }

  it('one tap waits for the answer, and the payment goes with the day of the server', async () => {
    await asleep(PAY);
    answers(300);
    await submit();
    expect(sent).not.toHaveBeenCalled();
    expect(await waitFor(() => { expect(sent).toHaveBeenCalledTimes(1); return (sent.mock.calls[0]![0] as Record<string, unknown>).paid_on; })).toBe(TODAY);
  });

  const FILLED = ['savings-date', 'banking-date'];
  it.each(FORMS.filter((f) => !FILLED.includes(f.id)))('$on: one tap, and it is saved on today', async (form) => {
    await asleep(form);
    answers(300);
    await submit();
    expect(sent).not.toHaveBeenCalled();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    const b = sent.mock.calls[0]![0] as Record<string, unknown>;
    expect([b[form.body!] ?? TODAY, b.date_reason]).toEqual([TODAY, undefined]);
  });

  it.each(FORMS.filter((f) => FILLED.includes(f.id)))('$on: one tap is enough where the figures stay the same', async (form) => {
    await asleep(form);
    answers(300);
    await submit();
    expect(sent).not.toHaveBeenCalled();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  });

  it('with no internet nothing waits', async () => {
    await asleep(FORMS[0]!, false);
    const asks = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', asks);
    await submit();
    expect(await screen.findByText(/saved on this phone/i)).toBeTruthy();
    expect(asks).not.toHaveBeenCalled();
  });

  it('with no answer in its time it goes with what is known, still on one tap', async () => {
    await asleep(PAY);
    answers(60_000);
    await submit();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1), { timeout: 8000 });
    expect((sent.mock.calls[0]![0] as Record<string, unknown>).paid_on).toBe(dayOf(realNow() - 30 * HOUR));
  });

  it('a second tap while it waits saves nothing twice', async () => {
    await asleep(PAY);
    answers(300);
    await submit();
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('somebody who leaves the page while it waits has saved it', async () => {
    await asleep(PAY);
    answers(60_000);
    await submit();
    cleanup();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  });

  it.each(FORMS.filter((f) => FILLED.includes(f.id)))('$on: an amount filled in for another day is looked at first, and the next tap saves it', async (form) => {
    Object.assign(retail, {
      bankingExpected: async ({ date }: { date: string }) => ({ business_date: date, expected_minor: date === TODAY ? 700 : 900, banked_so_far_minor: 0 }),
      savingsSuggestion: async ({ date }: { date: string }) => ({ business_date: date, suggestion_token: `t-${date}`, suggested_minor: date === TODAY ? 700 : 500, available_minor: 900, daily_profit_minor: 900, may_change_amount: true }),
    });
    await asleep({ ...form, typed: {} });
    lookedAt();
    await waitFor(() => expect(box(form.id)?.value).not.toBe(TODAY));
    answers(300);
    await submit();
    expect(await screen.findByText(/It is another day now/)).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    expect((await body(form)).day).toBe(TODAY);
    // Savings left at the suggestion name it by its token.
    expect(sent.mock.calls[0]![0]).toMatchObject(form.id === 'savings-date' ? { suggestion_token: `t-${TODAY}` } : { amount_minor: 700 });
    expect(screen.queryByText(/It is another day now/)).toBeNull();
  });

  it('believes the time of our own server alone: a sign-in page of a shop wifi says nothing', async () => {
    answers(0, { 'content-type': 'text/html' });
    await learnServerTime();
    expect(serverNow()).toBeNull();
    answers(0);
    await learnServerTime();
    expect(serverNow()).not.toBeNull();
  });
});
