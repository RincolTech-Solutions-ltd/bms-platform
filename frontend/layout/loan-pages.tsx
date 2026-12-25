import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider } from '@tanstack/react-router';
import type { ComponentType, ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { InsightsTable } from '../src/api/insights';
import type { Investment, InvestmentSchedule, InvestmentStatement } from '../src/api/investments';
import type { ExistingLoansApi } from '../src/api/existing-loans';
import type { Loan, LoanSchedule } from '../src/api/lending';
import type { MemberRecord } from '../src/api/members';
import { createMembersMock } from '../src/api/members-mock';
import { LendingApiContext } from '../src/api/lending-context';
import type { LoanAppraisal } from '../src/api/loan-applications';
import { businessToday, daysBefore, type SaleReturn, type SupplierStatement } from '../src/api/retail';
import type { SavingsStatement } from '../src/api/savings';
import { StaffContext } from '../src/areas/staff/context';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { StaffBar } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { MemberView } from '../src/areas/staff/lending/member-page';
import { MembersGate } from '../src/areas/staff/lending/member-ui';
import { TourProvider } from '../src/tour/host';
import { DrillTable } from '../src/areas/staff/insights/page';
import { AppraiseBody } from '../src/areas/staff/lending/appraise';
import { DecideBody } from '../src/areas/staff/lending/decide';
import { EditApplicationBody, NewRoute as NewApplicationRoute } from '../src/areas/staff/lending/application-form';
import { NewRoute as NewCollateralRoute } from '../src/areas/staff/lending/collateral-form';
import { ExistingLoansPage } from '../src/areas/staff/lending/existing-loans';
import { InvestmentScheduleTable } from '../src/areas/staff/lending/investment';
import { StatementTable as CertificateStatement } from '../src/areas/staff/lending/investment-certificate';
import { LoanView } from '../src/areas/staff/lending/loan';
import { borrowerOf } from '../src/areas/staff/lending/loan-top';
import { LendingGate } from '../src/areas/staff/lending/loans';
import { StatementTable } from '../src/areas/staff/lending/savings-statement';
import { CreditNoteView } from '../src/areas/staff/retail/credit-note';
import { SupplierStatementView } from '../src/areas/staff/retail/supplier-statement';
import { layoutRouter, matchedRouter } from './router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The pages loan-pages.layout.test.ts lays out in a real browser (issue #1405), one by `?page=`: the four loan pages, the late
// loans, and the statements whose tables gave way to rows on a phone; and the three forms that start a record (issue #1407). ?font=
// scales the root font size as a phone's large text setting does. Long names and eight figure amounts; everything is invented.

const page = new URLSearchParams(window.location.search).get('page') ?? 'decide';
// ?longest=1: every sentence a decision can carry over the choices, at its longest.
document.documentElement.style.fontSize = `${16 * Number(new URLSearchParams(window.location.search).get('font') ?? '1')}px`;
const longest = new URLSearchParams(window.location.search).get('longest') === '1';
const today = businessToday();
const day = (n: number) => daysBefore(today, -n);
const NAME = new URLSearchParams(window.location.search).get('name') ?? 'Test Borrower With A Rather Long Name 01';
const BIG = 38_805_600;

const me = {
  user_id: 'u9', full_name: 'Test Manager 01', kind: 'staff', all_branches: true, modules: ['lending', 'retail'], branches: [{ id: 'b1', code: 'BR1', name: 'Test Branch A' }, { id: 'b2', code: 'BR2', name: 'Test Branch B' }],
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  permissions: ['lending.loans.read', 'lending.members.read', 'lending.loans.approve', 'lending.loans.appraise', 'lending.loans.create', 'lending.repayments.create', 'lending.loans.renew_request', 'lending.loans.write_off_request', 'core.payments.collect', 'lending.charges.waive_request', 'lending.insights.read', 'lending.collateral.read', 'lending.collateral.manage', 'lending.loans.bring_in'],
} as unknown as Me;

// The member page draws savings, investments and what an officer may change as well (issue #1514).
if (page === 'member') me.permissions = [...(me.permissions ?? []), 'lending.savings.read', 'lending.investments.read', 'lending.members.update'];
// ?page=pay-out: an approved loan and a person who may pay it out, for the double tap (issue #1506).
if (page === 'pay-out') me.permissions = [...(me.permissions ?? []), 'lending.disbursements.request'];
if (longest) me.permission_scopes = Object.fromEntries((me.permissions ?? []).map((p) => [p, { all_branches: false, branch_ids: ['b1'] }])) as Me['permission_scopes'];

const parts = Array.from({ length: 6 }, (_, i) => ({ no: i + 1, due_date: day(30 * (i + 1)), principal_minor: BIG / 6, interest_minor: 1_164_168, fee_minor: 0, total_minor: BIG / 6 + 1_164_168 }));
const loan = (status: string): Loan => ({
  id: 'l1', loan_no: 'LN000207', branch_id: 'b1', member_id: 'm1', member_no: 'M000201', member_name: NAME, product_code: 'TEST-MONTHLY', product_id: 'p1', status, currency: 'UGX',
  requested_principal_minor: BIG, requested_term_count: 6, approved_principal_minor: status === 'active' ? BIG : undefined, term_unit: 'month', interest_rate_bp: 300, rate_unit: 'per_month', interest_method: 'flat',
  purpose_category: 'business', purpose_text: 'Two dryers, a chair and stock for the salon before the end of the year holidays', provisional_schedule: parts, guarantors: [], collateral: [],
  created_by: 'u1', submitted_by: 'u1', submitted_at: `${day(-4)}T08:00:00Z`, appraised_by: longest ? 'u9' : 'u2', version: 3,
  balances: { total_outstanding_minor: BIG, principal_outstanding_minor: BIG, interest_outstanding_minor: 0, arrears_minor: 11_174_400, days_past_due: 132, next_due_date: day(-132), total_paid_minor: 0, disbursed_on: day(-160), maturity_date: day(40) },
});
const schedule: LoanSchedule = {
  currency: 'UGX',
  items: parts.map((p, i) => ({ no: p.no, due_date: day(30 * i - 132), principal_due_minor: p.principal_minor, interest_due_minor: p.interest_minor, fees_due_minor: 0, total_due_minor: p.total_minor, total_paid_minor: i === 1 ? 1_000_000 : 0, outstanding_minor: p.total_minor - (i === 1 ? 1_000_000 : 0), interest_outstanding_minor: p.interest_minor, fees_outstanding_minor: 0, status: i < 5 ? 'overdue' : 'pending' })),
  totals: { principal_due_minor: BIG, interest_due_minor: 6_985_008, fees_due_minor: 0, total_due_minor: 45_790_608, total_paid_minor: 1_000_000, outstanding_minor: 44_790_608 },
};
const appraisal: LoanAppraisal = {
  id: 'a1', loan_id: 'l1', score: 68, band: 'B', recommendation: 'approve', flags: ['EXISTING_LOAN_IN_ARREARS', 'NEW_MEMBER'],
  components: { repayment_history: { points: 15, max: 40 } as never, affordability: { points: 28, max: 30 } as never }, declared_monthly_income_minor: 8_000_000, monthly_obligations_minor: 0, created_at: `${day(-3)}T08:00:00Z`,
};
const products = [{ id: 'p1', code: 'TEST-MONTHLY', name: 'Test monthly loan', active: true, current_version: { id: 'v1', currency: 'UGX', min_principal_minor: 100_000, max_principal_minor: 50_000_000, min_term_count: 1, max_term_count: 12, term_unit: 'month', repayment_frequency: 'monthly', interest_method: 'flat', interest_rate_bp: 300, rate_unit: 'per_month', guarantors_required: 1, collateral_required: false } }];
const existing = {
  goLive: async () => ({ go_live_date: today }), list: async () => [], products: async () => products,
  // What a check answers, so a tap on Check can be followed by another; data-recorded says how many loans a tap recorded.
  check: async () => ({
    currency: 'UGX', schedule: [1, 2, 3].map((no) => ({ no, due_date: day(30 * no - 60), principal_due_minor: BIG, interest_due_minor: BIG, paid_minor: 0, unpaid_minor: BIG, status: 'overdue' })),
    position: { total_outstanding_minor: BIG, principal_outstanding_minor: BIG, arrears_minor: BIG, days_past_due: 32, next_due_date: day(30), total_paid_minor: 0, settled: false },
  }),
  record: async () => {
    document.documentElement.dataset.recorded = String(Number(document.documentElement.dataset.recorded ?? 0) + 1);
    return { loan_no: 'LN000101' };
  },
} as unknown as ExistingLoansApi;
const applications = {
  get: async () => loan(page === 'appraise' ? 'submitted' : page === 'edit' ? 'draft' : 'appraised'),
  appraisals: async () => [appraisal],
  owing: async () => ({ items: longest ? [
    ...['v', 'x'].map((id) => ({ id, status: 'active', currency: 'UGX', total_outstanding_minor: BIG, days_late_now: 132 })), { id: 'y', status: 'approved', currency: 'UGX', approved_principal_minor: BIG },
    ...['w', 'z'].map((id) => ({ id, status: 'written_off', currency: 'UGX' })),
  ] : [{ id: 'x', status: 'active', currency: 'UGX', total_outstanding_minor: BIG, days_past_due: 132 }, { id: 'y', status: 'approved', currency: 'UGX', approved_principal_minor: BIG }],
    covers: { count: longest ? 2 : 3, of: 3, every: !longest, open_only: false, branch_closed: false, people: 'everyone' } }),
  products: async () => products, product: async () => ({ id: 'p1', versions: [] }), drafts: async () => [], history: async () => [],
};
const member = { id: 'm1', branch_id: 'b1', member_no: 'M000201', full_name: NAME, phone_e164: '+256700000021', kyc_status: 'verified', status: 'active', version: 1 };
const members = createMembersMock([member as MemberRecord]).api;
const collateral = { list: async () => ({ items: [] }) };

const late: InsightsTable = {
  key: 'arrears', title: 'Loans in arrears', currency: 'UGX', truncated: false,
  columns: [['loan_no', 'Loan', 'text'], ['member_no', 'Member', 'text'], ['member_name', 'Name', 'text'], ['days_past_due', 'Days past due', 'days'], ['bucket', 'Bucket', 'text'], ['arrears_minor', 'Arrears', 'money'], ['principal_outstanding_minor', 'Principal outstanding', 'money'], ['officer', 'Officer', 'text'], ['loan_id', 'Loan id', 'id'], ['phone', 'Phone', 'phone']].map(([key, label, kind]) => ({ key, label, kind })),
  rows: Array.from({ length: 8 }, (_, i) => [`LN00020${i}`, `M00020${i}`, NAME, '132', 'over_90', String(BIG), String(BIG), 'Test Officer 01', `l${i}`, '+256700000021']),
};
const statement: SavingsStatement = {
  account_id: 's1', account_no: 'SV000101', member_name: NAME, member_no: 'M000201', product_name: 'Test savings', currency: 'UGX', from: day(-90), to: today, opening_balance_minor: BIG,
  lines: [{ seq: 1, value_date: day(-20), description: 'Deposit by mobile money', receipt_no: 'RC-BR1-000123', credit_minor: BIG, balance_minor: 2 * BIG }, { seq: 2, value_date: day(-9), description: 'Withdrawal', receipt_no: 'VC-BR1-000124', debit_minor: BIG, balance_minor: BIG }],
  total_debits_minor: BIG, total_credits_minor: BIG, closing_balance_minor: BIG,
};
const investmentSchedule: InvestmentSchedule = { currency: 'UGX', total_return_minor: BIG, periods: [1, 2, 3].map((n) => ({ period_no: n, period_end: day(30 * n), opening_balance_minor: BIG, return_minor: 1_164_168, cumulative_return_minor: 1_164_168 * n, payout: n === 1, status: n === 1 ? 'paid' : 'pending' })) };
const certificate: InvestmentStatement = { investment: { currency: 'UGX' } as Investment, lines: [1, 2].map((n) => ({ transaction: { id: `t${n}`, value_date: day(-30 * n), txn_type: 'return_accrual', receipt_no: 'RC-BR1-000123', amount_minor: BIG }, principal_balance_minor: BIG, return_payable_minor: BIG })) };
const note: SaleReturn = {
  id: 'r1', credit_note_no: 'CN-BR1-000012', returned_on: today, branch_id: 'b1', sale_id: 's1', sale_no: 'SA-BR1-000321', status: 'completed', total_minor: BIG, account_credit_minor: BIG,
  lines: [{ id: 'rl1', product_id: 'i1', description: 'Test inverter battery 200Ah deep cycle', qty: '2', reason: 'damaged', disposition: 'restock', restock_branch_id: 'b1', line_total_minor: BIG }],
} as unknown as SaleReturn;
const supplier: SupplierStatement = { from: day(-30), to: today, opening_minor: BIG, closing_minor: BIG, lines: [{ date: day(-10), kind: 'restock', increase_minor: BIG, balance_minor: 2 * BIG }] } as unknown as SupplierStatement;

const frame = (title: string, body: ReactElement) => <main className="rt ln"><h1>{title}</h1>{body}</main>;
const PAGES: Record<string, () => ReactElement> = {
  decide: () => <DecideBody loanId="l1" />,
  appraise: () => <AppraiseBody loanId="l1" />,
  edit: () => <EditApplicationBody loanId="l1" />,
  application: () => <LendingGate title={borrowerOf(loan('submitted'), 'Loan')}><LoanView loan={loan('submitted')} memberName={NAME} phone="+256700000021" /></LendingGate>,
  loan: () => <LendingGate title={borrowerOf(loan('active'), 'Loan')}><LoanView loan={loan('active')} memberName={NAME} phone="+256700000021" /></LendingGate>,
  'pay-out': () => <LendingGate title={borrowerOf(loan('approved'), 'Loan')}><LoanView loan={{ ...loan('approved'), approved_principal_minor: BIG, approved_term_count: 6 }} memberName={NAME} phone="+256700000021" /></LendingGate>,
  member: () => <MembersGate title={NAME}><MemberView member={member as MemberRecord} /></MembersGate>,
  late: () => frame('Late loans', <DrillTable table={late} />),
  savings: () => frame('Statement', <StatementTable s={statement} />),
  investment: () => frame('Investment', <><h2 id="iv-schedule">Schedule</h2><InvestmentScheduleTable schedule={investmentSchedule} /></>),
  certificate: () => frame('Certificate', <CertificateStatement statement={certificate} />),
  credit: () => frame('Credit note', <CreditNoteView note={note} nameOf={() => 'Test Branch A'} />),
  existing: () => <ExistingLoansPage api={existing} />,
  supplier: () => frame('Supplier statement', <SupplierStatementView statement={supplier} />),
};

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['lending', 'loan', 'l1', 'schedule'], schedule);
client.setQueryData(['lending', 'loan', 'l1', 'transactions'], []);

// What the member page reads first (issue #1514): two running loans, one of them late, an application, savings and an investment.
const running = (id: string, no: string, late: number) => ({ id, loan_no: no, branch_id: 'b1', member_id: 'm1', status: 'active', currency: 'UGX', approved_principal_minor: BIG, total_outstanding_minor: BIG, days_late_now: late, next_due_date: day(late > 0 ? -late : 18) });
const some = new URLSearchParams(window.location.search).get('loans') ?? '2';
const memberLoans = some === '0' ? [] : [running('l1', 'LN000207', 132), ...(some === '1' ? [] : [running('l2', 'LN000209', 0)]), { id: 'l3', loan_no: 'LN000210', branch_id: 'b1', member_id: 'm1', status: 'submitted', currency: 'UGX', requested_principal_minor: BIG }, { id: 'l4', loan_no: 'LN000101', branch_id: 'b1', member_id: 'm1', status: 'closed', currency: 'UGX', approved_principal_minor: BIG }];
if (page === 'member') {
  client.setQueryData(['lending', 'loans', 'member', 'm1'], { items: memberLoans });
  client.setQueryData(['lending', 'loans', 'positions', ['m1']], some === '0' ? [] : [{ member_id: 'm1', currency: 'UGX', loans: Number(some), owed_minor: Number(some) * BIG, days_past_due: 132 }]);
  client.setQueryData(['lending', 'loan', 'l1'], loan('active'));
  client.setQueryData(['lending', 'loan', 'l2'], { ...loan('active'), id: 'l2', loan_no: 'LN000209', balances: { ...loan('active').balances, arrears_minor: 0, days_past_due: 0 } });
  client.setQueryData(['lending', 'loan', 'l2', 'schedule'], { currency: 'UGX', items: [{ no: 1, due_date: day(18), outstanding_minor: 1_164_168, total_due_minor: 1_164_168, status: 'pending' }] });
  client.setQueryData(['savings', 'accounts', 'member', 'm1'], { items: [{ id: 's1', account_no: 'SV000101', product_name: 'Test savings', status: 'active', balance_minor: BIG, currency: 'UGX' }] });
  client.setQueryData(['lending', 'investments', 'member', 'm1'], { items: [{ id: 'i1', account_no: 'IV000101', product_name: 'Test fixed investment', status: 'active', principal_minor: BIG, return_available_minor: 1_164_168, maturity_date: day(90), currency: 'UGX' }] });
}

// The pages of one loan and one member stand under the staff area's own bar (issue #1432); the rest are drawn alone, as before.
const AT: Record<string, string> = { decide: 'loans/l1/decide', appraise: 'loans/l1/appraise', edit: 'loans/l1/edit', application: 'loans/l1', loan: 'loans/l1', 'pay-out': 'loans/l1', member: 'members/m1', existing: 'existing-loans', 'new-application': 'applications/new', 'new-collateral': 'collateral/new' };
// These read the member from the address, which needs a route that is matched.
const READS_ADDRESS: Record<string, ComponentType> = { 'new-application': NewApplicationRoute.options.component as ComponentType, 'new-collateral': NewCollateralRoute.options.component as ComponentType };
const at = AT[page] && `/staff/lending/${AT[page]}`;
const ignore = () => undefined;
client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'layout' });
client.setQueryData(['branding'], { display_name: 'Test Lender', logo_url: null });

function Page() {
  const Reads = READS_ADDRESS[page];
  const body = Reads ? <Reads /> : PAGES[page]?.() ?? <p>No such page</p>;
  if (!at) return <div className="app-content">{body}</div>;
  return (
    <TourProvider me={me} saveProgress={false}>
      <div className="app-shell"><div className="app-content"><div className="nav-layout">
        {/* On a laptop the side menu takes its room, and the bar is held to the bottom of the window beside it. */}
        {page === 'member' && window.innerWidth >= 720 && <div className="side-nav" />}
        <div className="nav-layout-main">
        <StaffBar me={me} branch="b1" onBranch={ignore} onSignOut={ignore} />
        {body}
      </div></div></div></div>
      <StaffTabBar me={me} />
    </TourProvider>
  );
}

const whole = (
  <LendingApiContext.Provider value={{ members, collateral, applications } as never}>
    <StaffContext.Provider value={{ me, branch: null }}><Page /></StaffContext.Provider>
  </LendingApiContext.Provider>
);
createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    {at && READS_ADDRESS[page] ? <RouterProvider router={matchedRouter(at, () => whole) as never} /> : <RouterContextProvider router={layoutRouter(at || '/staff/lending') as never}>{whole}</RouterContextProvider>}
  </QueryClientProvider>,
);
