// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, useSearch } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { retail, type Sale } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { forgetServerTime, hearServerTime, learnServerTime, serverNow } from '../api/server-time';
import { router as appRouter } from '../app/router';
import { MARK, tabWork } from '../app/tab-work';
import { useOnTime } from '../app/ui/useOnTime';
import { StaffContext } from '../areas/staff/context';
import { PayoffQuotePanel } from '../areas/staff/lending/actions';
import { AdvanceForm, RepaymentForm } from '../areas/staff/retail/advances';
import { BankingForm } from '../areas/staff/retail/banking';
import { ExpenseForm } from '../areas/staff/retail/expenses';
import { ReceiveBlindPage } from '../areas/staff/retail/goods-receive';
import { sayRestored, spendKey, useDayDraft } from '../areas/staff/retail/idempotency';
import { LandedCostNewPage } from '../areas/staff/retail/landed-cost-new';
import { RestockForm } from '../areas/staff/retail/restock';
import { PayPanel, payDraftOf } from '../areas/staff/retail/sale-actions';
import { SavingsForm } from '../areas/staff/retail/savings';
import { SupplierBillNewPage } from '../areas/staff/retail/supplier-bill-new';
import { SupplierCreditNewPage } from '../areas/staff/retail/supplier-credit-new';
import { DoneToast } from '../areas/staff/retail/toast';
import { TransferForm } from '../areas/staff/retail/transfer';
import { WithdrawalForm } from '../areas/staff/retail/withdrawals';
import { rememberOnline } from './connectivity';
import { EntryState } from './entry-state';
import { OfflineProvider, useOutbox } from './offline-context';
import { applyOutcome, classifyEntry, type OutboxItem } from './outbox';
import { testOffline } from './test-kit';

// Issue #1842, reviews of #1843: a form is for the business day it was opened on, by the time of the server, also when that is heard after the form was opened.
// Only a correction of the clock moves a day nobody chose, never a normal midnight. A day that somebody chose stays. Every person, shop, name and figure is invented.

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

/** The person goes to another page; the app, with its notices, stays. */
let leavePage: () => void = () => undefined;
function Here({ page }: { page: ReactElement }) {
  const [here, setHere] = useState(true);
  leavePage = () => act(() => setHere(false));
  return here ? page : null;
}
const Waiting = () => <div data-testid="waiting">{useOutbox().items.map((i) => <div key={i.id} data-testid={`row-${i.id}`}><EntryState item={i} /></div>)}</div>;
const newPhone = (online = true) => {
  const phone = testOffline(me, { online })!;
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  return phone;
};

function open(page: ReactElement, to = '/staff/retail', online = true, { person = me, phone = newPhone(online), list = false }: { person?: Me; phone?: ReturnType<typeof newPhone>; list?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], CATEGORIES);
  const history = createMemoryHistory({ initialEntries: [to] });
  const around = (inside: ReactElement) => (
    <QueryClientProvider client={client}><OfflineProvider value={phone}>
      <StaffContext.Provider value={{ me: person, branch, chooseBranch: () => true }}>{list && <Waiting />}<Here page={inside} /></StaffContext.Provider>
      <DoneToast />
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
async function type(form: Form, more: Record<string, unknown> = {}, online = true) {
  await waitFor(() => expect(kept(form.name).key).toBeTruthy());
  const own = kept(form.name);
  tabWork.setItem(`retail-draft:${form.name}`, JSON.stringify({ ...own, draft: { ...own.draft, ...form.typed, ...more } }));
  tabWork.setItem(`retail-draft-busy:${form.name}`, '1');
  act(() => sayRestored(form.name));
  // With no internet most of these forms show no day.
  if (online) await waitFor(() => expect(box(form.id)).toBeTruthy());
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

  it.each([...FORMS, ...PAPERS])('$on, closed and opened again: also the day that the phone calls today, and nothing asks to check it', async (form) => {
    for (const day of [dayBack(4), dayOf(realNow() + hours * HOUR)]) {
      forgetServerTime();
      phoneIs(hours);
      const first = open(form.at(), form.to);
      await type(form, { [form.date]: day });
      first.unmount();
      open(form.at(), form.to);
      await waitFor(() => expect(box(form.id)?.value).toBe(day));
      expect(screen.queryByText(/Check the date/)).toBeNull();
      if (day < TODAY) {
        serverSays();
        expect(box(form.id)?.value).toBe(day);
      }
      cleanup();
      sessionStorage.clear();
    }
  });

  it.each(PAPERS)('$on', async (form) => {
    phoneIs(hours);
    open(form.at(), form.to);
    await type(form, { [form.date]: dayBack(4) });
    serverSays();
    expect(box(form.id)?.value).toBe(dayBack(4));
  });
});

const WHY = { dateReason: 'Test reason here' };
describe('a normal midnight, with the form open (issue #1552)', () => {
  const yesterdayEvening = () => { phoneIs(-24, -24); serverSays(-24); };
  const nextDay = () => { phoneIs(0); lookedAt(); };

  it.each(FORMS)('$on: it stays on the day it was opened on', async (form) => {
    yesterdayEvening();
    open(form.at(), form.to);
    await type(form, WHY);
    expect(box(form.id)?.value).toBe(dayBack(1));
    nextDay();
    await waitFor(() => expect(box(form.id)?.closest('.date-face')?.textContent).toContain('Yesterday'));
    expect(box(form.id)?.value).toBe(dayBack(1));
    expect((await body(form)).day).toBe(dayBack(1));
  });

  it.each(PAPERS)('$on: it stays on the day it was opened on', async (form) => {
    yesterdayEvening();
    open(form.at(), form.to);
    await type(form);
    nextDay();
    expect(box(form.id)?.value).toBe(dayBack(1));
  });

  it('the day to pay off a loan stays', () => {
    yesterdayEvening();
    open(<PayoffQuotePanel loan={{ id: 'l1' } as never} />);
    nextDay();
    expect(box('payoff-date')?.value).toBe(dayBack(1));
  });

  // ADR-130: savings are for the day their form was shown. Nothing is typed, and the new day has sold nothing yet.
  it.each(['a seller', 'an owner'])('savings left at the suggestion, by %s, are those of the evening', async (who) => {
    const person = who === 'an owner' ? me : ({ ...me, permissions: me.permissions?.filter((p) => p !== 'retail.entry.backdate') } as Me);
    Object.assign(retail, {
      savingsSuggestion: async ({ date }: { date: string }) => ({ business_date: date, suggestion_token: `t-${date}`, suggested_minor: date === TODAY ? 0 : 900, available_minor: date === TODAY ? 0 : 900, daily_profit_minor: date === TODAY ? 0 : 1800, may_change_amount: true }),
    });
    yesterdayEvening();
    open(<SavingsForm branchId={branch} />, '/staff/retail', true, { person });
    const button = () => screen.getByRole('button', { name: /^Save savings/ }).textContent;
    await waitFor(() => expect(button()).toMatch(/900/));
    nextDay();
    await waitFor(() => expect(box('savings-date')?.closest('.date-face')?.textContent).toContain('Yesterday'));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    if (who === 'an owner') fireEvent.change(box('savings-date-reason')!, { target: { value: 'Test reason here' } });
    expect(button()).toMatch(/900/);
    await submit();
    await waitFor(() => expect(sent).toHaveBeenCalled());
    expect(sent.mock.calls[0]![0]).toMatchObject({ business_date: dayBack(1), suggestion_token: `t-${dayBack(1)}` });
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

describe('only a correction of the clock moves the day, back to the moment the form was opened', () => {
  const MIDNIGHT = (Date.parse(`${TODAY}T00:00:00+03:00`) - realNow()) / HOUR;
  const [BEFORE, AFTER] = [MIDNIGHT - 5 / 60, MIDNIGHT + 5 / 60];
  const shop = [...FORMS, ...PAPERS];

  it.each([-24, 24, -72])('phone %i hours wrong: opened at 23:55 and the server heard at 00:05, every form is for the evening', async (wrong) => {
    for (const form of shop) {
      forgetServerTime();
      phoneIs(BEFORE + wrong, BEFORE);
      const { unmount } = open(form.at(), form.to);
      await type(form, WHY);
      expect(box(form.id)?.value).toBe(dayOf(realNow() + (BEFORE + wrong) * HOUR));
      phoneIs(AFTER + wrong, AFTER);
      serverSays(AFTER);
      await waitFor(() => expect(box(form.id)?.value).toBe(dayBack(1)));
      if (form.body) expect((await body(form)).day).toBe(dayBack(1));
      unmount();
      sent.mockClear();
      tabWork.removeItem(`retail-draft:${form.name}`);
      tabWork.removeItem(`retail-draft-busy:${form.name}`);
    }
  });

  // The time of the server is counted on by the clock of the phone: moved 50 minutes on at 23:30, it makes the server's day tomorrow until the next answer.
  it.each(shop)('$on: a day settled while the clock of the phone ran ahead is never later than today by the server', async (form) => {
    const evening = MIDNIGHT - 0.5;
    phoneIs(evening, evening);
    serverSays(evening);
    phoneIs(evening + 50 / 60, evening + 1 / 60);
    open(form.at(), form.to);
    await type(form, WHY);
    expect(box(form.id)?.value).toBe(TODAY);
    serverSays(evening + 1 / 60);
    await waitFor(() => expect(box(form.id)?.value).toBe(dayBack(1)));
    phoneIs(AFTER, AFTER);
    serverSays(AFTER);
    lookedAt();
    expect(box(form.id)?.value).toBe(dayBack(1));
  });

  it('opened at 00:05 and heard a minute later, it is for the new day', async () => {
    phoneIs(AFTER - 24, AFTER);
    open(FORMS[0]!.at());
    await type(FORMS[0]!);
    phoneIs(AFTER - 24 + 1 / 60, AFTER + 1 / 60);
    serverSays(AFTER + 1 / 60);
    await waitFor(() => expect(box('expense-date')?.value).toBe(TODAY));
  });

  it.each(FORMS)('$on, opened the evening before, and the phone slept until the morning: the day of opening, put right', async (form) => {
    phoneIs(-16 - 24);
    open(form.at(), form.to);
    await type(form, WHY);
    phoneIs(-24);
    lookedAt();
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(dayBack(1)));
    expect((await body(form)).day).toBe(dayBack(1));
  });

  it('with the server known as it opened, no sleep and no clock put right moves it', async () => {
    phoneIs(-16 - 24);
    serverSays(-16);
    open(FORMS[0]!.at());
    await type(FORMS[0]!, WHY);
    expect(box('expense-date')?.value).toBe(dayBack(1));
    phoneIs(-24);
    lookedAt();
    expect(box('expense-date')?.value).toBe(dayBack(1));
    phoneIs(0);
    lookedAt();
    serverSays();
    expect(box('expense-date')?.value).toBe(dayBack(1));
  });

  it('opened again the next day with something typed, it is still for the day it was first opened on, put right', async () => {
    phoneIs(-24 - 24);
    const first = open(FORMS[0]!.at());
    await type(FORMS[0]!, WHY);
    first.unmount();
    phoneIs(-24);
    open(FORMS[0]!.at());
    serverSays();
    await waitFor(() => expect(box('expense-date')?.value).toBe(dayBack(1)));
  });
});

// Third review of #1843: a draft that goes from one form or one key to another takes along when it was opened.
describe('a draft that moves, over a normal midnight, stays for the evening it was opened on', () => {
  const evening = () => { phoneIs(-24, -24); serverSays(-24); };
  const nextDay = () => { phoneIs(0); lookedAt(); };
  const repay = FORMS.find((f) => f.id === 'repay-date')!;

  function Repay() {
    const [id, setId] = useState<string>();
    return <RepaymentForm key={id ?? ''} branchId={branch} advanceId={id} goTo={setId} />;
  }
  it('a repayment whose advance is chosen after midnight', async () => {
    evening();
    const first = open(<Repay />);
    fireEvent.change(await screen.findByLabelText('Amount repaid'), { target: { value: '300' } });
    expect(box('repay-date')?.value).toBe(dayBack(1));
    nextDay();
    await waitFor(() => expect(box('repay-date')?.closest('.date-face')?.textContent).toContain('Yesterday'));
    fireEvent.change(await screen.findByLabelText('Advance being repaid'), { target: { value: 'a1' } });
    await waitFor(() => expect(kept(`${repay.name}:a1`).draft).toMatchObject({ amount: '300', advanceId: 'a1' }));
    expect(box('repay-date')?.value).toBe(dayBack(1));
    first.unmount();
    open(<RepaymentForm branchId={branch} advanceId="a1" goTo={() => undefined} />);
    expect(box('repay-date')?.value).toBe(dayBack(1));
    fireEvent.change(box('repay-date-reason')!, { target: { value: 'Test reason here' } });
    expect((await body(repay)).day).toBe(dayBack(1));
  });

  function CreditOfInvoice() {
    const { bill } = useSearch({ strict: false }) as { bill?: string };
    return <SupplierCreditNewPage key={bill ?? ''} />;
  }
  it('a supplier credit note whose invoice is chosen after midnight', async () => {
    Object.assign(retail, { listSupplierBills: async () => ({ items: [{ id: 'b1', bill_no: 'B-1', supplier_ref: 'T-1', supplier_name: 'Test Supplier', status: 'posted', open_minor: 900, total_minor: 900 }] }) });
    evening();
    open(<CreditOfInvoice />, '/staff/retail/supplier-credits/new');
    const pick = await screen.findByRole('button', { name: /B-1/ });
    nextDay();
    fireEvent.click(pick);
    await waitFor(() => expect(box('credit-date')).toBeTruthy());
    expect(kept(`supplier-credit:${uid}:b1`).key).toBeTruthy();
    expect(box('credit-date')?.value).toBe(dayBack(1));
  });

  interface Any { date: string; note: string }
  const form = (name: string) => renderHook(() => useDayDraft<'date', Any>(name, 'date', { date: '', note: '' }));
  it('handed to another record before the server was heard, it is put right there', () => {
    phoneIs(-48 - 30, -48);
    const from = form('t-1');
    act(() => from.result.current.setDraft({ date: '', note: 'Test' }));
    phoneIs(-24 - 30, -24);
    act(() => from.result.current.handTo('t-2', from.result.current.draft));
    from.unmount();
    const to = form('t-2');
    serverSays(-24);
    expect([to.result.current.draft.note, to.result.current.day]).toEqual(['Test', dayBack(2)]);
  });

  it('under a new key, since another entry went under its own', () => {
    evening();
    const { result } = form('t-1');
    act(() => result.current.setDraft({ date: '', note: 'Test' }));
    const { key } = result.current;
    nextDay();
    act(() => spendKey(key));
    expect(result.current.key).not.toBe(key);
    expect(result.current.day).toBe(dayBack(1));
  });

  it('changed by a refusal that came after the form was left', () => {
    evening();
    const left = form('t-1');
    act(() => left.result.current.setDraft({ date: '', note: 'Test' }));
    left.unmount();
    nextDay();
    act(() => left.result.current.putBack((d) => ({ ...d, note: 'Test again' })));
    const { result } = form('t-1');
    expect([result.current.draft.note, result.current.day]).toEqual(['Test again', dayBack(1)]);
  });

  it('taken over by another tab, which gets the draft as it stands (app/tab-work.ts)', () => {
    evening();
    const first = form('t-1');
    act(() => first.result.current.setDraft({ date: '', note: 'Test' }));
    const held = tabWork.getItem('retail-draft:t-1')!;
    first.unmount();
    sessionStorage.clear();
    nextDay();
    tabWork.setItem('retail-draft:t-1', held);
    tabWork.setItem('retail-draft-busy:t-1', '1');
    expect(form('t-1').result.current.day).toBe(dayBack(1));
  });

  it('left for another shop, whose own form is for the new day, and opened again', async () => {
    const expense = FORMS[0]!;
    evening();
    const first = open(expense.at());
    await type(expense, WHY);
    first.unmount();
    nextDay();
    const there = open(<ExpenseForm branchId={other} />);
    expect(box('expense-date')?.value).toBe(TODAY);
    there.unmount();
    open(expense.at());
    expect(box('expense-date')?.value).toBe(dayBack(1));
  });
});

// Second review of #1843: the day that a form filled in by itself came back from the phone as if it had been chosen.
describe('an entry that the server refused for its time, opened with Fix', () => {
  const KINDS = { 'expense-date': 'expense', 'savings-date': 'savings', 'withdrawal-date': 'withdrawal', 'advance-date': 'advance', 'repay-date': 'repayment', 'bought-on': 'purchase', 'transfer-date': 'transfer', 'banking-date': 'banking' } as const;
  const kindOf = (form: Form) => KINDS[form.id as keyof typeof KINDS];
  const refusal = { code: 'validation_failed', detail: 'Test.', errors: [{ field: 'offline.occurred_at', code: 'offline_clock_behind', message: 'Test clock.' }] };

  /** Saved in the form with no internet on a phone 30 hours behind, sent, refused, and opened with Fix once the server was heard. */
  async function fixed(form: Form, typed: Record<string, unknown> = {}, kept: (item: OutboxItem) => OutboxItem = (i) => i, { made = -30, now = made }: { made?: number; now?: number } = {}) {
    phoneIs(made);
    const phone = newPhone(false);
    const first = open(form.at(), form.to, false, { phone });
    await type(form, typed, false);
    await submit();
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
    const [item] = phone.engine.snapshot().items;
    first.unmount();
    await phone.store.putItem(applyOutcome(kept(item!), classifyEntry(422, refusal, kindOf(form)), Date.now()));
    await act(() => phone.engine.load());
    phone.connectivity.set(true);
    phoneIs(now);
    serverSays();
    open(form.at(), form.to, true, { phone, list: true });
    await act(async () => void fireEvent.click(within(await screen.findByTestId(`row-${item!.id}`)).getByRole('button', { name: 'Fix' })));
    await waitFor(() => expect(kept_(form)).toBeTruthy());
    await waitFor(() => expect(box(form.id)).toBeTruthy());
    return { phone, item: item! };
  }
  const kept_ = (form: Form) => tabWork.getItem(`retail-draft-busy:${form.name}`) === '1';
  /** What is saved then: at once, or from the phone. */
  async function dayOfSave({ phone }: { phone: ReturnType<typeof newPhone> }, form: Form) {
    await submit();
    const b = await waitFor(() => {
      const found = (sent.mock.calls[0]?.[0] ?? phone.engine.snapshot().items.find((i) => i.state === 'queued')?.entry?.body) as Record<string, unknown> | undefined;
      expect(found).toBeTruthy();
      return found!;
    });
    return (b[form.body!] as string | undefined) ?? dayOf(Date.parse((b.offline as { occurred_at?: string } | undefined)?.occurred_at ?? new Date(realNow()).toISOString()));
  }

  it.each(FORMS)('$on: the day nobody chose is today', async (form) => {
    const at = await fixed(form);
    expect(box(form.id)?.value).toBe(TODAY);
    expect(screen.queryByText(/Check the date/)).toBeNull();
    expect(await dayOfSave(at, form)).toBe(TODAY);
  });

  it.each(FORMS)('$on: a day that was chosen stays', async (form) => {
    const at = await fixed(form, { [form.date]: dayBack(4), ...WHY });
    expect(box(form.id)?.value).toBe(dayBack(4));
    expect(await dayOfSave(at, form)).toBe(dayBack(4));
  });

  const byOlder = (item: OutboxItem): OutboxItem => {
    const { to, search, draftName, draft } = item.entry!.fix!;
    return { ...item, entry: { ...item.entry!, fix: { to, search, draftName, draft } } };
  };
  it.each(FORMS)('$on, kept by an older version, which did not say who chose the day: one that was today on the phone as it was kept, nobody chose', async (form) => {
    const at = await fixed(form, {}, byOlder);
    expect(box(form.id)?.value).toBe(TODAY);
    expect(screen.queryByText(/Check the date/)).toBeNull();
    expect(await dayOfSave(at, form)).toBe(TODAY);
  });

  it.each(FORMS)('$on, kept by an older version with another day: it stays, and the form says to check it', async (form) => {
    await fixed(form, { ...WHY, [form.date]: dayBack(4) }, byOlder);
    expect(box(form.id)?.value).toBe(dayBack(4));
    expect(screen.getAllByText(/Check the date before you save it/)).toHaveLength(1);
    fireEvent.change(box(form.id)!, { target: { value: TODAY } });
    expect(screen.queryByText(/Check the date before you save it/)).toBeNull();
  });

  // Fourth review of #1843: the phone is minutes behind, so the day it was made is right, and not today.
  describe('made just after the phone was last online, on a phone that is five minutes behind', () => {
    const LATE = 5 / 60;
    const madeBack = (days: number) => {
      rememberOnline(new Date(realNow() - days * 24 * HOUR).toUTCString());
      return { made: -days * 24 - LATE, now: -LATE };
    };
    it.each(FORMS.flatMap((form) => [{ ...form, older: false }, { ...form, older: true }]))('$on, two days ago (kept by an older version: $older): it keeps that day, and the form says to check it', async ({ older, ...form }) => {
      const at = await fixed(form, WHY, older ? byOlder : undefined, madeBack(2));
      expect(box(form.id)?.value).toBe(dayBack(2));
      expect(screen.getAllByText(/Check the date before you save it/)).toHaveLength(1);
      expect(await dayOfSave(at, form)).toBe(dayBack(2));
    });

    it.each(FORMS)('$on, today: it is for today, with nothing to check', async (form) => {
      const at = await fixed(form, {}, undefined, madeBack(0));
      expect(box(form.id)?.value).toBe(TODAY);
      expect(screen.queryByText(/Check the date/)).toBeNull();
      expect(await dayOfSave(at, form)).toBe(TODAY);
    });
  });

  // Review of #1858: a phone that is a day behind and was online the evening before also makes its entry on the day it was last online. Hours lie between the
  // two times, so its clock is hours behind at the least.
  describe('made on the day the phone was last online, and long before that by its clock', () => {
    const ONLINE = -16;
    it.each(FORMS.flatMap((form) => [{ ...form, older: false }, { ...form, older: true }]))('$on, today at noon on a phone that is a day behind and was online yesterday at 20:00 (kept by an older version: $older): it is for today, with nothing to check', async ({ older, ...form }) => {
      rememberOnline(new Date(realNow() + ONLINE * HOUR).toUTCString());
      const at = await fixed(form, {}, older ? byOlder : undefined, { made: -24 });
      expect(box(form.id)?.value).toBe(TODAY);
      expect(screen.queryByText(/Check the date/)).toBeNull();
      expect(await dayOfSave(at, form)).toBe(TODAY);
    });

    it.each([{ minutes: 59, day: dayBack(1) }, { minutes: 61, day: TODAY }])('an expense $minutes minutes before it: it is for $day', async ({ minutes, day }) => {
      const form = FORMS[0]!;
      rememberOnline(new Date(realNow() + ONLINE * HOUR).toUTCString());
      await fixed(form, {}, undefined, { made: ONLINE - minutes / 60 });
      expect(box(form.id)?.value).toBe(day);
      expect(screen.queryAllByText(/Check the date before you save it/)).toHaveLength(day === TODAY ? 0 : 1);
    });
  });

  it('an expense refused for another reason keeps the day it was made, and a later refusal for its time still finds that nobody chose it', async () => {
    const form = FORMS[0]!;
    phoneIs(-24, -24);
    serverSays(-24);
    const phone = newPhone(false);
    const first = open(form.at(), form.to, false, { phone });
    await type(form);
    await submit();
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
    const [item] = phone.engine.snapshot().items;
    first.unmount();
    phoneIs(0);
    const other = { code: 'validation_failed', detail: 'Test.', errors: [{ field: 'amount_minor', code: 'invalid', message: 'Test amount.' }] };
    await phone.store.putItem(applyOutcome(item!, classifyEntry(422, other, 'expense'), Date.now()));
    await act(() => phone.engine.load());
    open(form.at(), form.to, false, { phone, list: true });
    await act(async () => void fireEvent.click(within(await screen.findByTestId(`row-${item!.id}`)).getByRole('button', { name: 'Fix' })));
    await waitFor(() => expect(box(form.id)?.value).toBe(dayBack(1)));
    fireEvent.change(box('expense-date-reason')!, { target: { value: 'Test reason here' } });
    await submit();
    await waitFor(() => expect(phone.engine.snapshot().items.filter((i) => i.state === 'queued')).toHaveLength(1));
    expect(phone.engine.snapshot().items.find((i) => i.state === 'queued')?.entry?.fix).toMatchObject({ dayChosen: false, draft: { date: dayBack(1) } });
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

  it.each(WRONG.flatMap((w) => [...FORMS, ...PAPERS].map((form) => ({ ...w, on: form.on, form }))))('phone $phone, $on: with something typed, the day that is today on the phone was chosen by nobody, so it is today', async ({ hours, form }) => {
    phoneIs(hours);
    left(form, await asOnce(form, dayOf(realNow() + hours * HOUR), form.typed), true);
    open(form.at(), form.to);
    await waitFor(() => expect(box(form.id)).toBeTruthy());
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
    expect(screen.queryByText(/Check the date/)).toBeNull();
    if (form.body) expect(await body(form)).toEqual({ day: TODAY, reason: undefined });
  });

  it.each([...FORMS, ...PAPERS])('$on: with something typed and another day, which may have been chosen, it keeps it and says to check it', async (form) => {
    serverSays();
    left(form, await asOnce(form, dayBack(2), { ...form.typed, dateReason: 'Test reason here' }), true);
    const first = open(form.at(), form.to);
    await waitFor(() => expect(box(form.id)?.value).toBe(dayBack(2)));
    expect(screen.getAllByText(/Check the date before you save it/)).toHaveLength(1);
    first.unmount();
    open(form.at(), form.to);
    await waitFor(() => expect(screen.getAllByText(/Check the date before you save it/)).toHaveLength(1));
    if (form.body) expect((await body(form)).day).toBe(dayBack(2));
    else {
      fireEvent.change(box(form.id)!, { target: { value: dayBack(3) } });
      expect(screen.queryByText(/Check the date before you save it/)).toBeNull();
    }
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
    await type(form, {}, online);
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

  describe('the page is left while it waits', () => {
    it('with the day as the form showed it, it is saved when the server has answered', async () => {
      phoneIs(-2);
      serverSays(-2);
      open(PAY.at());
      await type(PAY);
      phoneIs(0);
      answers(300);
      await submit();
      leavePage();
      expect(sent).not.toHaveBeenCalled();
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
      expect((sent.mock.calls[0]![0] as Record<string, unknown>).paid_on).toBe(TODAY);
    });

    it('with no answer it is saved with what is known', async () => {
      await asleep(PAY);
      answers(60_000);
      await submit();
      leavePage();
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1), { timeout: 8000 });
    });

    it.each([PAY, ...FORMS])('$on: another day than the form showed is never saved without a word, and what was typed is still there', async (form) => {
      await asleep(form);
      answers(300);
      await submit();
      leavePage();
      expect((await screen.findByText(/was not saved\. It is another day now\./)).textContent).toContain('Open the form again and tap Save.');
      fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
      expect(sent).not.toHaveBeenCalled();
      cleanup();
      open(form.at(), form.to);
      await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
      await submit();
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
      expect((sent.mock.calls[0]![0] as Record<string, unknown>)[form.body!] ?? TODAY).toBe(TODAY);
    });
  });

  it.each(FORMS)('$on: when the day that was chosen turns out to be an earlier one, the form says why it stopped', async (form) => {
    await asleep(form);
    await type(form, { [form.date]: dayBack(1) });
    answers(300);
    await submit();
    expect(await screen.findByText('It is another day now. Check the form, then tap Save again.')).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    fireEvent.change(box(`${form.id}-reason`)!, { target: { value: 'Test reason here' } });
    await waitFor(() => expect(screen.queryByText(/It is another day now/)).toBeNull());
    expect((await body(form)).day).toBe(dayBack(1));
  });

  it.each([
    { change: 'the amount', words: 'The amount is another one now. Check it, then tap Save again.', next: { seen: 2, stop: false } },
    { change: 'something missing', words: 'Not saved yet. Check the form, then tap Save again.', next: { seen: 1, stop: true } },
  ])('on the same day, stopped for $change: it does not say that the day is another one', async ({ words, next }) => {
    phoneIs(-2);
    serverSays(-2);
    phoneIs(0);
    answers(100);
    const goes = vi.fn();
    const mutation = { isPending: false, error: null as Error | null, reset: () => undefined, mutate: goes };
    const { result, rerender } = renderHook(({ seen, stop }: { seen: number; stop: boolean }) => useOnTime(mutation, { seen, blocked: () => stop, what: 'The test' }), { initialProps: { seen: 1, stop: false } });
    act(() => result.current.mutate());
    rerender(next);
    await waitFor(() => expect(result.current.error?.message).toBe(words));
    expect(goes).not.toHaveBeenCalled();
    rerender({ seen: 3, stop: false });
    expect(result.current.error).toBeNull();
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
