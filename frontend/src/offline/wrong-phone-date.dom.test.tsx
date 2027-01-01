// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { retail, type Sale } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { forgetServerTime, businessNow, hearServerTime, phoneClockWrong, serverTimeInDoubt } from '../api/server-time';
import { router as appRouter } from '../app/router';
import { useBusinessToday } from '../app/ui/useBusinessToday';
import { StaffContext } from '../areas/staff/context';
import { RepayAdvanceScreen } from '../areas/staff/retail/advances';
import { CustomerPaymentScreen } from '../areas/staff/retail/customer-payment';
import { stillTrue } from '../areas/staff/retail/evening-report';
import { RecordExpenseScreen } from '../areas/staff/retail/expenses';
import { PaySaleAction, payDraftOf } from '../areas/staff/retail/sale-actions';
import { rememberOnline } from './connectivity';
import { offlineEntry } from './entries';
import { EntryState } from './entry-state';
import { CLOCK_WRONG_WORDS } from './keep-entry';
import { OfflineProvider, useOutbox } from './offline-context';
import { applyOutcome, classifyEntry } from './outbox';
import { testOffline } from './test-kit';

// Issue #1842: a phone with the wrong date. The day an entry is saved on is the day its form shows. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

const HOUR = 3_600_000;
const me = { ...mockMe('admin'), module_capabilities: { retail: ['customer_accounts'] } } as Me;
const branch = me.branches?.[0]?.id ?? '';
const uid = me.user_id ?? '';
const realNow = Date.now.bind(Date);
const dayOf = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(at);
const TODAY = dayOf(realNow());
const YESTERDAY = dayOf(realNow() - 24 * HOUR);
const sale = { id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: dayOf(realNow() - 5 * 24 * HOUR), status: 'completed', payment_method: 'credit', total_minor: 900, sale_balance_minor: 900, balance_minor: 900, paid_minor: 0, lines: [] } as unknown as Sale;

/** The clock of the phone, `hours` wrong. The server keeps the real one. */
const phoneIs = (hours: number) => void vi.spyOn(Date, 'now').mockImplementation(() => realNow() + hours * HOUR);
const serverSays = () => act(() => hearServerTime(new Date(realNow()).toUTCString()));

const sent = vi.fn();
const taking = (kind: string) => vi.fn(async (_id: string, body: Record<string, unknown>) => { sent(kind, body); return { id: 'x1' }; });
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  sent.mockClear();
  rememberOnline(new Date(realNow() - 60_000).toUTCString());
  Object.assign(retail, createMockRetail(), {
    paySale: taking('sale-payment'), payOnAccount: taking('account-payment'), createRepayment: taking('repayment'), createExpense: async (body: Record<string, unknown>) => { sent('expense', body); return { id: 'x1' }; },
    listAdvances: async () => [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }],
    customerAccount: async () => ({ customer_id: 'c1', name: 'Test Buyer', as_of: TODAY, lines: [] }),
    customerBalance: async () => ({ customer_id: 'c1', balance_minor: 900, open_sales: [{ sale_id: 'sale-1', sale_no: 'T-1', branch_id: branch, sale_date: sale.sale_date, total_minor: 900, balance_minor: 900 }] }),
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function phoneOf(online: boolean) {
  const phone = testOffline(me, { online });
  if (!phone) throw new Error('they work offline');
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  return phone;
}
type Phone = ReturnType<typeof phoneOf>;
const Waiting = () => <div>{useOutbox().items.map((i) => <div key={i.id} data-testid={`row-${i.id}`}><EntryState item={i} /></div>)}</div>;
function open(phone: Phone, page: ReactElement, to: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'advances', 'open'], [{ id: 'a1', advance_no: 'A-1', party_name: 'Test Owner 01', balance_minor: 900, principal_minor: 900 }]);
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [to] }) });
  render(
    <RouterContextProvider router={router as never}><QueryClientProvider client={client}><OfflineProvider value={phone}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}><Waiting /><div data-testid="page">{page}</div></StaffContext.Provider>
    </OfflineProvider></QueryClientProvider></RouterContextProvider>,
  );
}
const page = () => within(screen.getByTestId('page'));

const draft = { amount: '300', method: 'cash' };
const SALE = { on: 'a sale', kind: 'sale-payment' as const, name: payDraftOf(uid, 'sale-1', 'part'), draft, to: '/staff/retail/sales/sale-1', path: '/api/v1/retail/sales/sale-1/payments', at: (s: Sale = sale) => <PaySaleAction sale={s} read={{ dataUpdatedAt: Date.now() } as never} /> };
const ACCOUNT = { on: 'an account', kind: 'account-payment' as const, name: `account-payment:${uid}:c1`, draft: { ...draft, branchId: branch, manual: false, rows: [] }, to: '/staff/retail/credit-sales/pay/c1', path: '/api/v1/retail/customers/c1/payments', at: () => <CustomerPaymentScreen customerId="c1" /> };
const ADVANCE = { on: 'an advance', kind: 'repayment' as const, name: `repayment:${uid}:${branch}`, draft: { ...draft, advanceId: 'a1' }, to: '/staff/retail/advances/repay', path: '/api/v1/retail/advances/a1/repayments', at: () => <RepayAdvanceScreen /> };
const EACH = [SALE, ACCOUNT, ADVANCE];
type What = (typeof EACH)[number];

/** Opens a new form of `what` and types an amount in it. */
async function typeIn(phone: Phone, what: What, at = what.at()) {
  open(phone, at, what.kind === 'repayment' ? `${what.to}?advance=a1` : what.to);
  if (what.kind === 'sale-payment') fireEvent.click(await page().findByRole('button', { name: 'Record payment' }));
  fireEvent.change(await page().findByLabelText(/^Amount/), { target: { value: '300' } });
}
/** The day the form shows; a repayment offline shows none. */
const shown = () => page().queryByLabelText<HTMLInputElement>(/^Date/)?.value;
async function save() {
  const button = await waitFor(() => {
    const found = page().getAllByRole('button', { name: /^Save/ }).find((b) => b.getAttribute('type') === 'submit')!;
    expect(found.getAttribute('aria-disabled') === 'true' || found.hasAttribute('data-not-ready')).toBe(false);
    return found;
  });
  await act(async () => void fireEvent.click(button));
}
/** What goes to the server: at once, or from the outbox. */
async function goes(phone: Phone): Promise<Record<string, unknown>> {
  return waitFor(() => {
    const body = sent.mock.calls[0]?.[1] ?? phone.engine.snapshot().items.find((i) => i.state === 'queued')?.entry?.body;
    expect(body).toBeTruthy();
    return body as Record<string, unknown>;
  });
}
/** The day the server saves it on when it comes in now, or why it does not (OfflineEntry.java, CustomerPayments). */
function savedOn(kind: string, body: Record<string, unknown>): string {
  const now = realNow();
  const block = body.offline as { occurred_at: string; online_as_of: string } | undefined;
  const made = block ? Date.parse(block.occurred_at) : now;
  if (block && made < Date.parse(block.online_as_of) - 120_000) return 'clock behind';
  const counts = dayOf(Math.min(made, now));
  if (kind === 'repayment') return block && !body.date_reason ? counts : ((body.paid_on as string | undefined) ?? counts);
  if (kind === 'expense') return (body.business_date as string | undefined) ?? counts;
  return (body.paid_on as string) > dayOf(now) ? 'in the future' : (body.paid_on as string);
}
const clockWords = () => page().queryByTestId('phone-clock-wrong')?.textContent?.trim();

// These stand first: the page has not heard its server yet, as an app that was opened with no network.
describe('offline, opened with no network: only the time of the last contact is known', () => {
  it.each(EACH)('$on, phone a day behind: the form says that the clock is wrong, and nothing is saved on another day than the one shown', async (what) => {
    phoneIs(-30);
    const phone = phoneOf(false);
    await typeIn(phone, what);
    expect(clockWords()).toBe(CLOCK_WRONG_WORDS);
    if (what.kind !== 'repayment') expect(shown()).toBe(YESTERDAY);
    await save();
    expect(savedOn(what.kind, await goes(phone))).toBe('clock behind');
  });

  it('put right while the form is open: the words go, and the payment is saved on the day shown', async () => {
    phoneIs(-30);
    const phone = phoneOf(false);
    await typeIn(phone, SALE);
    expect(clockWords()).toBe(CLOCK_WRONG_WORDS);
    phoneIs(0);
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(clockWords()).toBeUndefined();
    expect(shown()).toBe(TODAY);
    await save();
    expect(savedOn('sale-payment', await goes(phone))).toBe(TODAY);
  });

  it.each(EACH)('$on, phone a day ahead: nobody can tell, and no day is saved that the form did not show', async (what) => {
    phoneIs(30);
    const phone = phoneOf(false);
    await typeIn(phone, what);
    expect(clockWords()).toBeUndefined();
    await save();
    // The form of a repayment shows no day offline; a payment dated tomorrow is refused.
    expect(savedOn(what.kind, await goes(phone))).toBe(what.kind === 'repayment' ? TODAY : 'in the future');
  });

  it('a phone with the right date is told nothing', async () => {
    await typeIn(phoneOf(false), SALE);
    expect(clockWords()).toBeUndefined();
    expect(shown()).toBe(TODAY);
  });

  it('online, the form is open before the server is heard: the day follows it', async () => {
    phoneIs(-30);
    const phone = phoneOf(true);
    await typeIn(phone, SALE);
    expect(shown()).toBe(YESTERDAY);
    serverSays();
    expect(shown()).toBe(TODAY);
    await save();
    expect(savedOn('sale-payment', await goes(phone))).toBe(TODAY);
  });
});

// Issue #1842, review of #1843: the tap comes before the server has said how late it is.
describe('Save just after a long sleep', () => {
  it.each(EACH)('$on, phone a day behind: one tap waits for the server, and it is saved once, on today', async (what) => {
    forgetServerTime();
    phoneIs(-32);
    act(() => hearServerTime(new Date(realNow() - 2 * HOUR).toUTCString()));
    const phone = phoneOf(true);
    await typeIn(phone, what);
    phoneIs(-30);
    const asks = vi.fn(() => new Promise((done) => setTimeout(() => done(new Response('{}', { status: 200, headers: { Date: new Date(realNow()).toUTCString(), 'Bms-Build': 'test' } })), 200)));
    vi.stubGlobal('fetch', asks);
    await save();
    expect(asks).toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(savedOn(what.kind, sent.mock.calls[0]![1] as Record<string, unknown>)).toBe(TODAY);
    vi.unstubAllGlobals();
  });
});

const CLOCKS = [{ phone: 'a day behind', hours: -30 }, { phone: 'a day ahead', hours: 30 }, { phone: 'right', hours: 0 }];
describe.each(CLOCKS)('phone $phone, and the server was heard', ({ hours }) => {
  beforeEach(() => { phoneIs(hours); serverSays(); });
  const NET = EACH.flatMap((what) => [true, false].map((net) => ({ ...what, net })));

  it.each(NET)('$on, online: $net: the day saved is the day shown', async ({ net, ...what }) => {
    const phone = phoneOf(net);
    await typeIn(phone, what as What);
    const day = shown();
    expect(day).toBe(what.kind === 'repayment' && !net ? undefined : TODAY);
    if (day) expect(page().getByLabelText(/^Date/).closest('.date-face')?.textContent).toContain('Today');
    expect(clockWords()).toBe(net || hours === 0 ? undefined : CLOCK_WRONG_WORDS);
    await save();
    const body = await goes(phone);
    expect(savedOn(what.kind, body)).toBe(TODAY);
    // It may go at once by the clock of the phone.
    for (const item of phone.engine.snapshot().items) expect(item.nextAttemptAt).toBeLessThanOrEqual(Date.now());
  });

  it.each([true, false])('a sale that counts when it is paid, online: %s: the payment is dated today and not refused', async (net) => {
    const phone = phoneOf(net);
    await typeIn(phone, SALE, SALE.at({ ...sale, counted_when_paid: true }));
    await save();
    expect((await goes(phone)).paid_on).toBe(TODAY);
  });

  it.each(NET)('$on, refused for the clock and put right, online: $net: the day saved is the day shown', async ({ net, ...what }) => {
    const phone = phoneOf(net);
    const made = new Date(realNow() - 30 * HOUR);
    const waits = offlineEntry({
      kind: what.kind, path: what.path, key: 'k-wait', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', amountMinor: 300, now: made, onlineAsOf: new Date(realNow() - HOUR).toISOString(),
      body: { amount_minor: 300, method: 'cash', ...(what.kind === 'repayment' ? { branch_id: branch } : { paid_on: TODAY }) }, fix: { to: what.to, draftName: what.name, draft: { ...what.draft, ...(what.kind === 'repayment' ? { date: TODAY } : { paidOn: TODAY }) } },
    });
    const refusal = { code: 'validation_failed', detail: 'Test.', errors: [{ field: 'offline.occurred_at', code: 'offline_clock_behind', message: 'Test clock.' }] };
    await phone.store.putItem(applyOutcome(waits, classifyEntry(422, refusal, what.kind), Date.now()));
    await act(() => phone.engine.load());
    open(phone, (what as What).at(), what.to);
    await act(async () => void fireEvent.click(within(screen.getByTestId('row-k-wait')).getByRole('button', { name: 'Fix' })));
    expect((await page().findByTestId('being-changed')).textContent).toContain('It will be saved as an entry of today.');
    expect(clockWords()).toBe(net || hours === 0 ? undefined : CLOCK_WRONG_WORDS);
    await save();
    expect(savedOn(what.kind, await goes(phone))).toBe(TODAY);
  });

  it('an entry that waits keeps its own time and day when its amount is changed', async () => {
    const phone = phoneOf(false);
    const made = new Date(realNow() - 24 * HOUR);
    const waits = offlineEntry({
      kind: 'sale-payment', path: SALE.path, key: 'k-wait', scope: phone.scope, branchId: branch, branchName: 'Test Shop A', amountMinor: 300, now: made, onlineAsOf: made.toISOString(),
      body: { amount_minor: 300, method: 'cash', paid_on: YESTERDAY }, fix: { to: SALE.to, draftName: SALE.name, draft: { ...draft, paidOn: YESTERDAY } },
    });
    await phone.store.putItem(waits);
    await act(() => phone.engine.load());
    open(phone, SALE.at(), SALE.to);
    await act(async () => void fireEvent.click(within(screen.getByTestId('row-k-wait')).getByRole('button', { name: 'Fix' })));
    fireEvent.change(await page().findByLabelText(/^Amount/), { target: { value: '400' } });
    await save();
    await waitFor(() => expect(phone.engine.snapshot().items.map((i) => i.totalMinor)).toEqual([400]));
    const [item] = phone.engine.snapshot().items;
    expect([item?.occurredAt, item?.entry?.body.paid_on, item?.entry?.body.offline]).toEqual([made.toISOString(), YESTERDAY, waits.entry?.body.offline]);
  });

  it('an answer read a moment ago is of today, and the clock of the phone does not make it one of tomorrow', () => {
    expect(stillTrue(TODAY, Date.now() - 6 * 60_000, Date.now())).toBe(false);
    expect(stillTrue(YESTERDAY, Date.now() - 6 * 60_000, Date.now())).toBe(true);
  });
});

describe('an expense, which has the same day', () => {
  it.each([-30, 30])('phone %s hours wrong, online: dated today', async (hours) => {
    phoneIs(hours);
    serverSays();
    open(phoneOf(true), <RecordExpenseScreen />, '/staff/retail/expenses/new');
    expect((await page().findByLabelText<HTMLInputElement>(/^Date/)).value).toBe(TODAY);
  });
});

describe('the time of the server', () => {
  it('a clock that was moved since: what the phone says counts again until the server is heard', () => {
    phoneIs(-30);
    serverSays();
    expect(Math.abs(businessNow() - realNow())).toBeLessThan(2_000);
    expect(phoneClockWrong()).toBe(true);
    phoneIs(0);
    expect(serverTimeInDoubt()).toBe(true);
    expect(Math.abs(businessNow() - realNow())).toBeLessThan(50);
    expect(phoneClockWrong()).toBe(false);
  });

  it('a phone that is some minutes off is told only when the server would refuse its entries', () => {
    phoneIs(-1 / 60);
    serverSays();
    expect(phoneClockWrong()).toBe(false);
    phoneIs(-3 / 60);
    serverSays();
    expect(phoneClockWrong()).toBe(true);
    phoneIs(0.5);
    serverSays();
    expect(phoneClockWrong()).toBe(false);
    phoneIs(1.1);
    serverSays();
    expect(phoneClockWrong()).toBe(true);
  });

  it('a form open at midnight: the day changes with the server, whatever the seconds of the phone', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-18T09:10:05Z') });
    try {
      hearServerTime('Sun, 20 Dec 2026 20:59:30 GMT');
      const { result } = renderHook(() => useBusinessToday());
      expect(result.current).toBe('2026-12-20');
      act(() => void vi.advanceTimersByTime(30_000));
      expect(result.current).toBe('2026-12-21');
    } finally {
      vi.useRealTimers();
    }
  });
});
