// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { otherDays, takeDays } from '../../../app/ui/days-kit';
import { mockMe } from '../../../api/retail-mock';
import { salesByLevels } from '../../../test-utils/sales-levels';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { RecordsByShop, type RecordLike } from './cash-ui';
import { CashDays, CashSummary } from './cash-summary';
import { writeDrillPath } from './drill-ui';
import { REPAYMENT_ORDER, EXPENSE_ORDER, writeChainOf, writeView, type CashLevel, type CashList } from './list-chain-state';
import { writeChain } from './sales-chain-state';
import { keep } from './remembered';

// Issue #1837: on the 1st of a month "Last 7 days" opened on today alone, and the other days were three taps away. Few days (up to 31) are
// the days themselves, newest first, on every list that opens by levels. Fabricated shops, names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

interface Row { day: string; seller: string; category: string; item: string; supplier: string; amount: number }
interface Ask { level: string; chain?: string[]; from?: string; to?: string; sellerId?: string; supplierId?: string; categoryId?: string; itemId?: string }

/** One record on each of these days. */
const DAYS = ['2027-01-01', '2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28', '2026-12-27', '2026-12-26', '2026-12-10', '2026-12-02', '2026-12-01', '2026-11-20'];
let data: Row[] = [];
const asked: Ask[] = [];
/** The server's own grouping, in short: the groups of one level under what was opened above it. */
const groups = async (q: Ask) => {
  asked.push(q);
  if (q.from && q.to && q.from > q.to) throw new Error('The first day is after the last day.');
  const key = (r: Row) => ({ branch: 'b1', year: r.day.slice(0, 4), month: r.day.slice(0, 7), day: r.day, seller: r.seller, supplier: r.supplier, category: r.category, item: r.item, variant: r.item })[q.level] ?? '';
  const last = (m: string) => `${m}-${new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate()}`;
  const period = (k: string) => (q.level === 'year' ? { from: `${k}-01-01`, to: `${k}-12-31` } : q.level === 'month' ? { from: `${k}-01`, to: last(k) } : q.level === 'day' ? { from: k, to: k } : {});
  const sums = new Map<string, { n: number; total: number }>();
  for (const r of data) {
    if ((q.from && r.day < q.from) || (q.to && r.day > q.to) || (q.sellerId && r.seller !== q.sellerId) || (q.supplierId && r.supplier !== q.supplierId) || (q.categoryId && r.category !== q.categoryId) || (q.itemId && r.item !== q.itemId)) continue;
    const at = sums.get(key(r)) ?? { n: 0, total: 0 };
    sums.set(key(r), { n: at.n + 1, total: at.total + r.amount });
  }
  const items = [...sums].sort(([a], [b]) => b.localeCompare(a)).map(([k, s]) => ({ key: k, label: k, ...period(k), total_minor: s.total, cost_minor: s.total, sales_count: s.n, purchases_count: s.n, records_count: s.n, used_count: s.n }));
  return { group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false, items };
};

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => vi.fn(), Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  const none = async () => ({ items: [] });
  return {
    ...real,
    retail: {
      ...real.retail, salesSummary: (q: Ask) => groups(q), purchasesSummary: (q: Ask) => groups(q), usageSummary: (q: Ask) => groups(q),
      listSales: none, listPurchases: none, usageHistory: none, listSuppliers: async () => [], listProducts: async () => [],
    },
  };
});

const { AllSales } = await import('./sales');
const { retail } = await import('../../../api/retail');
const { RestocksPage } = await import('./restocks');
const { UsageHistoryPage } = await import('./usage-history');

const admin = mockMe('admin');
// All sales with one shop, so its steps start on the years (issue #1873: for whoever may see several shops they start on the shops).
const solo = { ...admin, all_branches: false, branches: admin.branches?.slice(0, 1) } as typeof admin;
let me = admin;
/**
 * Issue #1873: on the steps the days are for the visit, in the address, never kept on the phone; a test that opened them on days the phone
 * kept opens them on those days in the address. An address that already names days keeps them.
 */
const daysInAddress = (name: string) => {
  const span = { 'Last 7 days': '2026-12-26~2027-01-01', Today: '2027-01-01~2027-01-01' }[name] ?? '';
  const q = new URLSearchParams(window.location.search);
  if (q.has('days') || q.has('drill')) return;
  q.set('days', span);
  window.history.replaceState(window.history.state, '', `/?${q.toString()}`);
};
const user = me.user_id ?? 'staff';
const shop = me.branches?.[0]?.id ?? '';
/** The lines of a day with nothing on them. */
const NONE = Object.fromEntries(['cash_sale_voids', 'expense_voids', 'advance_voids', 'repayment_voids', 'savings_voids', 'banking_voids', 'withdrawal_voids', 'cash_purchases', 'savings', 'expenses', 'advances_out', 'repayments_in', 'withdrawals_in', 'banked'].map((k) => [`${k}_minor`, 0]));
const SEVEN = ['Fri 1 Jan', 'Thu 31 Dec', 'Wed 30 Dec', 'Tue 29 Dec', 'Mon 28 Dec', 'Sun 27 Dec', 'Sat 26 Dec'];

const inApp = (node: ReactElement, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => (
  <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: shop }}>{node}</StaffContext.Provider></QueryClientProvider>
);
const titles = () => [...document.querySelectorAll('.rt-drill-list .list-row-title')].map((t) => t.textContent ?? '');
const shows = (...rows: string[]) => waitFor(() => expect(titles()).toEqual(rows));
const row = (name: string) => [...document.querySelectorAll('.rt-drill-list .list-row')].find((r) => r.querySelector('.list-row-title')?.textContent === name) as HTMLElement;
const crumbs = () => {
  const nav = screen.queryByRole('navigation', { name: 'Where you are' });
  return nav ? within(nav).getAllByRole('listitem').map((li) => li.textContent) : [];
};
const drill = () => (JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as [string, string][]).map(([step]) => `/${step}`).join('');
const still = () => act(() => new Promise<void>((done) => { setTimeout(done, 120); }));
const go = async (way: 'back' | 'forward') => {
  window.history[way]();
  await still();
};
/** The address as another person's link, or this one's own from before: the levels with the year and the month. */
const linkTo = (path: [string, string][], rest = '') => `/?drill=${encodeURIComponent(JSON.stringify(path))}${rest}`;
const at = (day: string) => vi.setSystemTime(new Date(`${day}T09:00:00Z`));
let entry = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2027-01-01');
  localStorage.clear();
  me = admin;
  asked.length = 0;
  data = DAYS.map((day, i) => ({ day, seller: i % 2 ? 'Test Seller 02' : 'Test Seller 01', category: 'Test Cables', item: 'Test Cable 2m', supplier: 'Test Supplier 01', amount: 1000 * (i + 1) }));
  // Every test on an entry of its own, so Back never lands on a place of the test before.
  window.history.pushState({ __TSR_index: (entry += 1) * 100 }, '', '/');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The pages that ask the server level by level, opened on their levels with these days. */
const PAGES: { name: string; open: (days: string) => ReactElement; order: string[] }[] = [
  { name: 'All sales', order: ['day', 'seller', 'category', 'item'], open: (days) => { me = solo; salesByLevels(me); daysInAddress(days); return <AllSales />; } },
  { name: 'Past purchases', order: ['day', 'supplier', 'category', 'item'], open: (days) => { writeView(user, 'restocks', 'grouped'); keep(user, 'restocks.days', days); return <RestocksPage />; } },
];

describe.each(PAGES)('$name on the 1st of January', ({ open, order }) => {
  it('lists the last 7 days at once, newest first, across the turn of the year', async () => {
    render(inApp(open('Last 7 days')));
    await shows('All', ...SEVEN);
    expect(crumbs()).toEqual([]);
    expect(row('All').textContent).toContain('UGX 28,000');
    expect(asked.filter((q) => q.level === 'day' && q.chain?.length !== 1).at(-1)).toMatchObject({ chain: order, from: '2026-12-26', to: '2027-01-01' });
    // One tap to a day, and Back returns to the seven days.
    fireEvent.click(row('Wed 30 Dec'));
    await waitFor(() => expect(crumbs()).toEqual(['All', 'Wed 30 Dec']));
    expect(drill()).toBe('/day:2026-12-30');
    await still();
    expect(asked.at(-1)).toMatchObject({ from: '2026-12-30', to: '2026-12-30' });
    await go('back');
    await shows('All', ...SEVEN);
    await go('forward');
    expect(crumbs()).toEqual(['All', 'Wed 30 Dec']);
  });

  it('keeps the year and the month for longer days', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', '/?days=2026-12-01~2027-01-01');
    render(inApp(open('Last 7 days')));
    await shows('All', '2027', '2026');
  });

  it('one day chosen asks for no day again', async () => {
    render(inApp(open('Today')));
    await waitFor(() => expect(titles()).toHaveLength(2));
    expect(titles()).not.toContain('Fri 1 Jan');
    expect(asked.filter((q) => q.chain?.length === order.length - 1).at(-1)).toMatchObject({ chain: order.slice(1), from: '2027-01-01', to: '2027-01-01' });
  });
});

describe('All sales: a place from before', () => {
  const YEAR: [string, string] = ['year:2026', '2026'];
  const MONTH: [string, string] = ['month:2026-12', 'December 2026'];
  const SELLER: [string, string] = ['seller:Test Seller 02', 'Test Seller 02'];
  const week = '&by=levels&days=2026-12-26~2027-01-01';
  beforeEach(() => {
    me = solo;
  });

  it('a link to a day by year and month opens that day, in the address too', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', linkTo([YEAR, MONTH, SELLER, ['day:2026-12-31', 'Thursday 31 December 2026']], week));
    render(inApp(<AllSales />));
    await shows('All', 'Test Cables');
    expect(crumbs()).toEqual(['All', 'Thursday 31 December 2026', 'Test Seller 02']);
    await waitFor(() => expect(drill()).toBe('/day:2026-12-31/seller:Test Seller 02'));
    expect(asked.at(-1)).toMatchObject({ from: '2026-12-31', to: '2026-12-31', sellerId: 'Test Seller 02' });
  });

  it('a link to a month is the days', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', linkTo([YEAR, MONTH], week));
    render(inApp(<AllSales />));
    await shows('All', ...SEVEN);
    await waitFor(() => expect(drill()).toBe(''));
    expect(crumbs()).toEqual([]);
  });

  // Issue #1873: the steps read no order or place kept on the phone (as #1861 had it); the visit's order and place are in the address.
  it('a place in the address opens the same, and Back from it is the days', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', `/?${week.slice(1)}&order=year.month.day.item`);
    window.history.pushState({ __TSR_index: entry * 100 + 1 }, '', linkTo([YEAR, MONTH, ['day:2026-12-30', 'Wednesday 30 December 2026']], `${week}&order=year.month.day.item`));
    salesByLevels(me);
    render(inApp(<AllSales />));
    await waitFor(() => expect(crumbs()).toEqual(['All', 'Wednesday 30 December 2026']));
    await still();
    expect(drill()).toBe('/day:2026-12-30');
    await go('back');
    await shows('All', ...SEVEN);
  });

  // The usual order has the salesperson over the day, and few days the day over the salesperson: each Back is the level the line at the top names.
  it('Back from a salesperson and day in the address is that day, then the days', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', `/?${week.slice(1)}&order=year.month.seller.day.category.item`);
    window.history.pushState({ __TSR_index: entry * 100 + 1 }, '', linkTo([['day:2026-12-31', 'Thursday 31 December 2026']], `${week}&order=year.month.seller.day.category.item`));
    window.history.pushState({ __TSR_index: entry * 100 + 2 }, '', linkTo([YEAR, MONTH, SELLER, ['day:2026-12-31', 'Thursday 31 December 2026']], `${week}&order=year.month.seller.day.category.item`));
    salesByLevels(me);
    render(inApp(<AllSales />));
    await waitFor(() => expect(crumbs()).toEqual(['All', 'Thursday 31 December 2026', 'Test Seller 02']));
    await still();
    expect(drill()).toBe('/day:2026-12-31/seller:Test Seller 02');
    await go('back');
    await waitFor(() => expect(crumbs()).toEqual(['All', 'Thursday 31 December 2026']));
    await shows('All', 'Test Seller 02');
    await go('back');
    await shows('All', ...SEVEN);
  });

  it('with the days made longer an opened day stays open, under its year and month', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', `/?days=2026-12-26~2027-01-01&order=year.month.day.item`);
    salesByLevels(me);
    render(inApp(<AllSales />));
    await shows('All', ...SEVEN);
    fireEvent.click(row('Wed 30 Dec'));
    await waitFor(() => expect(crumbs()).toHaveLength(2));
    takeDays('Every day');
    await waitFor(() => expect(crumbs()).toEqual(['All', '2026', 'December 2026', 'Wed 30 Dec']));
    await still();
    expect(drill()).toBe('/year:2026/month:2026-12/day:2026-12-30');
    // The days are a step of their own: one Back is the seven days with the day open, the next the seven days.
    await go('back');
    expect(crumbs()).toEqual(['All', 'Wed 30 Dec']);
    await go('back');
    await shows('All', ...SEVEN);
  });

  it('by salesperson the days come under each person', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', `/?days=2026-12-26~2027-01-01&order=seller.branch.year.month.day.category.item`);
    salesByLevels(me);
    render(inApp(<AllSales />));
    await shows('All', 'Test Seller 02', 'Test Seller 01');
    fireEvent.click(row('Test Seller 01'));
    await shows('All', 'Fri 1 Jan', 'Wed 30 Dec', 'Mon 28 Dec', 'Sat 26 Dec');
  });
});

describe('Past usage', () => {
  it('opens its last 30 days as days', async () => {
    render(inApp(<UsageHistoryPage />));
    await shows('All', ...SEVEN, 'Thu 10 Dec');
  });

  it('a month opened in longer days becomes the days', async () => {
    render(inApp(<UsageHistoryPage />));
    const sheet = otherDays();
    fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    await shows('All', '2027', '2026');
    await still();
    fireEvent.click(row('2026'));
    await shows('All', 'December 2026', 'November 2026');
    fireEvent.click(row('December 2026'));
    await waitFor(() => expect(crumbs()).toEqual(['All', '2026', 'December 2026']));
    takeDays('Last 7 days');
    await shows('All', ...SEVEN);
    await still();
    expect(drill()).toBe('');
    expect(crumbs()).toEqual([]);
    expect(asked.filter((q) => q.from && q.to && q.from > q.to)).toEqual([]);
  });
});

type Entry = RecordLike & { amount: number };
const entries = (): Entry[] => data.map((r, i) => ({ id: `r${i}`, branch_id: shop, business_date: r.day, by_name: 'Test Seller 01', amount: r.amount }));

function Cash({ list, from, to, levels, rows = entries(), report }: { list: CashList; from: string; to: string; levels?: readonly CashLevel[]; rows?: Entry[]; report?: boolean }) {
  return (
    <RecordsByShop<Entry>
      rows={rows} empty="Nothing" what="record" list={list} levels={levels} range={{ from, to }} fromTop={report}
      figures={{ amount: (r) => r.amount, category: () => ({ id: 'c1', name: 'Test Lunch' }), person: () => ({ id: 'u1', name: 'Test Person' }) }}
      renderRow={(r) => <li key={r.id} data-testid="record">{r.business_date}</li>}
    />
  );
}
const records = () => screen.queryAllByTestId('record').map((r) => r.textContent);

describe('the cash lists', () => {
  const LISTS: [CashList, readonly CashLevel[] | undefined][] = [['bankings', undefined], ['savings', undefined], ['withdrawals', undefined], ['advances', undefined], ['expenses', EXPENSE_ORDER], ['expensesReport', EXPENSE_ORDER]];

  it.each(LISTS)('%s: seven days at once on 1 January, one tap to a day, Back to the seven', async (list, levels) => {
    render(inApp(<Cash list={list} levels={levels} from="2026-12-26" to="2027-01-01" report={list === 'expensesReport'} />));
    await shows('All', ...SEVEN);
    expect(crumbs()).toEqual([]);
    expect(row('All').textContent).toContain('UGX 28,000');
    fireEvent.click(row('Thu 31 Dec'));
    expect(crumbs()).toEqual(['All', 'Thu 31 Dec']);
    if (!levels) expect(records()).toEqual(['2026-12-31']);
    await go('back');
    await shows('All', ...SEVEN);
    await go('forward');
    expect(crumbs()).toEqual(['All', 'Thu 31 Dec']);
  });

  it('repayments have their days under each person', async () => {
    render(inApp(<Cash list="repayments" levels={REPAYMENT_ORDER} from="2026-12-26" to="2027-01-01" />));
    // One person: opened, as before.
    await shows('All', ...SEVEN);
    expect(crumbs()).toEqual(['All', 'Test Person']);
    fireEvent.click(row('Thu 31 Dec'));
    expect(records()).toEqual(['2026-12-31']);
  });

  it('31 days are days, 32 days are the newest month', async () => {
    const { unmount } = render(inApp(<Cash list="bankings" from="2026-12-02" to="2027-01-01" />));
    await shows('All', ...SEVEN, 'Thu 10 Dec', 'Wed 2 Dec');
    unmount();
    window.history.pushState({ __TSR_index: entry * 100 + 50 }, '', '/');
    render(inApp(<Cash list="bankings" from="2026-12-01" to="2027-01-01" />));
    await waitFor(() => expect(crumbs().slice(0, 3)).toEqual(['All', '2027', 'January 2027']));
  });

  it('one day chosen is its records; one day with records in the chosen days is still a list of days, said once', async () => {
    data = data.slice(0, 1);
    const { unmount } = render(inApp(<Cash list="bankings" from="2027-01-01" to="2027-01-01" />));
    expect(records()).toEqual(['2027-01-01']);
    unmount();
    window.history.pushState({ __TSR_index: entry * 100 + 50 }, '', '/');
    render(inApp(<Cash list="bankings" from="2026-12-26" to="2027-01-01" />));
    await shows('Fri 1 Jan');
    expect(records()).toEqual([]);
  });

  it('days that arrive late join the list, and an opened day stays open', async () => {
    let arrive: (rows: Entry[]) => void = () => undefined;
    function Late() {
      const [rows, setRows] = useState(() => entries().slice(0, 2));
      arrive = setRows;
      return <Cash list="bankings" rows={rows} from="2026-12-26" to="2027-01-01" />;
    }
    render(inApp(<Late />));
    await shows('All', 'Fri 1 Jan', 'Thu 31 Dec');
    act(() => arrive(entries().slice(0, 4)));
    await shows('All', ...SEVEN.slice(0, 4));
    fireEvent.click(row('Thu 31 Dec'));
    act(() => arrive(entries()));
    await still();
    expect(records()).toEqual(['2026-12-31']);
    await go('back');
    await shows('All', ...SEVEN);
  });

  it('a month open in longer days is the days themselves once few are chosen, and Back never meets the same screen twice', async () => {
    let choose: (days: [string, string]) => void = () => undefined;
    function Days() {
      const [[from, to], set] = useState<[string, string]>(['2026-10-01', '2027-01-01']);
      choose = set;
      return <Cash list="expensesReport" from={from} to={to} report levels={EXPENSE_ORDER} />;
    }
    render(inApp(<Days />));
    await shows('All', '2027', '2026');
    const top = (window.history.state as { __TSR_index?: number }).__TSR_index;
    fireEvent.click(row('2026'));
    fireEvent.click(row('December 2026'));
    await waitFor(() => expect(crumbs()).toEqual(['All', '2026', 'December 2026']));
    act(() => choose(['2026-12-26', '2027-01-01']));
    await shows('All', ...SEVEN);
    await still();
    await still();
    expect(drill()).toBe('');
    expect((window.history.state as { __TSR_index?: number }).__TSR_index).toBe(top);
  });

  it('an address with a closed month opens the days, and one with a day inside opens it', async () => {
    window.history.replaceState({ __TSR_index: entry * 100 }, '', linkTo([['year:2026', '2026'], ['month:2026-11', 'November 2026']]));
    const { unmount } = render(inApp(<Cash list="bankings" from="2026-12-26" to="2027-01-01" />));
    await shows('All', ...SEVEN);
    await still();
    expect(drill()).toBe('');
    unmount();
    window.history.pushState({ __TSR_index: entry * 100 + 50 }, '', linkTo([['year:2026', '2026'], ['month:2026-12', 'December 2026'], ['day:2026-12-30', 'Wednesday 30 December 2026']]));
    render(inApp(<Cash list="bankings" from="2026-12-26" to="2027-01-01" />));
    expect(records()).toEqual(['2026-12-30']);
    await waitFor(() => expect(drill()).toBe('/day:2026-12-30'));
  });

  it('a person who saved their own order still has it', async () => {
    writeChainOf(user, 'expenses', ['category', 'year', 'month', 'day']);
    render(inApp(<Cash list="expenses" levels={EXPENSE_ORDER} from="2026-12-26" to="2027-01-01" />));
    await shows('All', ...SEVEN);
    expect(crumbs()).toEqual(['All', 'Test Lunch']);
    expect(localStorage.getItem(`bms.listChain.expenses.${user}`)).toBe(JSON.stringify(['category', 'year', 'month', 'day']));
  });
});

describe('the Cash book over some days', () => {
  // One shop has no row above its days, so a tall All row (in, out and expected) pushed the days off the first screen of a phone (issue #1406).
  // What came in and went out stands on one line in the place of the number of days, as the days chosen are said above the list.
  it('on a phone says what came in and went out of the days on one line of All, with one shop too', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      const rows = DAYS.slice(0, 7).map((business_date) => ({ branch_id: shop, business_date, ledger_basis: true, ...NONE, cash_takings_minor: 1000, cash_expected_minor: 1000, opening_minor: 0, closing_minor: 1000, other_movements_minor: 0 }));
      render(inApp(<CashDays rows={rows} range={{ from: '2026-12-26', to: '2027-01-01' }} />));
      await shows('All', ...SEVEN);
      expect(row('All').textContent?.replace(/\s+/g, ' ').trim()).toBe('All In UGX 7,000, out UGX 0 In the shop UGX 1,000');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is those days, newest first, on 1 January', async () => {
    const rows = DAYS.slice(0, 7).map((business_date) => ({ branch_id: shop, business_date, ledger_basis: true, cash_takings_minor: 1000, cash_expected_minor: 1000, opening_minor: 0, closing_minor: 1000, other_movements_minor: 0 }));
    render(inApp(<CashDays rows={rows} range={{ from: '2026-12-26', to: '2027-01-01' }} />));
    await shows('All', ...SEVEN);
    fireEvent.click(row('Sat 26 Dec'));
    await waitFor(() => expect(document.querySelector('.cash-day')).toBeTruthy());
    await go('back');
    await shows('All', ...SEVEN);
  });

  // Two shops, the days in hand already or a moment later: the levels are written once the sheet of days is off the history.
  it.each(['in hand', 'late'])('taken on its button, %s, it opens in the newest shop, in the address too, and Back is the shops', async (when) => {
    const other = me.branches?.[1]?.id ?? '';
    const line = (branch_id: string, business_date: string) => ({ branch_id, business_date, ledger_basis: true, cash_takings_minor: 1000, cash_expected_minor: 1000, opening_minor: 0, closing_minor: 1000, other_movements_minor: 0 });
    const rows = [...DAYS.slice(0, 7).map((d) => line(shop, d)), line(other, '2026-12-30')];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const answer = (from: string, to: string) => ({ currency: 'UGX', from, to, items: rows.filter((r) => r.business_date >= from && r.business_date <= to) });
    client.setQueryData(['retail', 'cash-daily', undefined, '2027-01-01', '2027-01-01'], answer('2027-01-01', '2027-01-01'));
    if (when === 'in hand') client.setQueryData(['retail', 'cash-daily', undefined, '2026-12-26', '2027-01-01'], answer('2026-12-26', '2027-01-01'));
    else vi.spyOn(retail, 'cashDaily').mockImplementation(async ({ from = '', to = '' }) => { await new Promise((done) => { setTimeout(done, 80); }); return answer(from, to) as never; });
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}><CashSummary /></StaffContext.Provider></QueryClientProvider>);
    takeDays('Last 7 days');
    await shows('All', ...SEVEN);
    await still();
    await shows('All', ...SEVEN);
    expect(drill()).toBe(`/branch:${shop}`);
    await go('back');
    expect(crumbs()).toEqual([]);
    expect(titles()).toHaveLength(3);
    vi.restoreAllMocks();
  });
});
