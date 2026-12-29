import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createBrowserHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { CollateralItem } from '../src/api/collateral';
import type { Investment } from '../src/api/investments';
import type { LoanListItem } from '../src/api/lending';
import { lendingPerformance, performanceKeys, type IncomePeriod } from '../src/api/lending-performance';
import type { MemberListItem } from '../src/api/members';
import { businessToday } from '../src/api/retail';
import type { SavingsAccount } from '../src/api/savings';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { CollateralList } from '../src/areas/staff/lending/collateral';
import { Investments } from '../src/areas/staff/lending/investments';
import { Loans } from '../src/areas/staff/lending/loans';
import { Members } from '../src/areas/staff/lending/members';
import { LendingPerformancePage } from '../src/areas/staff/lending/performance';
import { StaffHome } from '../src/areas/staff/home';
import { RetailHome } from '../src/areas/staff/retail/home';
import { Accounts } from '../src/areas/staff/lending/savings';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { noteFirstVisit } from '../src/whats-new/seen';
import { layoutRouter } from './router';

// The pages lender-lists.layout.test.ts lays out in a real browser (issue #1404): a lender's lists as the staff layout draws them,
// one by ?page=, with the one-row top bar and the lender's tabs, thirty rows each, long names and eight figure amounts among them;
// and How my lending is doing (?page=performance, issue #1418) on a real browser history, since its fault was the router's scroll.
// Everything is invented.

const page = new URLSearchParams(window.location.search).get('page') ?? 'loans';
const base = mockMe('admin');
const me = {
  ...base,
  modules: page === 'shop' ? ['retail'] : ['lending'],
  permissions: page === 'shop' ? base.permissions : ['lending.loans.read', 'lending.loans.create', 'lending.members.read', 'lending.members.create', 'lending.savings.read', 'lending.investments.read', 'lending.collateral.read', 'lending.collateral.manage', 'lending.reports.portfolio'],
  permission_scopes: undefined,
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;

// The line about what is new has a page of its own (whats-new.html).
noteFirstVisit({ ...me, tours: {} });

const N = 30;
const name = (i: number) => (i === 1 ? 'Test Borrower With A Rather Long Name And Another 02' : `Test Borrower ${String(i + 1).padStart(2, '0')}`);
const some = <T,>(of: (i: number) => T): T[] => Array.from({ length: N }, (_, i) => of(i));
const loans = some<LoanListItem>((i) => ({
  id: `l${i}`, loan_no: `LN0002${String(i).padStart(2, '0')}`, member_no: `M0002${i}`, member_name: name(i), currency: 'UGX', status: i < 24 ? 'active' : 'appraised',
  total_outstanding_minor: i === 0 ? 38_805_600 : 450_000 + i * 10_000, requested_principal_minor: 1_000_000, days_past_due: i < 12 ? 132 - i * 10 : 0, next_due_date: '2026-12-01',
}));
const members = some<MemberListItem>((i) => ({ id: `m${i}`, member_no: `M0002${String(i).padStart(2, '0')}`, full_name: name(i), kyc_status: i === 2 ? 'pending_verification' : 'verified', status: 'active', is_blacklisted: false, branch_id: 'b1' }));
const accounts = some<SavingsAccount>((i) => ({ id: `s${i}`, account_no: `SV0001${String(i).padStart(2, '0')}`, member_name: name(i), member_no: `M0002${i}`, product_name: 'Ordinary savings', status: 'active', balance_minor: 38_805_600, currency: 'UGX' }));
const investments = some<Investment>((i) => ({ id: `i${i}`, account_no: `IV0001${String(i).padStart(2, '0')}`, member_name: name(i), member_no: `M0002${i}`, status: 'active', principal_minor: 38_805_600, currency: 'UGX', maturity_date: '2027-01-08' }));
const collateral = some<CollateralItem>((i) => ({ id: `c${i}`, description: `Test plot ${i + 1} beside the main road`, reference_no: `T-${i}`, collateral_type: 'land_title', custody_status: 'in_custody', owner_name: name(i), collateral_value_minor: 38_805_600, currency: 'UGX' }));

const period = (start: string, end: string): IncomePeriod => ({
  start, end, interest_minor: 1_000_000, fees_minor: 100_000, penalties_minor: 0, gross_minor: 1_100_000, recovered_minor: 0, written_off_minor: 0, expenses_minor: 0, net_minor: 1_100_000 + Number(start.slice(5, 7)) * 10_000,
  collected_minor: 0, disbursed_minor: 0, disbursed_loans: 0,
});
// window.hold() keeps every answer back until window.answer(), as a slow line does (review of #1745).
let held: Promise<void> | null = null;
let answer = () => {};
Object.assign(window, { hold: () => { held = new Promise((done) => { answer = done; }); }, answer: () => { answer(); held = null; } });
const afterHold = async <T,>(of: T): Promise<T> => { await held; return of; };
Object.assign(lendingPerformance, {
  periods: (grain: string, range: { from?: string; to?: string }) => afterHold({
    grain, from: range.from ?? '2025-01-01', to: range.to ?? '2026-12-23', currency: 'UGX', total: period('2026-01-01', '2026-12-23'),
    rows: grain === 'year' ? [period('2025-01-01', '2025-12-31'), period('2026-01-01', '2026-12-23')]
      : grain === 'month' ? Array.from({ length: 12 }, (_, i) => period(`2026-${String(i + 1).padStart(2, '0')}-01`, `2026-${String(i + 1).padStart(2, '0')}-28`))
        : Array.from({ length: 4 }, (_, i) => period(`2026-06-${String(i * 7 + 1).padStart(2, '0')}`, `2026-06-${String(i * 7 + 7).padStart(2, '0')}`)),
  }),
  statement: (range: { from?: string; to?: string }) => afterHold({ from: range.from ?? '2025-01-01', to: range.to ?? '2026-12-23', currency: 'UGX', figures: period('2026-01-01', '2026-12-23'), expense_kinds: [], arrears_now_minor: 0, arrears_now_loans: 0 }),
});
const card = (branch_id: string | null, branch: string | null) => ({ branch_id, name: branch, principal_outstanding_minor: 12_000_000, interest_expected_minor: 2_400_000, to_collect_minor: 14_400_000, par30_minor: 0, par30_bp: 0, active_loans: 40, active_borrowers: 38, collected_this_month_minor: 0, arrears_minor: 0, arrears_loans: 0 });

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const once = (of: object) => ({ pages: [of], pageParams: [undefined] });
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['branding'], { display_name: 'Test Lender', logo_url: null });
client.setQueryData(['lending', 'loans', ALL_BRANCHES, '', 'live'], once({ items: loans, next_cursor: 'more', totals: [{ currency: 'UGX', loans: 240, owed_minor: 388_056_000, late_loans: 12, late_minor: 111_744_000 }],
  as_of: businessToday(), covers: { count: 2, of: 2, every: true, open_only: false, branch_closed: false, people: 'everyone' } }));
client.setQueryData(['members', 'list', ALL_BRANCHES, '', ''], once({ items: members }));
client.setQueryData(['lending', 'loans', 'positions', members.slice(0, 25).map((m) => m.id)], members.slice(0, 20).map((m, i) => ({ member_id: m.id, currency: 'UGX', loans: 1, owed_minor: 38_805_600, days_past_due: i < 5 ? 132 : 0 })));
client.setQueryData(['lending', 'loans', 'positions', members.slice(25).map((m) => m.id)], []);
client.setQueryData(['savings', 'accounts', ALL_BRANCHES, '', ''], once({ items: accounts }));
client.setQueryData(['lending', 'investments', ALL_BRANCHES, '', '', ''], once({ items: investments }));
client.setQueryData(['collateral', 'list', ALL_BRANCHES, '', ''], once({ items: collateral }));
client.setQueryData(performanceKeys.cards(undefined), { as_of: '2026-12-23', currency: 'UGX', together_label: 'all', together: card(null, null), branches: [card('b1', 'Hillside'), card('b2', 'Riverside')] });

const PAGES: Record<string, { at: string; draw: () => ReactElement }> = {
  loans: { at: '/staff/lending', draw: () => <Loans /> },
  members: { at: '/staff/lending/members', draw: () => <Members /> },
  savings: { at: '/staff/lending/savings', draw: () => <Accounts /> },
  investments: { at: '/staff/lending/investments', draw: () => <Investments /> },
  collateral: { at: '/staff/lending/collateral', draw: () => <CollateralList /> },
  home: { at: '/staff', draw: () => <StaffHome /> },
  shop: { at: '/staff/retail', draw: () => <RetailHome /> },
  performance: { at: '/staff/lending/performance', draw: () => <LendingPerformancePage /> },
};
const shown = PAGES[page] ?? { at: '/staff', draw: () => <p>No such page</p> };
const ignore = () => undefined;

function Page() {
  return (
    <StaffContext.Provider value={{ me, branch: ALL_BRANCHES, chooseBranch: ignore }}>
      <TourProvider me={me} saveProgress={false}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout"><div className="nav-layout-main">
          <StaffBar me={me} branch={ALL_BRANCHES} onBranch={ignore} onSignOut={ignore} />
          {shown.draw()}
        </div></div></div></div>
        <StaffTabBar me={me} />
      </TourProvider>
    </StaffContext.Provider>
  );
}

const router = page === 'performance'
  ? createRouter({ routeTree: createRootRoute({ component: Page }), history: createBrowserHistory() })
  : null;

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    {router ? <RouterProvider router={router as never} /> : <RouterContextProvider router={layoutRouter(shown.at) as never}><Page /></RouterContextProvider>}
  </QueryClientProvider>,
);
