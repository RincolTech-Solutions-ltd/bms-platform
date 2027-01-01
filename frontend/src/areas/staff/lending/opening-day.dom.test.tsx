// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { investments, type Investment } from '../../../api/investments';
import { lending, type Loan } from '../../../api/lending';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { retailOrders } from '../../../api/retail-orders';
import { forgetServerTime, hearServerTime } from '../../../api/server-time';
import { router as appRouter } from '../../../app/router';
import { MARK, tabWork } from '../../../app/tab-work';
import { rememberOnline } from '../../../offline/connectivity';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';
import { sayRestored } from '../retail/idempotency';
import { OrderForm } from '../retail/orders';
import { QuotationForm } from '../retail/quotations';
import { DoneToast } from '../retail/toast';
import { DisburseForm, RepaymentForm } from './actions';
import { HeldFeePanel } from './held-fee';
import { FundForm } from './investment-actions';
import { RenewPanel } from './renew';

// Issue #1846 (ADR-257 decision 6): the lending forms, a new order and a quotation are for the business day they were opened on, by the time of the server. The
// date of a repayment or a disbursement decides the interest and the days to pay, and the server takes an earlier one as it comes, so a phone a day behind may
// not send its own day. Only a correction of the clock moves a day nobody chose, never a normal midnight. Every person, item and figure is invented.

vi.setConfig({ testTimeout: 30000 });

const HOUR = 3_600_000;
const me = { ...mockMe('admin'), modules: ['retail', 'lending'] } as Me;
const uid = me.user_id ?? '';
const branch = me.branches?.[0]?.id ?? '';
const realNow = Date.now.bind(Date);
const realPage = performance.now.bind(performance);
const dayOf = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(at);
const dayIn = (days: number) => dayOf(realNow() + days * 24 * HOUR);
const TODAY = dayIn(0);

/** The phone's clock is `hours` wrong; `page`: the hours that its page clock went on, which stands still while the phone sleeps. */
function phoneIs(hours: number, page = 0) {
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + hours * HOUR);
  vi.spyOn(performance, 'now').mockImplementation(() => realPage() + page * HOUR);
}
const serverSays = (hours = 0) => act(() => hearServerTime(new Date(realNow() + hours * HOUR).toUTCString()));
const lookedAt = () => act(() => void window.dispatchEvent(new Event('focus')));

const loan = { id: 'ln-1', loan_no: 'LN-T-1', member_no: 'M-1', status: 'active', currency: 'UGX', approved_principal_minor: 90000, approved_term_count: 3, term_unit: 'month', interest_rate_bp: 1000, rate_unit: 'per_month' } as Loan;
const inv = { id: 'iv-1', account_no: 'IV-T-1', principal_minor: 90000, currency: 'UGX' } as unknown as Investment;
const product = { id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000', price_minor: 100, sell_minor: 100, cost_minor: 60, version: 3 };

const sent = vi.fn();
const takes = (answer: unknown = { id: 'x1' }) => (async (...args: unknown[]) => { sent(args.find((a) => typeof a === 'object' && a !== null)); return answer; }) as never;
const fails = (async (...args: unknown[]) => { sent(args.find((a) => typeof a === 'object' && a !== null)); throw Object.assign(new Error('Test'), { status: 500 }); }) as never;
function server(answer: () => never) {
  vi.spyOn(lending, 'repay').mockImplementation(answer());
  vi.spyOn(lending, 'disburse').mockImplementation(answer());
  vi.spyOn(lending, 'renew').mockImplementation(answer());
  vi.spyOn(lending, 'refundRenewalFee').mockImplementation(answer());
  vi.spyOn(investments, 'fund').mockImplementation(answer());
  vi.spyOn(retailOrders, 'create').mockImplementation(answer());
  Object.assign(retail, { createQuotation: answer() });
}
beforeEach(() => {
  forgetServerTime();
  sessionStorage.clear();
  localStorage.clear();
  sent.mockClear();
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
  rememberOnline(new Date(realNow() - 60_000).toUTCString());
  Object.assign(retail, createMockRetail());
  server(() => takes({ id: 'x1', executed: true }));
  // The interest due grows by the day.
  vi.spyOn(lending, 'renewalQuote').mockImplementation((async (_: string, { value_date, collect_minor }: { value_date: string; collect_minor?: number }) => ({
    interest_due_minor: value_date === TODAY ? 300 : 200, principal_outstanding_minor: 90000, minimum_collect_minor: 0, suggested_collect_minor: value_date === TODAY ? 300 : 200,
    interest_first: false, interest_rate_bp: 1000, rate_unit: 'per_month', term_unit: 'month', term_count: 3, min_term_count: 1, max_term_count: 12, collect_minor, principal_moved_minor: 90000, new_due_date: dayIn(90),
  })) as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The person goes to another page; the app, with its notices, stays. */
let leavePage: () => void = () => undefined;
function Here({ page }: { page: ReactElement }) {
  const [here, setHere] = useState(true);
  leavePage = () => act(() => setHere(false));
  return here ? page : null;
}
function open(page: ReactElement) {
  const phone = testOffline(me, { online: true })!;
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  return render(
    <RouterContextProvider router={router as never}><QueryClientProvider client={client}><OfflineProvider value={phone}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => true }}><Here page={page} /></StaffContext.Provider>
      <DoneToast />
    </OfflineProvider></QueryClientProvider></RouterContextProvider>,
  );
}

const box = (id: string) => (id === '' ? screen.queryByLabelText(/^Date/) : document.getElementById(id)) as HTMLInputElement | null;
const kept = (name: string) => JSON.parse(tabWork.getItem(`retail-draft:${name}`) ?? '{}') as { key: string; draft: Record<string, unknown> };
const typeIn = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Puts the lines of an order or a quotation in the form, which a picker does for a person. */
async function lines(name: string) {
  await waitFor(() => expect(kept(name).key).toBeTruthy());
  const own = kept(name);
  tabWork.setItem(`retail-draft:${name}`, JSON.stringify({ ...own, draft: { ...own.draft, lines: [{ product, qty: '1', price: '100' }] } }));
  tabWork.setItem(`retail-draft-busy:${name}`, '1');
  act(() => sayRestored(name));
}

interface Form {
  on: string; id: string; name: string; date: string; at: () => ReactElement; type: () => unknown; button: RegExp; body: string;
  /** The day in the form for the business day it was opened on. */
  from?: number;
  tap?: string;
}
const LOANS: Form[] = [
  { on: 'a repayment', id: 'repay-date', name: `lending-repay:${uid}:ln-1`, date: 'valueDate', at: () => <RepaymentForm loan={loan} onDone={() => undefined} />, type: () => typeIn(/^Amount/, '300'), button: /^Record repayment/, tap: 'Record repayment', body: 'value_date' },
  { on: 'a disbursement', id: 'disburse-date', name: `lending-disburse:${uid}:ln-1`, date: 'date', at: () => <DisburseForm loan={loan} />, type: () => typeIn(/^Reference/, 'T-1'), button: /^Disburse/, tap: 'Disburse', body: 'disbursement_date' },
  { on: 'the funding of an investment', id: 'fund-date', name: `invest-fund:${uid}:iv-1`, date: 'date', at: () => <FundForm inv={inv} />, type: () => typeIn(/^Reference/, 'T-1'), button: /^Record funding/, tap: 'Record funding', body: 'value_date' },
  { on: 'a renewal', id: '', name: `lending-renew:${uid}:ln-1`, date: 'valueDate', at: () => <RenewPanel loan={loan} held={0} onClose={() => undefined} />, type: () => typeIn(/^Collected now/, '100'), button: /send the renewal/i, tap: 'Send the renewal', body: 'value_date' },
];
const ORDER: Form = { on: 'a new order', id: 'order-date', name: `order:${uid}:${branch}`, date: 'deliveryDate', at: () => <OrderForm branchId={branch} onSaved={() => undefined} />, type: async () => { await lines(ORDER.name); typeIn(/^Name$/, 'Test Buyer 01'); }, button: /^Save the order/, body: 'delivery_date' };
const QUOTE: Form = { on: 'a quotation', id: 'quote-valid', name: `quotation:${uid}:${branch}`, date: 'validUntil', at: () => <QuotationForm branchId={branch} onSaved={() => undefined} />, type: async () => { await lines(QUOTE.name); typeIn(/^Buyer name$/, 'Test Buyer 01'); }, button: /^Save quotation/, body: 'valid_until', from: 30 };
const FORMS = [...LOANS, ORDER, QUOTE];
/** What the form shows when it is for the business day `days` from today. */
const shows = (form: Form, days: number) => dayIn(days + (form.from ?? 0));

/** The button that sends, which a renewal has after its check. */
const ready = (form: Form) => waitFor(() => {
  const check = screen.queryByRole('button', { name: 'Check the renewal' });
  if (check) fireEvent.click(check);
  const button = screen.getByRole('button', { name: form.button });
  expect(button.getAttribute('aria-disabled') === 'true' || button.hasAttribute('data-not-ready') || (button as HTMLButtonElement).disabled).toBe(false);
  return button;
});
const submit = async (form: Form) => { const button = await ready(form); fireEvent.click(button); };
async function day(form: Form): Promise<unknown> {
  await submit(form);
  await waitFor(() => expect(sent).toHaveBeenCalled());
  return (sent.mock.calls.at(-1)![0] as Record<string, unknown>)[form.body];
}

const WRONG = [{ phone: 'a day behind', hours: -30 }, { phone: 'a day ahead', hours: 30 }];
const WHEN = [
  { when: 'opened before the server is heard', before: (hours: number) => phoneIs(hours) },
  // Heard, then asleep for two hours: the page's own clock stood still.
  { when: 'opened after the phone slept', before: (hours: number) => { phoneIs(hours - 2); serverSays(-2); phoneIs(hours); } },
];
const CASES = WRONG.flatMap((w) => WHEN.map((t) => ({ ...w, ...t })));
const REDATED = /started on an earlier day, so its date is now today/;

describe.each(CASES)('phone $phone, the form $when', ({ hours, before }) => {
  it.each(FORMS)('$on: the day nobody chose is the server\'s today, in the form and as it is sent', async (form) => {
    before(hours);
    open(form.at());
    await form.type();
    expect(box(form.id)?.value).not.toBe(shows(form, 0));
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, 0)));
    expect(screen.queryByText(REDATED)).toBeNull();
    expect(await day(form)).toBe(shows(form, 0));
  });
});

describe.each(WRONG)('phone $phone', ({ hours }) => {
  // An order and a quotation look ahead, money does not.
  it.each(FORMS)('$on: a day that somebody chose stays', async (form) => {
    const chosen = LOANS.includes(form) ? dayIn(-4) : dayIn(4);
    phoneIs(hours);
    open(form.at());
    await form.type();
    fireEvent.change(box(form.id)!, { target: { value: chosen } });
    serverSays();
    expect(box(form.id)?.value).toBe(chosen);
    expect(await day(form)).toBe(chosen);
  });

  it.each(LOANS)('$on, opened again on the same day with a day chosen in it: the day stays, and nothing says it was moved', async (form) => {
    phoneIs(hours);
    const first = open(form.at());
    await form.type();
    fireEvent.change(box(form.id)!, { target: { value: dayIn(-4) } });
    serverSays();
    first.unmount();
    forgetServerTime();
    open(form.at());
    expect(box(form.id)?.value).toBe(dayIn(-4));
    serverSays();
    expect(box(form.id)?.value).toBe(dayIn(-4));
    expect(screen.queryByText(REDATED)).toBeNull();
  });

  it.each(LOANS)('$on, opened again on the same day with no day chosen: today by the server, and nothing says it was moved', async (form) => {
    phoneIs(hours);
    const first = open(form.at());
    await form.type();
    serverSays();
    first.unmount();
    forgetServerTime();
    open(form.at());
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
    expect(screen.queryByText(REDATED)).toBeNull();
  });

  it.each(LOANS)('$on that the version before left today, with the day of the phone in it: put right too', async (form) => {
    phoneIs(hours);
    const first = open(form.at());
    await form.type();
    const own = kept(form.name).draft;
    first.unmount();
    const wrong = dayOf(realNow() + hours * HOUR);
    tabWork.setItem(`retail-draft:${form.name}`, JSON.stringify({ key: 'k-old', draft: { ...own, [form.date]: wrong, startedOn: wrong } }));
    tabWork.setItem(`retail-draft-busy:${form.name}`, '1');
    open(form.at());
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(TODAY));
    expect(await day(form)).toBe(TODAY);
  });
});

describe.each([ORDER, QUOTE])('$on with something typed that the version before left, which did not say who chose its day', (form) => {
  async function left(day: string) {
    const first = open(form.at());
    await form.type();
    const own = kept(form.name).draft;
    first.unmount();
    sessionStorage.clear();
    tabWork.setItem(`retail-draft:${form.name}`, JSON.stringify({ key: 'k-old', draft: { ...own, [form.date]: day } }));
    tabWork.setItem(`retail-draft-busy:${form.name}`, '1');
    open(form.at());
  }

  it.each(WRONG)('phone $phone: the day that a new one has on the phone nobody chose, so it is put right', async ({ hours }) => {
    phoneIs(hours);
    await left(dayOf(realNow() + (hours + (form.from ?? 0) * 24) * HOUR));
    serverSays();
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, 0)));
    expect(screen.queryByText(/Check the date/)).toBeNull();
    expect(await day(form)).toBe(shows(form, 0));
  });

  it('another day may have been chosen: it stays, and the form says to check it', async () => {
    serverSays();
    await left(dayIn(4));
    expect(box(form.id)?.value).toBe(dayIn(4));
    expect(screen.getAllByText(/Check the date before you save it/)).toHaveLength(1);
    fireEvent.change(box(form.id)!, { target: { value: dayIn(5) } });
    expect(screen.queryByText(/Check the date/)).toBeNull();
  });
});

describe('a normal midnight', () => {
  const yesterdayEvening = () => { phoneIs(-24, -24); serverSays(-24); };
  const nextDay = () => { phoneIs(0); lookedAt(); };

  it.each(FORMS)('$on, left open, stays for the day it was opened on', async (form) => {
    yesterdayEvening();
    open(form.at());
    await form.type();
    expect(box(form.id)?.value).toBe(shows(form, -1));
    nextDay();
    if (form !== QUOTE) await waitFor(() => expect(box(form.id)?.closest('.date-face')?.textContent).toContain('Yesterday'));
    expect(box(form.id)?.value).toBe(shows(form, -1));
    // No delivery can be planned for a day that is over: the form says so, and the person chooses.
    if (form === ORDER) {
      expect(screen.getByText('The delivery day cannot be before today.')).toBeTruthy();
      fireEvent.change(box(form.id)!, { target: { value: TODAY } });
      expect(await day(form)).toBe(TODAY);
    } else expect(await day(form)).toBe(shows(form, -1));
  });

  it.each(FORMS)('$on sent with no answer, and sent again the next day, goes as it first went', async (form) => {
    server(() => fails);
    yesterdayEvening();
    open(form.at());
    await form.type();
    // The mark that the client sets as a request goes (api/sent-keys.ts); the mock is called in its place.
    tabWork.setItem(MARK + kept(form.name).key, String(realNow() - 24 * HOUR));
    await submit(form);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    nextDay();
    if (form === ORDER) return expect(box(form.id)?.value).toBe(shows(form, -1));
    await submit(form);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls[1]![0]).toEqual(sent.mock.calls[0]![0]);
  });

  it.each(LOANS)('$on sent with no answer and opened again the next day keeps the day it went with, which its date box takes', async (form) => {
    server(() => fails);
    phoneIs(0);
    serverSays();
    const first = open(form.at());
    await form.type();
    tabWork.setItem(MARK + kept(form.name).key, String(realNow()));
    await submit(form);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    first.unmount();
    phoneIs(24, 24);
    serverSays(24);
    open(form.at());
    expect(box(form.id)?.value).toBe(TODAY);
    expect(box(form.id)?.checkValidity()).toBe(true);
    await submit(form);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls[1]![0]).toEqual(sent.mock.calls[0]![0]);
  });

  it.each(LOANS)('$on, closed with something typed and opened again the next day, starts on today', async (form) => {
    for (const chosen of [undefined, dayIn(-4)]) {
      yesterdayEvening();
      const first = open(form.at());
      await form.type();
      if (chosen) fireEvent.change(box(form.id)!, { target: { value: chosen } });
      first.unmount();
      nextDay();
      serverSays();
      const again = open(form.at());
      expect(box(form.id)?.value).toBe(TODAY);
      // Issue #670: the form says that its date was moved, until the person changes it.
      if (form.id !== '') {
        expect(screen.getByText(REDATED)).toBeTruthy();
        fireEvent.change(box(form.id)!, { target: { value: dayIn(-2) } });
        expect(screen.queryByText(REDATED)).toBeNull();
      }
      again.unmount();
      sessionStorage.clear();
      localStorage.clear();
      forgetServerTime();
    }
  });
});

describe('only a correction of the clock moves the day, back to the moment the form was opened', () => {
  const MIDNIGHT = (Date.parse(`${TODAY}T00:00:00+03:00`) - realNow()) / HOUR;
  const [BEFORE, AFTER] = [MIDNIGHT - 5 / 60, MIDNIGHT + 5 / 60];
  const CLOCKS = [-24, 24, -72].flatMap((wrong) => FORMS.map((form) => ({ ...form, form, wrong })));

  it.each(CLOCKS)('phone $wrong hours wrong: $on opened at 23:55, and the server heard at 00:05, is for the evening', async ({ form, wrong }) => {
    phoneIs(BEFORE + wrong, BEFORE);
    open(form.at());
    await form.type();
    phoneIs(AFTER + wrong, AFTER);
    serverSays(AFTER);
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, -1)));
    if (form !== ORDER) expect(await day(form)).toBe(shows(form, -1));
  });

  it.each(FORMS)('$on opened at 00:05, and the server heard a minute later, is for the new day', async (form) => {
    phoneIs(AFTER - 24, AFTER);
    open(form.at());
    await form.type();
    phoneIs(AFTER - 24 + 1 / 60, AFTER + 1 / 60);
    serverSays(AFTER + 1 / 60);
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, 0)));
  });
});

describe('Save just after a long sleep, before the server has answered', () => {
  const answers = (ms: number) =>
    vi.stubGlobal('fetch', vi.fn(() => new Promise((done) => {
      setTimeout(() => done(new Response('{}', { status: 200, headers: { Date: new Date(realNow()).toUTCString(), 'Bms-Build': 'test' } })), ms);
    })));
  /** The phone, a day behind, woke up; the form was opened after that. */
  async function asleep(form: Form) {
    phoneIs(-32);
    serverSays(-2);
    phoneIs(-30);
    open(form.at());
    await form.type();
    await ready(form);
    answers(300);
  }

  it.each(FORMS.filter((f) => f.id !== ''))('$on: one tap waits for the answer, and it goes for today', async (form) => {
    await asleep(form);
    await submit(form);
    expect(sent).not.toHaveBeenCalled();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect((sent.mock.calls[0]![0] as Record<string, unknown>)[form.body]).toBe(shows(form, 0));
  });

  it('a renewal: its figures are those of another day now, so it is looked at first, and the next tap sends it', async () => {
    const form = LOANS[3]!;
    await asleep(form);
    await submit(form);
    expect(await screen.findByText('It is another day now. Check the amount, then tap Send the renewal again.')).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    await ready(form);
    expect(screen.getByText(/It is another day now/)).toBeTruthy();
    expect(await day(form)).toBe(TODAY);
    expect(screen.queryByText(/It is another day now/)).toBeNull();
  });

  it('a fee handed back, which shows no date, waits too and is of today', async () => {
    phoneIs(-32);
    serverSays(-2);
    phoneIs(-30);
    open(<HeldFeePanel loan={loan} held={100} />);
    answers(300);
    fireEvent.click(screen.getByRole('button', { name: /^Hand back/ }));
    expect(sent).not.toHaveBeenCalled();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0]![0]).toMatchObject({ value_date: TODAY });
  });

  it.each(FORMS)('$on, the page left while it waits: not saved for another day than it showed, and the app says so', async (form) => {
    await asleep(form);
    await submit(form);
    leavePage();
    expect((await screen.findByText(/was not saved\. It is another day now\./)).textContent).toContain(`Open the form again and tap ${form.tap ?? 'Save'}.`);
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
    expect(sent).not.toHaveBeenCalled();
    cleanup();
    open(form.at());
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, 0)));
    expect(await day(form)).toBe(shows(form, 0));
  });
});

describe('a new order', () => {
  it('with its delivery day taken out goes with none, and opens again with none', async () => {
    serverSays();
    const first = open(ORDER.at());
    await ORDER.type();
    fireEvent.change(box(ORDER.id)!, { target: { value: '' } });
    expect(box(ORDER.id)?.value).toBe('');
    first.unmount();
    open(ORDER.at());
    expect(box(ORDER.id)?.value).toBe('');
    expect(await day(ORDER)).toBeUndefined();
  });
});

describe.each(FORMS)('$on that was only looked at', (form) => {
  it('is no unsaved work, also once its day was put right, and opens on today the next day', async () => {
    phoneIs(-24 - 30, -24);
    const first = open(form.at());
    serverSays(-24);
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, -1)));
    expect(tabWork.getItem(`retail-draft-busy:${form.name}`)).toBeNull();
    first.unmount();
    phoneIs(-30);
    serverSays();
    open(form.at());
    await waitFor(() => expect(box(form.id)?.value).toBe(shows(form, 0)));
    expect(screen.queryByText(REDATED)).toBeNull();
  });
});
