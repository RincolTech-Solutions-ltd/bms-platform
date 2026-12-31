import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { AskError, type AskPage } from '../src/api/ask-for-a-loan';
import type { Me } from '../src/api/client';
import { LendingApiContext } from '../src/api/lending-context';
import type { LoanRequest, LoanRequestsApi } from '../src/api/loan-requests';
import { createMembersMock } from '../src/api/members-mock';
import type { MemberRecord } from '../src/api/members';
import { businessToday, daysBefore } from '../src/api/retail';
import { AskForALoan } from '../src/areas/public/ask-for-a-loan';
import { saveChoice } from '../src/app/theme-mode';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { NewApplicationBody } from '../src/areas/staff/lending/application-form';
import { LoanRequestBody } from '../src/areas/staff/lending/loan-request';
import { LoanRequests } from '../src/areas/staff/lending/loan-requests';
import { LendingGate } from '../src/areas/staff/lending/loans';
import { MemberFromRequest } from '../src/areas/staff/lending/member-form';
import { MembersGate } from '../src/areas/staff/lending/member-ui';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { TourProvider } from '../src/tour/host';
import { layoutRouter } from './router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page a lender's customer opens and the loan requests of its staff (issue #1823), one by `?page=`, for loan-requests.layout.test.ts.
// ?dark=1 has the dark colours, ?font= scales the letters. Nothing is sent; every name, number and amount is invented.

const query = new URLSearchParams(window.location.search);
const which = query.get('page') ?? 'ask';
saveChoice(query.get('dark') === '1' ? 'dark' : 'light');
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const today = businessToday();
const sentOn = (days: number) => `${daysBefore(today, days)}T0${5 + (days % 4)}:12:00Z`;
const NAMES = ['Test Borrower 01', 'Test Borrower With A Rather Long Name 02', 'Test Borrower 03', 'Test Borrower 04', 'Test Borrower 05', 'Test Borrower 06', 'Test Borrower 07', 'Test Borrower 08', 'Test Borrower 09', 'Test Borrower 10'];
const FOR = ['business', 'school_fees', 'agriculture', 'other', 'medical'];
const request = (i: number, over: Partial<LoanRequest> = {}): LoanRequest => ({
  id: `r${i}`, status: 'new', full_name: NAMES[i], phone: `+2567000000${String(i + 1).padStart(2, '0')}`, amount_minor: [500_000, 12_500_000, 300_000, 1_250_000, 80_000][i % 5], currency: 'UGX',
  purpose_category: FOR[i % 5], purpose_text: FOR[i % 5] === 'other' ? 'A sewing machine' : undefined, term_count: [3, 12, 8, 6, 4][i % 5], term_unit: i % 5 === 2 ? 'week' : 'month',
  times_sent: i === 2 ? 3 : 1, first_sent_at: sentOn(i), last_sent_at: sentOn(i), blocked: false, members: [], member_elsewhere: false, ...over,
});
const asMember = { member_id: 'm1', member_no: 'M000201', full_name: NAMES[0], status: 'active' };
const link = 'https://test-lender.example.com/ask-for-a-loan';
const none = ['staff-empty', 'staff-off', 'staff-off-clerk'].includes(which);
const earlier = [
  { sent_at: sentOn(3), full_name: NAMES[0], amount_minor: 200_000, currency: 'UGX', purpose_category: 'business', term_count: 3, term_unit: 'month' },
  { sent_at: sentOn(2), full_name: 'Test Borrower With A Rather Long Name 02', amount_minor: 12_500_000, currency: 'UGX', purpose_category: 'other', purpose_text: 'A sewing machine and the cloth for the first orders', term_count: 12, term_unit: 'month' },
];
const ONE: Record<string, LoanRequest> = {
  'one-changed': request(0, { times_sent: 3, earlier, members: [asMember] }),
  'one-none-active': request(0, { members: [{ ...asMember, status: 'exited' }, { ...asMember, member_id: 'm2', member_no: 'M000202', full_name: NAMES[1], status: 'exited' }] }),
  'one-member': request(0, { members: [asMember] }), 'one-new': request(1), refuse: request(1), application: request(0, { members: [asMember] }), 'member-new': request(0),
  'one-taken': request(0, { status: 'taken', loan_id: 'l1', loan_no: 'LN000207', decided_at: sentOn(0), decided_by_name: 'Test Officer 01', members: [asMember] }),
};

const requests: LoanRequestsApi = {
  list: async (status) => {
    if (which === 'staff-failed') throw new Error('The connection dropped before an answer came back. Check the connection.');
    return { items: none || status !== 'new' ? [] : NAMES.map((_, i) => request(i)) };
  },
  summary: async () => ({ open: !which.startsWith('staff-off'), link, waiting: none ? 0 : NAMES.length }),
  setOpen: async (open) => ({ open, link, waiting: 0 }),
  get: async () => ONE[which] ?? request(0),
  refuse: async () => ({ ...request(1), status: 'refused' }),
  blocked: async () => [{ id: 'b1', phone: '+256700000031' }, { id: 'b2', phone: '+256700000032' }],
  unblock: async () => undefined,
};
const me = {
  user_id: 'u9', full_name: 'Test Owner 01', kind: 'staff', all_branches: true, modules: ['lending'], branches: [{ id: 'b1', code: 'BR1', name: 'Test Branch A' }],
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  permissions: ['lending.loans.read', 'lending.loans.create', 'lending.members.read', 'lending.members.create', 'lending.collateral.read', ...(which === 'staff-off-clerk' ? [] : ['core.settings.manage'])],
} as unknown as Me;
const member = { id: 'm1', branch_id: 'b1', member_no: 'M000201', full_name: NAMES[0], phone_e164: '+256700000001', kyc_status: 'verified', status: 'active', version: 1 } as MemberRecord;
const products = [{ id: 'p1', code: 'TEST-MONTHLY', name: 'Test monthly loan', status: 'active', current_version: { id: 'v1', currency: 'UGX', min_principal_minor: 100_000, max_principal_minor: 50_000_000, min_term_count: 1, max_term_count: 12, term_unit: 'month', interest_method: 'flat', interest_rate_bp: 300, rate_unit: 'per_month' } }];
const applications = { products: async () => products, drafts: async () => [] };
const collateral = { list: async () => ({ items: [] }) };

const OPEN: AskPage = { open: true, business_name: 'Test Lender', currency: 'UGX' };
const FILLED = { name: NAMES[0] as string, phone: '0700 000 001', amount: '500000', purpose: 'other', purposeText: 'A sewing machine', term: '3', unit: 'month' as const };
const dropped = async () => { throw new AskError('Your request was not sent. Check the connection and tap Send again.', 0); };
const PUBLIC: Record<string, () => ReactElement> = {
  ask: () => <AskForALoan load={async () => OPEN} send={dropped} />,
  'ask-filled': () => <AskForALoan load={async () => OPEN} send={dropped} initial={{ draft: FILLED }} />,
  'ask-sent': () => <AskForALoan load={async () => OPEN} initial={{ draft: FILLED, sent: true }} />,
  'ask-closed': () => <AskForALoan load={async () => ({ ...OPEN, open: false })} />,
  'ask-failed': () => <AskForALoan load={async () => { throw new AskError('This page could not be loaded. Check the connection.', 503); }} />,
};
const STAFF: Record<string, [string, () => ReactElement]> = {
  ...Object.fromEntries(['staff', 'staff-empty', 'staff-off', 'staff-off-clerk', 'staff-failed'].map((p) => [p, ['requests', () => <LoanRequests />]])),
  ...Object.fromEntries(['one-member', 'one-new', 'one-changed', 'one-none-active', 'one-taken', 'refuse'].map((p) => [p, ['requests/r1', () => <LoanRequestBody requestId="r1" />]])),
  application: ['applications/new', () => <LendingGate title="New loan application" form><NewApplicationBody memberId="m1" requestId="r0" /></LendingGate>],
  'member-new': ['members/new', () => <MembersGate title="Add a member" form><MemberFromRequest requestId="r0" /></MembersGate>],
};

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['branding'], { display_name: 'Test Lender', logo_url: null, modules: ['lending'] });
const ignore = () => undefined;

const [at, body] = STAFF[which] ?? ['', () => <p>No such page</p>];
const whole = which in PUBLIC ? <div className="app-shell"><div className="app-content">{PUBLIC[which]?.()}</div></div> : (
  <LendingApiContext.Provider value={{ members: createMembersMock(which === 'member-new' ? [] : [member]).api, collateral, applications, requests } as never}>
    <StaffContext.Provider value={{ me, branch: 'b1' }}>
      <TourProvider me={me} saveProgress={false}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout"><div className="nav-layout-main">
          <StaffBar me={me} branch="b1" onBranch={ignore} onSignOut={ignore} />
          {body()}
        </div></div></div></div>
        <StaffTabBar me={me} />
      </TourProvider>
    </StaffContext.Provider>
  </LendingApiContext.Provider>
);
createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterContextProvider router={layoutRouter(which in PUBLIC ? '/ask-for-a-loan' : `/staff/lending/${at}`) as never}>{whole}</RouterContextProvider>
  </QueryClientProvider>,
);
