// What the lending video scripts share (walkthrough suite slice 3, ADR-185; issues #1256 and #1197): the made-up savings and loans
// group of the `lending-group` seed, Hillside Savings Group, with two branches, Hillside and Lakeside (the session is
// src/api/retail-mock.ts, lendingGroupMe). The retail mock holds no loans, so the server's lending screens are answered here in the
// browser: its members, loans, savings and investments by the in-memory lending server of lending-book.mjs (`lendingRoutes`), and
// How my lending is doing with made-up figures that agree with each other: every period's money is the sum of its days, worked out
// from one rule per day, so a year, its months, a month's weeks and a week's days always add up. Nothing here is a real business.

import { kampalaToday, lendingServer } from './lending-book.mjs';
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
  await performanceRoutes(context);
  return server;
}

const iso = (d) => d.toISOString().slice(0, 10);
const day = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => iso(new Date(day(s).getTime() + n * 86_400_000));

/** One day's money in UGX: interest, fees and penalties collected, write-offs, expenses, cash collected and money lent out. */
export function dayMoney(date) {
  const d = day(date);
  const dom = d.getUTCDate();
  const weekday = d.getUTCDay();
  const open = weekday !== 0;
  const interest = open ? 20_000 + (dom % 7) * 3_000 : 0;
  const fees = open ? 3_000 : 0;
  const penalties = open && dom % 10 === 0 ? 5_000 : 0;
  return {
    interest_minor: interest,
    fees_minor: fees,
    penalties_minor: penalties,
    recovered_minor: 0,
    written_off_minor: dom === 15 ? 100_000 : 0,
    expenses_minor: open ? 4_000 : 0,
    collected_minor: open ? interest * 5 : 0,
    disbursed_minor: open && weekday !== 6 ? 200_000 : 0,
    disbursed_loans: open && weekday !== 6 ? 1 : 0,
  };
}

const KEYS = ['interest_minor', 'fees_minor', 'penalties_minor', 'recovered_minor', 'written_off_minor', 'expenses_minor', 'collected_minor', 'disbursed_minor', 'disbursed_loans'];

/** The money of the days from `from` to `to`, both included, as the server's period row. */
export function periodRow(from, to) {
  const sum = Object.fromEntries(KEYS.map((k) => [k, 0]));
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const m = dayMoney(d);
    for (const k of KEYS) sum[k] += m[k];
  }
  const gross = sum.interest_minor + sum.fees_minor + sum.penalties_minor;
  return { start: from, end: to, ...sum, gross_minor: gross, net_minor: gross + sum.recovered_minor - sum.written_off_minor - sum.expenses_minor };
}

/** The periods of a level of the drill, each clipped to the range and to today, as the server cuts them. */
export function periodsOf(grain, from, to) {
  const today = kampalaToday();
  const end = to && to < today ? to : today;
  const start = from ?? `${Number(today.slice(0, 4)) - 1}-01-01`;
  const rows = [];
  let b = grain === 'year' ? `${start.slice(0, 4)}-01-01` : grain === 'month' ? `${start.slice(0, 7)}-01` : start;
  if (grain === 'week') b = addDays(start, -((day(start).getUTCDay() + 6) % 7));
  while (b <= end) {
    const next = grain === 'year' ? `${Number(b.slice(0, 4)) + 1}-01-01`
      : grain === 'month' ? iso(new Date(Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)), 1)))
        : grain === 'week' ? addDays(b, 7) : addDays(b, 1);
    const last = addDays(next, -1);
    rows.push(periodRow(b < start ? start : b, last > end ? end : last));
    b = next;
  }
  return { grain, from: start, to: end, currency: 'UGX', rows, total: periodRow(start, end) };
}

const card = (branch_id, name, po, io, par30, loans, borrowers, collected) => ({
  branch_id, name, principal_outstanding_minor: po, interest_expected_minor: io, to_collect_minor: po + io, par30_minor: par30,
  par30_bp: Math.round((par30 * 10_000) / po), active_loans: loans, active_borrowers: borrowers, collected_this_month_minor: collected,
  arrears_minor: Math.round(par30 * 1.6), arrears_loans: Math.round(loans / 7),
});

/** The loan book today: 14,000,000 out on loan, 700,000 of it more than 30 days late (5 percent). */
export const CARDS = {
  currency: 'UGX',
  together_label: 'all',
  branches: [
    card('00000000-0000-4000-8000-0000000000a1', 'Hillside', 8_400_000, 1_260_000, 420_000, 28, 27, 2_150_000),
    card('00000000-0000-4000-8000-0000000000a2', 'Lakeside', 5_600_000, 840_000, 280_000, 18, 18, 1_450_000),
  ],
  together: card(null, null, 14_000_000, 2_100_000, 700_000, 46, 45, 3_600_000),
};

export const EXPLANATION = [
  'Interest and fees collected were higher than in the period before, because more loans were repaid on time.',
  'Write-offs and expenses took part of it, so net income is lower than gross income.',
  'Cash collected is not income: much of it is principal coming back to lend again.',
];

/** Answers the lending screens of How my lending is doing with the seed's figures. */
export async function performanceRoutes(context) {
  await context.route(/\/api\/v1\/lending\/performance\/cards/, (route) => route.fulfill({ json: { ...CARDS, as_of: kampalaToday() } }));
  await context.route(/\/api\/v1\/lending\/performance\/periods/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    route.fulfill({ json: periodsOf(q.get('grain') ?? 'year', q.get('from') ?? undefined, q.get('to') ?? undefined) });
  });
  await context.route(/\/api\/v1\/lending\/performance\/statement/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    const p = periodsOf('day', q.get('from') ?? undefined, q.get('to') ?? undefined);
    route.fulfill({
      json: {
        from: p.from, to: p.to, currency: 'UGX', figures: p.total,
        expense_kinds: [{ name: 'Savings interest expense', amount_minor: Math.round(p.total.expenses_minor * 0.75) }, { name: 'Payment gateway charges', amount_minor: p.total.expenses_minor - Math.round(p.total.expenses_minor * 0.75) }],
        arrears_now_minor: CARDS.together.arrears_minor, arrears_now_loans: CARDS.together.arrears_loans,
      },
    });
  });
  await context.route(/\/api\/v1\/lending\/performance\/explain/, (route) => {
    const body = route.request().postDataJSON() ?? {};
    route.fulfill({ json: { from: body.from, to: body.to, compared_from: body.from, compared_to: body.to, sentences: EXPLANATION, source: 'ai', reason: null, kept: false } });
  });
}

/**
 * Why the lending scripts do not run on staging yet (ADR-185): the staging lending business `lendingdemo` holds another made-up
 * book than this seed, so the figures the videos say would not show, and its walkthrough login is not added.
 */
export const LENDINGDEMO_SKIP = 'lendingdemo holds another made-up loan book than the lending-group seed, and its walkthrough login is not added';

/** Taps More at the bottom of the screen, then the lending screen named `label` on its list (Loans, Members, Savings, ...). */
export async function openFromMore(d, label) {
  await d.tap(d.page.locator('nav').getByRole('link', { name: 'More', exact: true }).last(), { scroll: false });
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await d.tap(d.page.locator('main').getByRole('link', { name: new RegExp(`^${escaped}\\b`) }).first());
}

/** The row of a loan on the Loans list, by its number. */
export const loanRow = (page, loanNo) => page.locator('main a.ln-item').filter({ hasText: loanNo }).first();

/** A fact of the loan's Balances card, by its label ("Arrears", "Days past due"): the value next to it. */
export const balance = (page, label) => page.getByRole('region', { name: 'Balances' }).locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');
