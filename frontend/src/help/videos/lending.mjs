// What the lending video scripts share (walkthrough suite slice 3, ADR-185; issues #1256 and #1197): the made-up savings and loans
// group of the `lending-group` seed, Hillside Savings Group, with two branches, Hillside and Lakeside (the session is
// src/api/retail-mock.ts, lendingGroupMe). The retail mock holds no loans, so the server's lending screens are answered here in the
// browser: its members, loans, savings and investments by the in-memory lending server of lending-book.mjs (`lendingRoutes`), and
// How my lending is doing from the same book: the cards from its active loans, and every period's money as the sum of its days,
// each day worked out from the book's transactions, so a year, its months, a month's weeks and a week's days always add up and
// agree with the loans the other videos show. Nothing here is a real business.

import { balancesOf, kampalaToday, lendingServer } from './lending-book.mjs';
import * as applications from './lending-applications.mjs';
import * as investments from './lending-investments.mjs';
import * as members from './lending-members.mjs';
import * as savings from './lending-savings.mjs';
import * as servicing from './lending-servicing.mjs';

export { kampalaToday };

/** The areas of the lending screens, each adding its answers to the lending server (lending-<area>.mjs). */
const AREAS = [members, applications, servicing, savings, investments];

/**
 * Answers every lending screen of a script in the browser from a fresh copy of the seed's book: its `routes`. `setup(book)` changes
 * the book before the first page loads (a loan due today, a member with no savings account yet). Returns the server, whose `book`
 * a step may read.
 */
export async function lendingRoutes(context, { setup } = {}) {
  const server = lendingServer();
  for (const area of AREAS) area.answer(server);
  if (setup) setup(server.book);
  await server.install(context);
  await performanceRoutes(context, server.book);
  return server;
}

const iso = (d) => d.toISOString().slice(0, 10);
const day = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => iso(new Date(day(s).getTime() + n * 86_400_000));

const KEYS = ['interest_minor', 'fees_minor', 'penalties_minor', 'recovered_minor', 'written_off_minor', 'expenses_minor', 'collected_minor', 'disbursed_minor', 'disbursed_loans'];
const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const PARTS = { interest: 'interest_minor', fee: 'fees_minor', fees: 'fees_minor', penalty: 'penalties_minor', penalties: 'penalties_minor' };

/** The processing fee a product takes when a loan is paid out (deducted at disbursement), as income of that day. */
const feeOf = (loan) => (loan.product.fees ?? []).reduce((s, f) => s + (f.calc_method === 'flat' ? f.amount_minor ?? 0 : Math.round((loan.principal * (f.rate_bp ?? 0)) / 10_000)), 0);

/**
 * Each day's money in UGX, worked out from the book's own transactions: the interest, fees and penalties its repayments paid, the
 * processing fees taken at disbursement, recoveries, write-offs, the cash collected and the money lent out. The group's running
 * costs (the payment gateway and the savings interest it pays) are taken as 2 percent of what was collected that day.
 */
export function moneyByDay(book) {
  const days = new Map();
  const add = (d, k, v) => {
    if (!days.has(d)) days.set(d, zero());
    days.get(d)[k] += v;
  };
  for (const loan of book.loans) {
    for (const t of loan.txns) {
      if (t.reversed_by_txn_id) continue;
      if (t.txn_type === 'repayment') {
        add(t.value_date, 'collected_minor', t.amount_minor);
        add(t.value_date, 'expenses_minor', Math.round(t.amount_minor * 0.02));
        for (const a of t.allocations ?? []) if (PARTS[a.component]) add(t.value_date, PARTS[a.component], a.amount_minor);
      } else if (t.txn_type === 'recovery') {
        add(t.value_date, 'collected_minor', t.amount_minor);
        add(t.value_date, 'recovered_minor', t.amount_minor);
      } else if (t.txn_type === 'disbursement') {
        add(t.value_date, 'disbursed_minor', t.amount_minor);
        add(t.value_date, 'disbursed_loans', 1);
        add(t.value_date, 'fees_minor', feeOf(loan));
      } else if (t.txn_type === 'write_off') {
        add(t.value_date, 'written_off_minor', t.amount_minor);
      }
    }
  }
  return days;
}

/** The money of the days from `from` to `to`, both included, as the server's period row. */
export function periodRow(days, from, to) {
  const sum = zero();
  for (const [d, m] of days) if (d >= from && d <= to) for (const k of KEYS) sum[k] += m[k];
  const gross = sum.interest_minor + sum.fees_minor + sum.penalties_minor;
  return { start: from, end: to, ...sum, gross_minor: gross, net_minor: gross + sum.recovered_minor - sum.written_off_minor - sum.expenses_minor };
}

/**
 * The first date anything of lending money was recorded, as PerformanceQueries.firstDate(): the earliest loan transaction of any
 * kind (the server's query counts reversed ones too) or expense day.
 */
export function firstDateOf(book) {
  const dates = book.loans.flatMap((l) => l.txns.map((t) => t.value_date));
  for (const [d, m] of moneyByDay(book)) if (m.expenses_minor > 0) dates.push(d);
  return dates.sort()[0] ?? book.today;
}

/** The periods of a level of the drill, each clipped to the range and to today, as the server cuts them. */
export function periodsOf(book, grain, from, to) {
  const days = moneyByDay(book);
  const today = book.today;
  const end = to && to < today ? to : today;
  // The years start where the server's PerformanceQueries.firstDate() starts them: the earliest loan transaction of any kind
  // (a payout, and a reversed one too) or expense, so the fee booked on the first payout counts.
  const start = from ?? `${firstDateOf(book).slice(0, 4)}-01-01`;
  const rows = [];
  let b = grain === 'year' ? `${start.slice(0, 4)}-01-01` : grain === 'month' ? `${start.slice(0, 7)}-01` : start;
  if (grain === 'week') b = addDays(start, -((day(start).getUTCDay() + 6) % 7));
  while (b <= end) {
    const next = grain === 'year' ? `${Number(b.slice(0, 4)) + 1}-01-01`
      : grain === 'month' ? iso(new Date(Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)), 1)))
        : grain === 'week' ? addDays(b, 7) : addDays(b, 1);
    const last = addDays(next, -1);
    rows.push(periodRow(days, b < start ? start : b, last > end ? end : last));
    b = next;
  }
  return { grain, from: start, to: end, currency: 'UGX', rows, total: periodRow(days, start, end) };
}

/**
 * The loan book today, from the book's active loans: for each branch and together, the principal out on loan, the interest still
 * expected, PAR30 (the principal of loans more than 30 days late), the loans and borrowers, the arrears and what came in this month.
 */
export function cardsOf(book) {
  const month = book.today.slice(0, 7);
  const card = (branch, loans) => {
    const bal = loans.map((l) => balancesOf(l, book.today));
    const sum = (f) => bal.reduce((s, b) => s + f(b), 0);
    const po = sum((b) => b.principal_outstanding_minor);
    const io = sum((b) => b.interest_outstanding_minor + b.fees_outstanding_minor + b.penalties_outstanding_minor);
    const par30 = sum((b) => (b.days_past_due > 30 ? b.principal_outstanding_minor : 0));
    const collected = loans.flatMap((l) => l.txns).filter((t) => ['repayment', 'recovery'].includes(t.txn_type) && !t.reversed_by_txn_id && t.value_date.startsWith(month))
      .reduce((s, t) => s + t.amount_minor, 0);
    return {
      branch_id: branch?.id ?? null, name: branch?.name ?? null, principal_outstanding_minor: po, interest_expected_minor: io, to_collect_minor: po + io,
      par30_minor: par30, par30_bp: po ? Math.round((par30 * 10_000) / po) : 0, active_loans: loans.length,
      active_borrowers: new Set(loans.map((l) => l.member_id)).size, collected_this_month_minor: collected,
      arrears_minor: sum((b) => b.arrears_minor), arrears_loans: bal.filter((b) => b.arrears_minor > 0).length,
    };
  };
  const active = book.loans.filter((l) => l.status === 'active');
  return {
    currency: 'UGX', together_label: 'all', as_of: book.today,
    branches: Object.values(book.branches).map((b) => card(b, active.filter((l) => l.branch_id === b.id))),
    together: card(null, active),
  };
}

const lastOfMonth = (y, m) => iso(new Date(Date.UTC(y, m, 0)));
const ymd = (s) => [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))];
/** The same date a year earlier; 29 February becomes 28 February, as Java's minusYears does. */
const yearBefore = (s) => {
  const [y, m, dd] = ymd(s);
  const last = Number(lastOfMonth(y - 1, m).slice(8, 10));
  return `${y - 1}-${s.slice(5, 7)}-${String(Math.min(dd, last)).padStart(2, '0')}`;
};

/**
 * The period a period is compared with, the four rules of the server's PerformanceService.before(): a whole month against the
 * whole month before; a range inside one month from its first day against the same days of the month before (at most that
 * whole month); a range inside one year from 1 January against the same days of the year before; anything else against as
 * many days just before it. Returns [from, to].
 */
export function comparedWith(from, to) {
  const [fy, fm, fd] = ymd(from);
  const [ty, tm] = ymd(to);
  const oneMonth = fy === ty && fm === tm;
  if (fd === 1 && oneMonth) {
    const py = fm === 1 ? fy - 1 : fy;
    const pm = fm === 1 ? 12 : fm - 1;
    const start = `${py}-${String(pm).padStart(2, '0')}-01`;
    const monthEnd = lastOfMonth(py, pm);
    if (to === lastOfMonth(fy, fm)) return [start, monthEnd];
    const end = addDays(start, Math.round((day(to) - day(from)) / 86_400_000));
    return [start, end > monthEnd ? monthEnd : end];
  }
  if (from.slice(5) === '01-01' && fy === ty) return [yearBefore(from), yearBefore(to)];
  const length = Math.round((day(to) - day(from)) / 86_400_000) + 1;
  return [addDays(from, -length), addDays(from, -1)];
}

/** Explain this: a few plain sentences on the period against the one before it, from the same figures. */
export function explanationOf(book, from, to) {
  const days = moneyByDay(book);
  const now = periodRow(days, from, to);
  const [bFrom, bTo] = comparedWith(from, to);
  const before = periodRow(days, bFrom, bTo);
  const income = (r) => r.interest_minor + r.fees_minor + r.penalties_minor;
  return [
    income(now) >= income(before)
      ? 'Interest and fees collected were higher than in the period before, as more loans were paid out and repaid.'
      : 'Interest and fees collected were lower than in the period before, as fewer instalments were paid.',
    now.written_off_minor > 0
      ? 'A loan written off and the running costs took part of it, so net income is lower than gross income.'
      : 'The running costs took a small part of it, so net income is a little lower than gross income.',
    'Cash collected is not income: much of it is principal coming back to lend again.',
  ];
}

/** Answers the lending screens of How my lending is doing with the book's own figures. */
export async function performanceRoutes(context, book) {
  await context.route(/\/api\/v1\/lending\/performance\/cards/, (route) => route.fulfill({ json: cardsOf(book) }));
  await context.route(/\/api\/v1\/lending\/performance\/periods/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    route.fulfill({ json: periodsOf(book, q.get('grain') ?? 'year', q.get('from') ?? undefined, q.get('to') ?? undefined) });
  });
  await context.route(/\/api\/v1\/lending\/performance\/statement/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    const p = periodsOf(book, 'day', q.get('from') ?? undefined, q.get('to') ?? undefined);
    const cards = cardsOf(book);
    route.fulfill({
      json: {
        from: p.from, to: p.to, currency: 'UGX', figures: p.total,
        expense_kinds: [{ name: 'Payment gateway charges', amount_minor: Math.round(p.total.expenses_minor * 0.4) }, { name: 'Savings interest expense', amount_minor: p.total.expenses_minor - Math.round(p.total.expenses_minor * 0.4) }],
        arrears_now_minor: cards.together.arrears_minor, arrears_now_loans: cards.together.arrears_loans,
      },
    });
  });
  await context.route(/\/api\/v1\/lending\/performance\/explain/, (route) => {
    const body = route.request().postDataJSON() ?? {};
    const to = body.to ?? book.today;
    const from = body.from ?? `${to.slice(0, 4)}-01-01`;
    // Compared as the server's PerformanceService.before() compares (comparedWith).
    const [comparedFrom, comparedTo] = comparedWith(from, to);
    route.fulfill({ json: { from, to, compared_from: comparedFrom, compared_to: comparedTo, sentences: explanationOf(book, from, to), source: 'ai', reason: null, kept: false } });
  });
}

/**
 * Why the lending scripts do not run on staging yet (ADR-185): the staging lending business `lendingdemo` holds another made-up
 * book than this seed, so the figures the videos say would not show, and its walkthrough login is not added.
 */
export const LENDINGDEMO_SKIP = 'lendingdemo holds another made-up loan book than the lending-group seed, and its walkthrough login is not added';

/** Taps More at the bottom of the screen, then the lending screen named `label` on its list (Loans, Members, Savings, ...). */
export async function openFromMore(d, label) {
  await d.tap(d.page.locator('nav [data-tour="tab-more"]').last(), { scroll: false });
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await d.tap(d.page.locator('main').getByRole('link', { name: new RegExp(`^${escaped}\\b`) }).first());
}

/** On a lender's list, opens Filter, chooses `label` under Status and goes back to the list (issue #1404). */
export async function chooseStatus(d, label) {
  await d.tap(d.page.getByRole('button', { name: /^Filter/ }), { scroll: false });
  await d.choose(d.page.getByRole('dialog').getByLabel('Status', { exact: true }), label);
  await d.tap(d.page.getByRole('button', { name: 'Show the list' }), { scroll: false });
}

/** The row of a loan on the Loans list, by its number. */
export const loanRow = (page, loanNo) => page.locator('main a.ln-item').filter({ hasText: loanNo }).first();

/** A fact of the loan's Balances card, by its label ("Arrears", "Days past due"): the value next to it. */
export const balance = (page, label) => page.getByRole('region', { name: 'Balances' }).locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');
