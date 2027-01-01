// @vitest-environment jsdom
import { says } from '../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from '../../components/amounts-test-kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { businessToday, retail } from '../../api/retail';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { StaffContext } from './context';
import { HomeCards, LENDING_APPROVALS, homeParts, homeSummaryQuery } from './home-cards';
import { STAFF_SECTIONS } from './menu';

// Home's card per module (issue #471): Shop and Lending for a business with both, only its own card for a business with one, and
// each figure only for the permissions its endpoint requires; the shop's summary cards after the Shop card (issue #485), all read
// from the one Home summary. Every figure and name is fabricated.

const calls = { home: vi.fn(), board: vi.fn(), summary: vi.fn(), approvals: vi.fn(), brief: vi.fn(), ask: vi.fn() };

vi.mock('../../api/ask-business', async (original) => {
  const real = await original<typeof import('../../api/ask-business')>();
  return { ...real, askBusiness: { ...real.askBusiness, status: (...a: unknown[]) => calls.ask(...a) } };
});

vi.mock('../../api/advisor', async (original) => {
  const real = await original<typeof import('../../api/advisor')>();
  return { ...real, advisor: { ...real.advisor, brief: (...a: unknown[]) => calls.brief(...a) } };
});

vi.mock('../../api/retail-analytics', async (original) => {
  const real = await original<typeof import('../../api/retail-analytics')>();
  return { ...real, retailAnalytics: { ...real.retailAnalytics, home: (...a: unknown[]) => calls.home(...a) } };
});
vi.mock('../../api/retail-orders', async (original) => {
  const real = await original<typeof import('../../api/retail-orders')>();
  return { ...real, retailOrders: { ...real.retailOrders, board: (...a: unknown[]) => calls.board(...a) } };
});
vi.mock('../../api/lending', async (original) => {
  const real = await original<typeof import('../../api/lending')>();
  return { ...real, lending: { ...real.lending, homeSummary: (...a: unknown[]) => calls.summary(...a) } };
});
vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof import('../../api/client')>()),
  listPendingApprovals: (...a: unknown[]) => calls.approvals(...a),
}));

const LENDING = ['lending.loans.read', 'lending.members.read', 'core.approvals.read'];
const admin = mockMe('admin');
const both = { ...admin, permissions: [...(admin.permissions ?? []), ...LENDING], modules: ['lending', 'retail'] } as unknown as Me;
const lender = { ...both, permissions: LENDING, modules: ['lending'] } as unknown as Me;

function show(me: Me, branch: string | null = me.branches?.[0]?.id ?? null) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch }}>
          <HomeCards />
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const BACKEND = join(process.cwd(), '../backend/src/main/');

/** The migrations in the order they run. */
function migrations(): string {
  const dir = join(BACKEND, 'resources/db/migration');
  const version = (f: string) => Number(/^V(\d+)/.exec(f)?.[1] ?? Infinity);
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort((a, b) => version(a) - version(b)).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
}

/** A seeded role's permissions as a new tenant gets them: the grants of the migrations, less what a later one takes away (V74). */
function seeded(role: string): string[] {
  const step = new RegExp(`\\('${role}',\\s*'([a-z_.]+)'\\)|DELETE FROM role_permissions\\s+WHERE role_key = '${role}'\\s+AND permission_key IN \\(([^)]*)\\)`, 'g');
  const found = new Set<string>();
  for (const [, granted, taken] of migrations().matchAll(step)) {
    if (granted) found.add(granted);
    for (const [, gone] of (taken ?? '').matchAll(/'([a-z_.]+)'/g)) found.delete(gone as string);
  }
  return [...found];
}

/** The TYPE of every approval action the backend's lending packages register. */
function lendingActionTypes(): string[] {
  const types: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.java')) {
        const java = readFileSync(path, 'utf8');
        const type = /static final String TYPE = "([a-z_]+)"/.exec(java);
        if (/implements\s+[\w.,\s]*ApprovalAction/.test(java) && type) types.push(type[1] as string);
      }
    }
  };
  walk(join(BACKEND, 'java/com/rincoltech/bms/lending'));
  return types;
}

const card = (name: string) => screen.queryByRole('article', { name });
const today = () => screen.queryByRole('region', { name: 'Your shop today' });

const HOME = {
  date: '2026-10-23',
  currency: 'UGX',
  week_from: '2026-10-19',
  sales_today: { sales_minor: 125_000, sale_count: 7 },
  takings: {
    total_minor: 98_000,
    methods: [
      { method: 'cash', amount_minor: 60_000, sales_minor: 50_000, payments_minor: 10_000, fees_minor: 0, out_minor: 0 },
      { method: 'mobile_money', amount_minor: 35_000, sales_minor: 35_000, payments_minor: 0, fees_minor: 0, out_minor: 0 },
      { method: 'bank', amount_minor: 3_000, sales_minor: 0, payments_minor: 3_000, fees_minor: 0, out_minor: 0 },
    ],
  },
  credit_owed: { owed_minor: 450_000, customers: 3, sales: 5, oldest_due_date: '2026-10-02' },
  top_items: {
    today: [
      { item_id: 'i1', code: 'T-1', label: 'Test Sugar 1kg', unit: 'bag', qty: '4.000', sales_minor: 24_000 },
      { item_id: 'i2', code: 'T-2', label: 'Test Soap', unit: 'bar', qty: '1.500', sales_minor: 3_000 },
    ],
    week: [{ item_id: 'i3', code: 'T-3', label: 'Test Rice 5kg', unit: 'bag', qty: '12.000', sales_minor: 300_000 }],
  },
  branches: [
    { branch_id: 'b1', name: 'Test Shop One', sales_minor: 100_000, sale_count: 5 },
    { branch_id: 'b2', name: 'Test Shop Two', sales_minor: 0, sale_count: 0 },
  ],
  low_stock: 3,
  open_orders: 4,
};

/** What the server answers a session without retail.sale.all_sellers: no money parts. */
const NO_MONEY = { date: HOME.date, currency: 'UGX', week_from: HOME.week_from, low_stock: 3, open_orders: 4 };

beforeEach(() => {
  calls.home.mockResolvedValue(HOME);
  calls.board.mockResolvedValue({ ordered: 2, packed: 1, out_for_delivery: 1, delivered_today: 5 });
  calls.summary.mockResolvedValue({ currency: 'UGX', due_today_count: 4, due_today_minor: 340_000, in_arrears_count: 2, in_arrears_minor: 910_000 });
  // The inbox answers only the action types asked for, as the server does.
  calls.approvals.mockResolvedValue({ items: [{ action_type: 'loan_disbursement' }, { action_type: 'savings_withdrawal' }] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the Home cards (issue #471)', () => {
  it('shows today in the shop and a Lending card for a business with both modules', async () => {
    show(both);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText(/7 sales/)).toBeTruthy();
    expect(within(shop).getByText('3 items are low on stock')).toBeTruthy();
    expect(within(shop).getByText('4 orders are open')).toBeTruthy();
    const lend = card('Lending') as HTMLElement;
    expect(await within(lend).findByText('4 loans')).toBeTruthy();
    expect(lend.textContent).toContain('2 loans');
    expect(lend.textContent).toContain('910,000');
    // Two lending requests wait; the inbox is asked for the lending action types only.
    expect(within(lend).getByRole('link', { name: '2' }).getAttribute('href')).toBe('/staff/approvals');
    expect(calls.approvals).toHaveBeenCalledWith(expect.anything(), LENDING_APPROVALS);
    // What needs somebody counts every request, of the shop and of the lending (issue #1511).
    expect(within(shop).getByRole('link', { name: /^2 approvals are waiting/ }).getAttribute('href')).toBe('/staff/approvals');
    // One read for every shop figure, and none of the orders board.
    expect(calls.home).toHaveBeenCalledTimes(1);
    expect(calls.board).not.toHaveBeenCalled();
    const order = Array.from(document.querySelectorAll('.home-card')).map((c) => c.getAttribute('aria-labelledby'));
    // One branch is chosen in the header, so there is no line per shop.
    expect(order).toEqual(['home-takings', 'home-top', 'home-credit', 'home-lending']);
    expect(calls.home).toHaveBeenCalledWith(both.branches?.[0]?.id, expect.anything());
  });

  it('opens with one line to ask the business, over the brief, for a lender who is offered it (issue #1393)', async () => {
    calls.ask.mockResolvedValue({ on: true, left: 40, examples: ['Who is late now?'], covers: 'Test Branch' });
    calls.brief.mockResolvedValue({ label: 'Your morning brief', as_of: '2026-12-22T05:05:00Z', summary: 'No loan is running and no application is waiting.', points: [], note: 'Test note.' });
    show({ ...lender, permissions: [...LENDING, 'lending.advisor.use', 'lending.insights.read'] } as unknown as Me);
    const box = await screen.findByRole('textbox', { name: 'Ask your business' });
    const brief = await screen.findByRole('region', { name: 'Your morning brief' });
    expect(document.querySelector('.home-cards')?.firstElementChild?.contains(box)).toBe(true);
    expect(box.compareDocumentPosition(brief) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // It follows the branch chosen at the top.
    expect(calls.ask).toHaveBeenCalledWith(lender.branches?.[0]?.id);
  });

  it('opens with the morning brief for a lender whose role has it, and asks for none otherwise (issue #1377)', async () => {
    calls.ask.mockResolvedValue({ on: false, reason: 'off', text: '', left: 0, examples: [] });
    calls.brief.mockResolvedValue({ label: 'Your morning brief', as_of: '2026-12-22T05:05:00Z', summary: 'No loan is running and no application is waiting.', points: [], note: 'Test note.' });
    show({ ...lender, permissions: [...LENDING, 'lending.advisor.use', 'lending.insights.read'] } as unknown as Me);
    await screen.findByText('No loan is running and no application is waiting.');
    const brief = screen.getByRole('region', { name: 'Your morning brief' });
    // Where asking the business is not offered nothing of it is drawn, and the brief is the first card.
    expect(document.querySelector('.home-cards > :not(:empty)')?.contains(brief)).toBe(true);
    cleanup();
    calls.brief.mockClear();
    show(lender);
    await screen.findByRole('article', { name: 'Lending' });
    expect(calls.brief).not.toHaveBeenCalled();
  });

  it('shows only the Lending card to a lending business, and asks nothing of retail', async () => {
    show(lender);
    expect(await screen.findByRole('article', { name: 'Lending' })).toBeTruthy();
    expect(today()).toBeNull();
    expect(calls.home).not.toHaveBeenCalled();
    expect(calls.board).not.toHaveBeenCalled();
  });

  it('shows only the shop to a retail business, and asks nothing of lending', async () => {
    show(admin as unknown as Me);
    expect(await screen.findByRole('region', { name: 'Your shop today' })).toBeTruthy();
    expect(card('Lending')).toBeNull();
    expect(calls.summary).not.toHaveBeenCalled();
    expect(calls.approvals).not.toHaveBeenCalledWith(expect.anything(), LENDING_APPROVALS);
  });

  it('tells whoever may sell that Sell works offline, and nobody else (issue #763)', async () => {
    show(admin as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(within(shop).getByText('Sell works offline too: your sales send when you are back online.')).toBeTruthy();
    cleanup();
    const watcher = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.sale.create') } as unknown as Me;
    show(watcher);
    const theirs = await screen.findByRole('region', { name: 'Your shop today' });
    expect(within(theirs).queryByText(/Sell works offline/)).toBeNull();
  });

  it('leaves out each figure the session may not see', async () => {
    // A seller sees only their own sales (ADR-055), so no shop-wide total, no stock count and no orders board without the orders permission.
    const seller = { ...both, permissions: ['retail.sale.create', 'retail.sale.read', 'lending.loans.read'] } as unknown as Me;
    show(seller);
    const lend = await screen.findByRole('article', { name: 'Lending' });
    expect(within(lend).queryByText('Waiting for approval')).toBeNull();
    expect(await within(lend).findByText('In arrears')).toBeTruthy();
    // Issue #707: In arrears carries its help tip.
    expect(within(lend).getByRole('button', { name: 'More about In arrears' })).toBeTruthy();
    expect(within(today() as HTMLElement).queryByText('Sold today')).toBeNull();
    expect(within(today() as HTMLElement).queryByText(/low on stock|orders? (?:is|are) open/)).toBeNull();
    expect(calls.home).not.toHaveBeenCalled();
    expect(calls.approvals).not.toHaveBeenCalled();
    cleanup();
    calls.summary.mockClear();
    const approver = { ...both, permissions: ['core.approvals.read'], modules: ['lending'] } as unknown as Me;
    show(approver);
    const only = await screen.findByRole('article', { name: 'Lending' });
    expect(within(only).queryByText('Due today')).toBeNull();
    expect(calls.summary).not.toHaveBeenCalled();
  });

  it('says so when a figure cannot be loaded, and keeps the others', async () => {
    calls.summary.mockRejectedValue(new Error('down'));
    show(both);
    const lend = await screen.findByRole('article', { name: 'Lending' });
    expect((await within(lend).findAllByText('Could not load')).length).toBe(2);
    expect(await within(lend).findByRole('link', { name: '2' })).toBeTruthy();
  });

  it('asks the inbox for exactly the approval actions the lending module registers', () => {
    const types = lendingActionTypes();
    expect(types.length).toBeGreaterThan(5);
    expect([...LENDING_APPROVALS].sort()).toEqual(types.sort());
  });

  it.each(['cashier', 'loan_officer'])('gives the seeded %s the whole Lending card and nothing of a shop', async (role) => {
    const permissions = seeded(role);
    expect(permissions).toContain('lending.loans.read');
    show({ ...both, permissions, permission_scopes: undefined } as unknown as Me);
    const lend = await screen.findByRole('article', { name: 'Lending' });
    expect(await within(lend).findByText('4 loans')).toBeTruthy();
    expect(within(lend).getByText('In arrears')).toBeTruthy();
    expect(await within(lend).findByRole('link', { name: '2' })).toBeTruthy();
    expect(today()).toBeNull();
    expect(calls.home).not.toHaveBeenCalled();
    expect(calls.board).not.toHaveBeenCalled();
  });

  it('shows only the open orders to a session with retail.order.manage alone', async () => {
    show({ ...admin, permissions: ['retail.order.manage'], permission_scopes: undefined } as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('4 orders are open')).toBeTruthy();
    expect(within(shop).queryByText('Sold today')).toBeNull();
    expect(within(shop).queryByText(/low on stock/)).toBeNull();
    expect(calls.home).not.toHaveBeenCalled();
  });

  it('shows the sales but not the stock count to a session without retail.stock.read', async () => {
    show({ ...admin, permissions: ['retail.sale.read', 'retail.sale.all_sellers'], permission_scopes: undefined } as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText(/7 sales/)).toBeTruthy();
    expect(within(shop).queryByText(/low on stock/)).toBeNull();
    expect(within(shop).queryByText(/orders are open/)).toBeNull();
  });

  it('asks for the shop total only in a branch where the session sees every seller (ADR-055)', async () => {
    const [a, b] = (admin.branches ?? []).map((x) => x.id as string);
    const scope = (ids: string[]) => ({ all_branches: false, branch_ids: ids });
    const partial = {
      ...admin,
      permissions: ['retail.sale.read', 'retail.sale.all_sellers', 'retail.order.manage'],
      permission_scopes: { 'retail.sale.read': scope([a as string, b as string]), 'retail.sale.all_sellers': scope([a as string]), 'retail.order.manage': scope([a as string, b as string]) },
    } as unknown as Me;
    // In branch b the summary is still read for the open orders, the server leaves the money out, and no money card is drawn.
    calls.home.mockResolvedValue(NO_MONEY);
    show(partial, b as string);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('4 orders are open')).toBeTruthy();
    expect(within(shop).queryByText('Sold today')).toBeNull();
    expect(card('Takings today')).toBeNull();
    expect(calls.home).toHaveBeenCalledWith(b, expect.anything());
    cleanup();
    calls.home.mockResolvedValue(HOME);
    show(partial, a as string);
    expect(await screen.findByText(/7 sales/)).toBeTruthy();
    expect(calls.home).toHaveBeenCalledWith(a, expect.anything());
  });

  it('shows the stock count only in a branch where the session reads stock', async () => {
    const [a, b] = (admin.branches ?? []).map((x) => x.id as string);
    const scope = (ids: string[]) => ({ all_branches: false, branch_ids: ids });
    const partial = {
      ...admin,
      permissions: ['retail.sale.read', 'retail.sale.all_sellers', 'retail.stock.read'],
      permission_scopes: { 'retail.sale.read': scope([a as string, b as string]), 'retail.sale.all_sellers': scope([a as string, b as string]), 'retail.stock.read': scope([a as string]) },
    } as unknown as Me;
    show(partial, b as string);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText(/7 sales/)).toBeTruthy();
    expect(within(shop).queryByText(/low on stock/)).toBeNull();
    cleanup();
    show(partial, a as string);
    expect(await within(await screen.findByRole('region', { name: 'Your shop today' })).findByText(/low on stock/)).toBeTruthy();
  });

  it('heads the Lending card with the icon of its heading in the side menu (issue #483)', async () => {
    show(both);
    await screen.findByRole('article', { name: 'Lending' });
    // The shop has no card of its own since issue #1511; its summary cards carry no icon.
    const cards = screen.getAllByRole('article').filter((c) => !c.classList.contains('home-summary'));
    const sections = STAFF_SECTIONS.filter((s) => s.label !== 'Shop');
    expect(cards.map((c) => c.querySelector('h2')?.textContent)).toEqual(sections.map((s) => s.label));
    expect(cards.map((c) => c.querySelector('h2 svg')?.outerHTML)).toEqual(sections.map((s) => renderToStaticMarkup(<>{s.icon}</>)));
  });

  it('stacks the cards in one column on a 360px phone: two need at least 576px', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/ui/surfaces.css'), 'utf8');
    const rule = /\.home-cards \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, (\d+)px\), 1fr\)\)/.exec(css);
    expect(rule).not.toBeNull();
    expect(2 * Number(rule?.[1]) + 16).toBeGreaterThan(360 - 2 * 16);
  });
});

describe('today on Home (issue #1511)', () => {
  const rows = (shop: HTMLElement) => within(within(shop).getByRole('list', { name: 'Needs your attention' })).getAllByRole('listitem').map((li) => li.textContent ?? '');

  it('says what was sold first, then the four jobs, then what needs somebody, closing the day last', async () => {
    show(admin as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    await within(shop).findByText('7 sales so far');
    expect(shop.querySelector('.key-figure-value')?.textContent).toBe('UGX 125,000');
    const quick = within(shop).getByRole('list', { name: 'Quick buttons' });
    await waitFor(() => expect(within(quick).getAllByRole('link').map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Sell', '/staff/retail/sale'], ['Buy stock', '/staff/retail/restock'], ['Expense', '/staff/retail/expenses/new'], ['Count', '/staff/retail/stocktake'],
    ]));
    const order = [shop.querySelector('.key-figure'), quick, within(shop).getByRole('list', { name: 'Needs your attention' }), card('Takings today')];
    for (let i = 1; i < order.length; i++) expect((order[i - 1] as Element).compareDocumentPosition(order[i] as Element) & Node.DOCUMENT_POSITION_FOLLOWING, `${i}`).toBeTruthy();
    const said = rows(shop);
    expect(said[0]).toContain('Some customers are late to pay');
    expect(said[0]).toContain('3 customers owe UGX 450,000. The oldest was due 2 Oct 2026.');
    expect(said[1]).toContain('3 items are low on stock');
    expect(said[2]).toContain('4 orders are open');
    expect(said.at(-1)).toContain('Close the day');
    expect(within(shop).getByRole('link', { name: /^Close the day/ }).getAttribute('href')).toBe('/staff/retail/close-day');
  });

  it('never calls credit late that is not due yet, and says so when nothing needs anybody', async () => {
    calls.home.mockResolvedValue({ ...HOME, credit_owed: { ...HOME.credit_owed, oldest_due_date: businessToday() }, low_stock: 0, open_orders: 0 });
    calls.approvals.mockResolvedValue({ items: [] });
    show(admin as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('Nothing needs you now')).toBeTruthy();
    expect(within(shop).queryByText(/late to pay/)).toBeNull();
  });

  it('does not say nothing needs anybody while it cannot know', async () => {
    calls.home.mockRejectedValue(new Error('down'));
    show(admin as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('Not everything could be checked')).toBeTruthy();
    expect(within(shop).queryByText('Nothing needs you now')).toBeNull();
    expect(within(shop).getByText('Could not load', { selector: '.key-figure-value' })).toBeTruthy();
  });

  it('says a seller their own sales of today, and only the jobs they may do', async () => {
    const mine = vi.spyOn(retail, 'salesSummary').mockResolvedValue({ items: [{ key: businessToday(), from: businessToday(), to: businessToday(), sales_count: 2, total_minor: 30_000 }] } as never);
    show({ ...admin, permissions: ['retail.sale.create', 'retail.sale.read'], permission_scopes: undefined } as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('You sold today')).toBeTruthy();
    expect(within(shop).getByText('2 sales so far')).toBeTruthy();
    expect(mine).toHaveBeenCalledTimes(1);
    expect((await within(within(shop).getByRole('list', { name: 'Quick buttons' })).findAllByRole('link')).map((l) => l.textContent)).toEqual(['Sell']);
    expect(within(shop).queryByRole('link', { name: /^Close the day/ })).toBeNull();
  });
});

describe('Home for every seeded shop role, alone and together (review of #1557)', () => {
  const MAY: Record<string, string[]> = {
    retail_sales: ['Count', 'Sell'],
    retail_till: ['Expense', 'Close the day'],
    retail_storekeeper: ['Count'],
    retail_purchasing: ['Buy stock'],
    retail_supervisor: ['Count'],
    branch_manager: ['Count'],
    // On top of another role, and only to see: no job of its own (issue #1652).
    retail_costs: [],
  };
  const JOBS = ['Sell', 'Buy stock', 'Expense', 'Count', 'Close the day'];
  const PAIRS = [['retail_sales', 'retail_till'], ['retail_sales', 'retail_storekeeper'], ['retail_storekeeper', 'retail_purchasing'], ['retail_storekeeper', 'retail_till'], ['retail_supervisor', 'retail_till'], ['retail_sales', 'retail_supervisor'], ['retail_sales', 'retail_costs'], ['retail_supervisor', 'retail_costs']];

  it('knows every role the migrations give a shop right, whatever its name; the administrator has them all', () => {
    const holders = [...migrations().matchAll(/\('([a-z_]+)',\s*'retail\.[a-z_.]+'\)/g)].map((m) => m[1]);
    // demo_shop is the demo's own, an administrator without staff (V168).
    expect([...new Set(holders)].filter((r) => r !== 'tenant_admin' && r !== 'demo_shop').sort()).toEqual(Object.keys(MAY).sort());
  });

  it.each([...Object.keys(MAY).filter((r) => MAY[r]?.length).map((r) => [r]), ...PAIRS])('%s %s has its own jobs on Home and the way to the shop', async (...roles) => {
    const named = roles.filter((r): r is string => typeof r === 'string' && r in MAY);
    vi.spyOn(retail, 'salesSummary').mockResolvedValue({ items: [] } as never);
    show({ ...admin, permissions: [...new Set(named.flatMap(seeded))], permission_scopes: undefined } as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    const links = () => within(shop).getAllByRole('link').map((l) => l.textContent ?? '');
    await waitFor(() => { for (const job of new Set(named.flatMap((r) => MAY[r] ?? []))) expect(links().some((l) => l.startsWith(job)), job).toBe(true); });
    expect(within(shop).getByRole('list', { name: 'Quick buttons' })).toBeTruthy();
    // Issue #1876: the link names the page it opens, Retail, as the tab says.
    expect(within(shop).getByRole('link', { name: /^Open Retail/ }).getAttribute('href')).toBe('/staff/retail');
    // Nothing they may not do is offered.
    const may = new Set(named.flatMap((r) => MAY[r] ?? []));
    for (const job of JOBS.filter((j) => !may.has(j))) expect(links().some((l) => l.startsWith(job)), `no ${job}`).toBe(false);
  });

  it('says that the figure of a seller is loading, or could not be loaded', async () => {
    const seller = { ...admin, permissions: seeded('retail_sales'), permission_scopes: undefined } as unknown as Me;
    const read = vi.spyOn(retail, 'salesSummary').mockReturnValue(new Promise(() => undefined));
    show(seller);
    const at = { selector: '.key-figure-value' };
    expect(await screen.findByText('Loading', at)).toBeTruthy();
    cleanup();
    read.mockRejectedValue(new Error('down'));
    show(seller);
    expect(await screen.findByText('Could not load', at)).toBeTruthy();
  });
});

describe('the shop summary cards (issue #485)', () => {
  const text = (name: string) => (card(name) as HTMLElement).textContent ?? '';

  it('splits today\'s takings by cash, mobile money and any other way, with the total', async () => {
    show(both);
    const takings = await screen.findByRole('article', { name: 'Takings today' });
    expect(await within(takings).findByText('Cash')).toBeTruthy();
    expect(within(takings).getByText('Mobile money')).toBeTruthy();
    expect(within(takings).getByText('Bank')).toBeTruthy();
    expect(takings.textContent).toContain('60,000');
    expect(takings.textContent).toContain('35,000');
    expect(takings.textContent).toContain('98,000');
    // The admin may close the till, so the card opens the cash summary.
    expect(within(takings).getByRole('link').getAttribute('href')).toBe('/staff/retail/cash-summary');
  });

  it('names a way of paying it does not know Other, never its raw key (#489)', async () => {
    calls.home.mockResolvedValue({ ...HOME, takings: { total_minor: 1_000, methods: [{ method: 'test_wallet', amount_minor: 1_000, sales_minor: 1_000, payments_minor: 0, fees_minor: 0, out_minor: 0 }] } });
    show(both);
    const takings = await screen.findByRole('article', { name: 'Takings today' });
    expect(await within(takings).findByText('Other')).toBeTruthy();
    expect(takings.textContent).not.toContain('test_wallet');
  });

  it('offers the takings only where the cash book is read in every branch the money covers, as the server checks (#489)', () => {
    const [a, b] = (admin.branches ?? []).map((x) => x.id as string);
    const scope = (ids: string[]) => ({ all_branches: false, branch_ids: ids });
    const scoped = (cashbook: string[]) => ({
      ...admin,
      permissions: ['retail.sale.read', 'retail.sale.all_sellers', 'retail.cashbook.read', 'retail.till.close'],
      permission_scopes: {
        'retail.sale.read': scope([a as string, b as string]), 'retail.sale.all_sellers': scope([a as string, b as string]),
        'retail.cashbook.read': scope(cashbook), 'retail.till.close': scope(cashbook),
      },
    } as unknown as Me);
    const one = scoped([a as string]);
    expect(homeParts(one, a as string).takings).toBe(true);
    expect(homeParts(one, b as string).takings).toBe(false);
    expect(homeParts(one, null).takings).toBe(false);
    expect(homeParts(scoped([a as string, b as string]), null).takings).toBe(true);
    const noTill = { ...one, permissions: ['retail.sale.read', 'retail.sale.all_sellers', 'retail.cashbook.read'] } as unknown as Me;
    expect(homeParts(noTill, a as string).takings).toBe(false);
    // No branch in view at all: nothing to be covered, so no Takings card.
    expect(homeParts({ ...scoped([a as string, b as string]), branches: [] } as unknown as Me, null).takings).toBe(false);
  });

  it('shows what customers owe, how many, and the oldest due date, linking to credit control', async () => {
    show(both);
    const credit = await screen.findByRole('article', { name: 'Customers who owe' });
    expect(await within(credit).findByText('3 customers')).toBeTruthy();
    expect(credit.textContent).toContain('450,000');
    expect(credit.textContent).toContain('2 Oct 2026');
    expect(within(credit).getByRole('link').getAttribute('href')).toBe('/staff/retail/credit-control');
  });

  it('lists the top items of today and switches to this week', async () => {
    show(both);
    const top = await screen.findByRole('article', { name: 'Top items' });
    expect(await within(top).findByText(/Test Sugar 1kg/)).toBeTruthy();
    expect(top.textContent).toContain('4 bag');
    expect(top.textContent).toContain('1.5 bar');
    expect(within(top).getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(top).getByRole('button', { name: 'This week' }));
    expect(within(top).getByText(/Test Rice 5kg/)).toBeTruthy();
    expect(within(top).queryByText(/Test Sugar 1kg/)).toBeNull();
    expect(within(top).getByRole('button', { name: 'This week' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(top).getByRole('link').getAttribute('href')).toBe('/staff/retail/sales-analysis');
    // The switch reads nothing more: both lists came in the one summary.
    expect(calls.home).toHaveBeenCalledTimes(1);
  });

  it('gives one line per shop over All branches to a session that sees more than one', async () => {
    show(both, 'all');
    const lines = await screen.findByRole('article', { name: 'Each shop today' });
    const items = await within(lines).findAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('Test Shop One'), expect.stringContaining('Test Shop Two')]);
    expect(items[0]?.textContent).toContain('100,000');
    expect(items[0]?.textContent).toContain('5 sales');
    expect(items[1]?.textContent).toContain('No sales yet');
    expect(within(lines).getByRole('link', { name: 'Open Retail' }).getAttribute('href')).toBe('/staff/retail');
    expect(calls.home).toHaveBeenCalledWith(undefined, expect.anything());
  });

  it('draws no line per shop for a session that sees one branch, or when the server leaves the lines out', async () => {
    const [a] = (admin.branches ?? []).map((x) => x.id as string);
    const oneShop = {
      ...both,
      permission_scopes: { 'retail.sale.all_sellers': { all_branches: false, branch_ids: [a] }, 'retail.sale.read': { all_branches: false, branch_ids: [a] }, 'retail.cashbook.read': { all_branches: false, branch_ids: [a] } },
    } as unknown as Me;
    show(oneShop, 'all');
    expect(await screen.findByRole('article', { name: 'Takings today' })).toBeTruthy();
    expect(card('Each shop today')).toBeNull();
    cleanup();
    calls.home.mockResolvedValue({ ...HOME, branches: undefined });
    show(both, 'all');
    await screen.findByText(/7 sales/);
    expect(card('Each shop today')).toBeNull();
  });

  it('shows no money card to a role without the money permission, and still the stock count and the orders', async () => {
    calls.home.mockResolvedValue(NO_MONEY);
    show({ ...admin, permissions: ['retail.sale.create', 'retail.sale.read', 'retail.stock.read', 'retail.order.manage'], permission_scopes: undefined } as unknown as Me);
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('3 items are low on stock')).toBeTruthy();
    expect(within(shop).getByText('4 orders are open')).toBeTruthy();
    expect(within(shop).queryByText('Sold today')).toBeNull();
    for (const name of ['Takings today', 'Customers who owe', 'Top items', 'Each shop today']) expect(card(name)).toBeNull();
    expect(calls.home).toHaveBeenCalledTimes(1);
    expect(calls.board).not.toHaveBeenCalled();
  });

  it('says plainly when nothing was taken, nobody owes and nothing sold', async () => {
    calls.home.mockResolvedValue({
      ...HOME,
      sales_today: { sales_minor: 0, sale_count: 0 },
      takings: { total_minor: 0, methods: [{ method: 'cash', amount_minor: 0, sales_minor: 0, payments_minor: 0, fees_minor: 0, out_minor: 0 }, { method: 'mobile_money', amount_minor: 0, sales_minor: 0, payments_minor: 0, fees_minor: 0, out_minor: 0 }] },
      credit_owed: { owed_minor: 0, customers: 0, sales: 0 },
      top_items: { today: [], week: [] },
    });
    show(both);
    expect(await screen.findByText('No money taken yet today.')).toBeTruthy();
    expect(text('Customers who owe')).toContain('No customer owes you money.');
    expect(text('Top items')).toContain('Nothing sold yet today.');
    fireEvent.click(within(card('Top items') as HTMLElement).getByRole('button', { name: 'This week' }));
    expect(text('Top items')).toContain('Nothing sold yet this week.');
  });

  it('takes a card away when the server leaves its part out, rather than saying there is nothing', async () => {
    // The session's own view says it may see the money, yet the server answers without it (scopes changed since sign-in).
    calls.home.mockResolvedValue(NO_MONEY);
    show(both, 'all');
    const shop = await screen.findByRole('region', { name: 'Your shop today' });
    expect(await within(shop).findByText('3 items are low on stock')).toBeTruthy();
    expect(within(shop).queryByText('Sold today')).toBeNull();
    for (const name of ['Takings today', 'Customers who owe', 'Top items', 'Each shop today']) expect(card(name)).toBeNull();
    expect(screen.queryByText('No money taken yet today.')).toBeNull();
    expect(screen.queryByText('No customer owes you money.')).toBeNull();
    cleanup();
    // One part missing takes only its own card.
    calls.home.mockResolvedValue({ ...HOME, credit_owed: undefined });
    show(both);
    expect(await screen.findByRole('article', { name: 'Takings today' })).toBeTruthy();
    await screen.findByText('Cash');
    expect(card('Customers who owe')).toBeNull();
  });

  it('draws no Takings card for a session that sees everybody\'s sales but not the cash summary', async () => {
    const supervisor = { ...admin, permissions: ['retail.sale.read', 'retail.sale.all_sellers', 'retail.stock.read'], permission_scopes: undefined } as unknown as Me;
    calls.home.mockResolvedValue({ ...HOME, takings: undefined });
    show(supervisor);
    expect(card('Takings today')).toBeNull();
    expect(await screen.findByRole('article', { name: 'Customers who owe' })).toBeTruthy();
    expect(card('Takings today')).toBeNull();
  });

  it('does not say nothing was taken when money came in and went out again', async () => {
    calls.home.mockResolvedValue({
      ...HOME,
      takings: { total_minor: 0, methods: [{ method: 'cash', amount_minor: 0, sales_minor: 500, payments_minor: 0, fees_minor: 0, out_minor: 500 }, { method: 'mobile_money', amount_minor: 0, sales_minor: 0, payments_minor: 0, fees_minor: 0, out_minor: 0 }] },
    });
    show(both);
    const takings = await screen.findByRole('article', { name: 'Takings today' });
    expect(await within(takings).findByText('Cash')).toBeTruthy();
    expect(within(takings).queryByText('No money taken yet today.')).toBeNull();
  });

  it('says so in each card when the summary cannot be loaded', async () => {
    calls.home.mockRejectedValue(new Error('down'));
    show(both);
    const takings = await screen.findByRole('article', { name: 'Takings today' });
    expect(await within(takings).findByText('Could not load')).toBeTruthy();
    expect(text('Customers who owe')).toContain('Could not load');
  });
});

describe('what the cards of Home cover (issue #1401)', () => {
  const lendingOwner = { ...lender, permissions: [...LENDING, 'lending.advisor.use', 'lending.insights.read'] } as unknown as Me;
  const every = { count: 3, of: 3, every: true, open_only: false, branch_closed: false, people: 'everyone' };
  const town = { ...every, count: 1, every: false, branch: 'Town Shop' };
  const loans = { date: businessToday(), currency: 'UGX', due_today_count: 0, due_today_minor: 0, in_arrears_count: 1, in_arrears_minor: 420_000 };
  const brief = { label: 'Your morning brief', as_of: new Date().toISOString(), summary: '', points: [{ code: 'late', happening: 'UGX 420,000 is late on 1 loan.', why: 'Test why.', action: 'Call them', link: null }], note: 'Test note.' };
  const covers = (name: string) => [...screen.getByRole('article', { name }).querySelectorAll('.covers')].map((c) => c.textContent);

  it('asks for the late total of the brief and of the Lending card over the same branches', async () => {
    calls.brief.mockResolvedValue(brief);
    calls.summary.mockResolvedValue({ ...loans, covers: every });
    calls.approvals.mockResolvedValue({ items: [] });
    const one = lendingOwner.branches?.[1]?.id ?? '';
    show(lendingOwner, one);
    expect(await screen.findByText(says('UGX 420,000 is late on 1 loan.'))).toBeTruthy();
    expect(calls.brief).toHaveBeenLastCalledWith([one]);
    expect(calls.summary).toHaveBeenLastCalledWith([one]);
    cleanup();
    show(lendingOwner, 'all');
    expect(await screen.findByText(says('UGX 420,000 is late on 1 loan.'))).toBeTruthy();
    expect(calls.brief).toHaveBeenLastCalledWith(undefined);
    expect(calls.summary).toHaveBeenLastCalledWith(undefined);
    await waitFor(() => expect(covers('Lending')).toEqual(['All branches, as of today', 'Requests you made or may decide']));
  });

  it('tells a loan officer the loans on the card are their own', async () => {
    calls.summary.mockResolvedValue({ ...loans, covers: { ...every, people: 'own' } });
    calls.approvals.mockResolvedValue({ items: [] });
    show(lender, 'all');
    await waitFor(() => expect(covers('Lending')).toEqual(['Your own loans, all branches, as of today', 'Requests you made or may decide']));
  });

  it('gives a supervisor of one shop the money of that shop by name, and their stock count its own shops', async () => {
    calls.home.mockResolvedValue({ ...HOME, covers: town, stock_covers: every, orders_covers: every });
    show(both, 'all');
    await waitFor(() => expect(document.querySelector('[data-tour="home-sold"] .covers')?.textContent).toBe('Town Shop, as of 23 Oct 2026'));
    for (const row of [/low on stock/, /orders? (?:is|are) open/]) expect(within(today() as HTMLElement).getByRole('link', { name: row }).textContent).toContain('All shops');
    // A copy saved on the phone names its own day, never today.
    for (const name of ['Takings today', 'Customers who owe', 'Top items']) expect(covers(name)).toEqual(['Town Shop, as of 23 Oct 2026']);
  });
});

describe('Home summary freshness', () => {
  it('has no freshness window, so Home reads again on every visit and shows a sale just recorded (#544)', () => {
    const me = mockMe('admin');
    expect(homeSummaryQuery(homeParts(me, null), null)).not.toHaveProperty('staleTime');
  });
});
