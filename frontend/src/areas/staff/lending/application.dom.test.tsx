// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onAPhone, pressSave } from '../../../test-utils/press-save';
import type { CollateralItem } from '../../../api/collateral';
import type { Me } from '../../../api/client';
import type { Loan, LoanListItem } from '../../../api/lending';
import { LendingApiContext } from '../../../api/lending-context';
import { FormError } from '../../../api/lending-forms';
import type { ApplicationsApi, LoanAppraisal, LoanProduct } from '../../../api/loan-applications';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import type { MemberRecord } from '../../../api/members';
import { router as appRouter } from '../../../app/router';
import { exportsClient } from '../../../app/ui/ExportButton';
import { hasUnsavedWork } from '../../../app/unsaved-work';
import { says } from '../../../components/amounts-test-kit';
import { StaffContext } from '../context';
import type { FiguresCover } from '../covers-words';
import { ApplicationForm, EditApplicationBody } from './application-form';
import { blankApplication } from './application-state';
import { KEPT_FOR_MS, dropKeptFor, keptKey, writeKept } from './kept-form';
import { AppraiseBody, AppraiseForm } from './appraise';
import { DecideBody, DecisionForm } from './decide';
import { LoanView } from './loan';
import { Loans } from './loans';

// The loan application, appraisal and decision screens as a person uses them (issue #280 slices 3 and 4, FR-ORG-01 to FR-ORG-07,
// FR-APR-03): what each needs, the words under a field, what each role is offered, and exactly what is sent. Every name, number and
// amount is fabricated.

afterEach(() => {
  cleanup();
  localStorage.clear(); // an unfinished form is kept on the phone (issue #1013): a test never starts from the last one's
});

const BRANCH = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const ME_ID = '00000000-0000-4000-8000-00000000aa01';
const COLLEAGUE = '00000000-0000-4000-8000-00000000aa02';

const staff = (permissions: string[], scope?: Me['permission_scopes']): Me => ({
  user_id: ME_ID, full_name: 'Test Officer 01', kind: 'staff', all_branches: false, modules: ['lending'],
  permissions: ['lending.loans.read', 'lending.members.read', ...permissions], permission_scopes: scope,
  branches: [{ id: BRANCH, code: 'BR1', name: 'Test Branch A' }, { id: OTHER, code: 'BR2', name: 'Test Branch B' }],
});
const OFFICER = staff(['lending.loans.create', 'lending.collateral.read', 'lending.collateral.manage']);
const APPRAISER = staff(['lending.loans.appraise']);
const MANAGER = staff(['lending.loans.approve', 'lending.loans.cancel']);
const READER = staff([]);

const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending'] }) });

const borrower: MemberRecord = { id: '00000000-0000-4000-8000-000000000201', branch_id: BRANCH, member_no: 'M000201', full_name: 'Test Borrower 01', phone_e164: '+256700000021', kyc_status: 'verified', status: 'active', monthly_income_minor: 800_000, currency: 'UGX', version: 1 };
const guarantor: MemberRecord = { id: '00000000-0000-4000-8000-000000000202', branch_id: BRANCH, member_no: 'M000202', full_name: 'Test Guarantor 01', phone_e164: '+256700000022', kyc_status: 'verified', status: 'active', version: 1 };

const product: LoanProduct = {
  id: 'p1', code: 'TEST-MONTHLY', name: 'Test monthly loan', status: 'active',
  current_version: { currency: 'UGX', min_principal_minor: 100_000, max_principal_minor: 5_000_000, min_term_count: 1, max_term_count: 12, default_term_count: 6, term_unit: 'month', interest_rate_bp: 300, rate_unit: 'per_month', interest_method: 'flat', requires_guarantor: false, requires_collateral: false },
};
const strict: LoanProduct = { ...product, id: 'p2', code: 'TEST-SECURED', name: 'Test secured loan', current_version: { ...product.current_version, requires_guarantor: true, requires_collateral: true } };

const plot: CollateralItem = { id: 'c1', branch_id: BRANCH, member_id: borrower.id, collateral_type: 'land_title', description: 'Test plot', custody_status: 'pledged', currency: 'UGX', collateral_value_minor: 3_000_000, version: 1 };
const unvalued: CollateralItem = { id: 'c2', branch_id: BRANCH, member_id: borrower.id, collateral_type: 'household_item', description: 'Test fridge', custody_status: 'pledged', currency: 'UGX', version: 1 };

const loan = (status: string, over: Partial<Loan> = {}): Loan => ({
  id: 'l1', loan_no: 'LN000001', branch_id: BRANCH, member_id: borrower.id, member_no: 'M000201', product_id: 'p1', product_code: 'TEST-MONTHLY', status, currency: 'UGX',
  requested_principal_minor: 1_000_000, requested_term_count: 6, term_unit: 'month', interest_rate_bp: 300, rate_unit: 'per_month', interest_method: 'flat',
  purpose_category: 'business', guarantors: [], collateral: [], provisional_schedule: [{ no: 1, due_date: '2026-12-01', principal_minor: 166_667, interest_minor: 30_000, fee_minor: 0, total_minor: 196_667 }],
  created_by: ME_ID, version: 3, ...over,
});

const appraisal: LoanAppraisal = {
  id: 'a1', loan_id: 'l1', score: 68, band: 'B', recommendation: 'approve', flags: ['NEW_MEMBER'],
  components: { repayment_history: { points: 15, max: 30 } as never, affordability: { points: 28, max: 30 } as never },
  exposure: { own_loans: [] as never, guaranteed_loans: [] as never, linked_party_loans: [] as never }, declared_monthly_income_minor: 800_000, monthly_obligations_minor: 0, created_at: '2026-10-20T08:00:00Z',
};

/** An in-memory application client that records each call, the server's version rule included. */
const EVERY: FiguresCover = { count: 3, of: 3, every: true, open_only: false, branch_closed: false, people: 'everyone' };

function createApplicationsMock(start?: Loan, tightened = false, drafts: LoanListItem[] | Promise<LoanListItem[]> = [], others: LoanListItem[] | (() => Promise<LoanListItem[]>) = [], appraisals: LoanAppraisal[] = [appraisal], covers: FiguresCover | null = EVERY) {
  let current: Loan | undefined = start;
  const calls: { name: string; version?: number; body?: unknown }[] = [];
  let failOnce: { name: string; error: FormError } | null = null;
  // The call goes through on the server but its answer never arrives.
  let loseOnce: string | null = null;
  const step = (name: string, version: number | undefined, body: unknown, apply: (l: Loan) => Loan): Loan => {
    calls.push({ name, version, body });
    if (failOnce?.name === name) {
      const e = failOnce.error;
      failOnce = null;
      throw e;
    }
    if (!current) throw new FormError('Not found.', 404, 'not_found');
    if (version !== current.version) throw new FormError('Changed.', 409, 'version_conflict');
    current = apply({ ...current, version: (current.version ?? 0) + 1 });
    if (loseOnce === name) {
      loseOnce = null;
      throw new FormError('The connection dropped before an answer came back.', 0, 'network');
    }
    return { ...current };
  };
  const api: ApplicationsApi = {
    async products() { return tightened ? [{ ...product, current_version: { ...product.current_version, id: 'v2', max_principal_minor: 500_000 } }, strict] : [product, strict]; },
    // The product was tightened after the draft: v2 lends at most 500,000; the draft was made on v1, which lends up to 5,000,000.
    async product(id) {
      const v1 = { ...product.current_version, id: 'v1' };
      return { ...(id === 'p2' ? strict : product), current_version: { ...v1, id: 'v2', max_principal_minor: 500_000 }, versions: [{ ...v1, id: 'v2', max_principal_minor: 500_000 }, v1] };
    },
    async get() { if (!current) throw new FormError('Not found.', 404, 'not_found'); return { ...current }; },
    async drafts() { return drafts; },
    async owing() { return { items: await (typeof others === 'function' ? others() : others), covers: covers ?? undefined }; },
    async history() { return []; },
    async create(body) {
      calls.push({ name: 'create', body });
      if (failOnce?.name === 'create') { const e = failOnce.error; failOnce = null; throw e; }
      current = loan('draft', { requested_principal_minor: body.requested_principal_minor, requested_term_count: body.requested_term_count ?? 6, purpose_category: body.purpose_category, version: 1 });
      return { ...current };
    },
    async update(_id, version, body) { return step('update', version, body, (l) => ({ ...l, ...body })); },
    async setGuarantors(_id, version, guarantors) { return step('guarantors', version, guarantors, (l) => ({ ...l, guarantors: guarantors.map((g) => ({ ...g, member_no: 'M000202' })) })); },
    async setCollateral(_id, version, collateral) { return step('collateral', version, collateral, (l) => ({ ...l, collateral: collateral.map((p) => ({ ...p, collateral_type: 'land_title', collateral_value_minor: 3_000_000 })) })); },
    async submit(_id, version) { return step('submit', version, undefined, (l) => ({ ...l, status: 'submitted', submitted_by: ME_ID })); },
    async appraise(_id, version, body) { step('appraise', version, body, (l) => ({ ...l, status: 'appraised' })); return appraisal; },
    async appraisals() { return appraisals; },
    async decide(_id, version, body) { return step('decide', version, body, (l) => ({ ...l, status: body.decision === 'approve' ? 'approved' : 'rejected' })); },
    async sendBack(_id, version, note) { return step('send_back', version, note, (l) => ({ ...l, status: 'draft' })); },
    async cancel(_id, version, note) { return step('cancel', version, note, (l) => ({ ...l, status: 'cancelled' })); },
  };
  return { api, calls, failNext: (name: string, error: FormError) => { failOnce = { name, error }; }, loseNext: (name: string) => { loseOnce = name; } };
}

function mount(node: ReactElement, opts: { me?: Me; loan?: Loan; items?: CollateralItem[]; tightened?: boolean; drafts?: LoanListItem[] | Promise<LoanListItem[]>; others?: LoanListItem[] | (() => Promise<LoanListItem[]>); appraisals?: LoanAppraisal[]; covers?: FiguresCover | null } = {}) {
  const applications = createApplicationsMock(opts.loan, opts.tightened, opts.drafts, opts.others, opts.appraisals, opts.covers);
  const members = createMembersMock([borrower, guarantor]);
  const collateral = createCollateralMock(opts.items ?? [plot, unvalued]);
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members: members.api, collateral: collateral.api, applications: applications.api }}>
          <StaffContext.Provider value={{ me: opts.me ?? OFFICER, branch: BRANCH }}>{node}</StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return applications;
}

const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const errorOf = (id: string) => document.getElementById(`${id}-error`)?.textContent ?? '';
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send for appraisal' }));
// A press that the form refused holds its button for two more tasks (BusyButton), as against a quick second tap.
const tick = () => new Promise((r) => setTimeout(r, 20));

describe('the loan application form', () => {
  it('renders the needed fields with a star and the line that explains it', async () => {
    mount(<ApplicationForm />);
    expect(screen.getByText(/are needed\./).textContent).toBe('Fields marked * are needed.');
    expect(screen.getByLabelText(/^Find the member/).getAttribute('aria-required')).toBe('true');
    for (const label of [/^Loan product/, /^Amount asked for \(UGX\)/, /^What the loan is for/]) {
      expect(screen.getByLabelText(label).getAttribute('aria-required'), String(label)).toBe('true');
    }
    expect(await screen.findByRole('option', { name: 'Test monthly loan (TEST-MONTHLY)' })).toBeTruthy();
    // Nothing is marked wrong on a form nobody has tried to send yet.
    expect(screen.queryByText(/Some entries need a look/)).toBeNull();
  });

  it('names what is missing under each field on Send, and the product\'s limits once a field is left', async () => {
    const api = mount(<ApplicationForm />);
    send();
    expect(errorOf('af-member-id')).toMatch(/Choose the member/);
    expect(errorOf('af-product-id')).toMatch(/Choose the loan product/);
    expect(errorOf('af-requested-principal-minor')).toMatch(/how much/);
    expect(errorOf('af-purpose-category')).toMatch(/what the loan is for/);
    expect(api.calls).toEqual([]);
    cleanup();
    mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '50,000');
    expect(errorOf('af-requested-principal-minor')).toBe('');
    fireEvent.blur(screen.getByLabelText(/^Amount asked for/));
    expect(errorOf('af-requested-principal-minor')).toBe('This product lends from UGX 100,000 to UGX 5,000,000.');
    type(/^How long, in months/, '24');
    fireEvent.blur(screen.getByLabelText(/^How long, in months/));
    expect(errorOf('af-requested-term-count')).toBe('This product allows from 1 month to 12 months.');
  });

  it('in a KES business, types and checks the amount in KES before a product is chosen (review of #591)', async () => {
    mount(<ApplicationForm />, { me: { ...OFFICER, tenant_currency: 'KES' } });
    const amount = screen.getByLabelText(/^Amount asked for \(KES\)/);
    expect(amount.getAttribute('inputmode')).toBe('decimal');
    type(/^Amount asked for/, '1,500.50');
    fireEvent.blur(amount);
    expect(errorOf('af-requested-principal-minor')).toBe('');
  });

  it('asks for a guarantor and collateral when the product needs them', async () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByRole('option', { name: /Test secured loan/ });
    type(/^Loan product/, 'p2');
    send();
    expect(errorOf('af-guarantors')).toMatch(/at least one guarantor/);
    expect(errorOf('af-collateral')).toMatch(/needs collateral/);
    // Issue #707: Guarantors carries its help tip, and the group keeps its title alone as its name.
    expect(screen.getByRole('button', { name: 'More about Guarantor' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Guarantors' })).toBeTruthy();
  });

  it('creates the draft, pledges the chosen item, then submits, each with the version the last answer gave', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByText('Test Borrower 01');
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,200,000');
    type(/^How long, in months/, '6');
    type(/^What the loan is for/, 'business');
    // Only an item that is held and valued can secure the loan; the unvalued one is counted, not offered.
    const box = await screen.findByRole('checkbox', { name: /Land title: Test plot, worth UGX 3,000,000/ });
    expect(screen.getByText(/One item is not shown/)).toBeTruthy();
    fireEvent.click(box);
    type(/^Amount of the loan it secures/, '1,500,000');
    send();
    await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['create', 'collateral', 'submit']));
    expect(api.calls[0]?.body).toMatchObject({ member_id: borrower.id, product_id: 'p1', requested_principal_minor: 1_200_000, requested_term_count: 6, purpose_category: 'business' });
    expect(api.calls[1]).toMatchObject({ version: 1, body: [{ collateral_id: 'c1', pledged_value_minor: 1_500_000 }] });
    expect(api.calls[2]).toMatchObject({ version: 2 });
  });

  it('keeps the draft when the submit is refused, says so, and carries on from it on the next press', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,000,000');
    type(/^What the loan is for/, 'business');
    api.failNext('submit', new FormError('The member\'s details have not been checked yet.', 422, 'kyc_not_verified'));
    send();
    expect(await screen.findByText(/saved as draft LN000001, but it was not sent for appraisal\. The member's details have not been checked yet\./)).toBeTruthy();
    send();
    await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['create', 'submit', 'submit']));
    expect(api.calls.filter((c) => c.name === 'create')).toHaveLength(1);
  });

  it('opens the loan when a submit went through but its answer was lost, and sends nothing twice (review of #591)', async () => {
    await router.navigate({ to: '/staff/lending' });
    const api = mount(<ApplicationForm loan={loan('draft')} />, { loan: loan('draft') });
    api.loseNext('submit');
    send();
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/lending/loans/l1'));
    expect(api.calls.map((c) => c.name)).toEqual(['submit']);
  });

  it('adds a guarantor found by searching, and refuses the borrower as their own guarantor', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,000,000');
    type(/^What the loan is for/, 'business');
    fireEvent.click(screen.getByRole('button', { name: 'Add a guarantor' }));
    type(/^Find the guarantor/, 'Guarantor');
    fireEvent.click(await screen.findByRole('button', { name: /Test Guarantor 01/ }));
    type(/^Amount they guarantee/, '400,000');
    send();
    await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['create', 'guarantors', 'submit']));
    expect(api.calls[1]?.body).toEqual([{ member_id: guarantor.id, guaranteed_amount_minor: 400_000, relationship: undefined }]);
  });
});

// JUSTIFICATION-A3: the two tests issue #704 asks for; no existing test covers a member who already has a draft.
describe('a second start for the same member (issue #704)', () => {
  const older: LoanListItem = { id: 'd1', loan_no: 'LN000901', member_id: borrower.id, status: 'draft', created_at: '2026-10-29T17:48:00Z' };
  const newer: LoanListItem = { ...older, id: 'd2', loan_no: 'LN000902', created_at: '2026-10-29T17:58:00Z' };

  // JUSTIFICATION-A3: the round 2 review of #711 asks that the question is brought into view when it appears.
  it('brings the question into view when the draft is found, and announces it', async () => {
    const scroll = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      mount(<ApplicationForm memberId={borrower.id} />, { drafts: [newer] });
      const question = await screen.findByText(/already has a draft loan/);
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      expect(question.getAttribute('role')).toBe('status');
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it('offers to continue the newest draft, as the primary action', async () => {
    mount(<ApplicationForm memberId={borrower.id} />, { drafts: [older, newer] });
    expect(await screen.findByText(/^This member already has a draft loan, LN000902, started .*at \d\d:\d\d\. Continue it\?$/)).toBeTruthy();
    const go = screen.getByRole('link', { name: 'Continue that draft' });
    expect(go.getAttribute('href')).toBe('/staff/lending/loans/d2/edit');
    expect(go.className).toMatch(/rt-primary/);
    expect(screen.getByRole('button', { name: 'Start a new one' }).className).toMatch(/\bbtn\b/);
  });

  // JUSTIFICATION-A3: the test the review of #711 asks for (drafts back late, Send pressed unanswered, no create).
  it('holds Send until the look is back and the question is answered, so nothing is made unseen', async () => {
    let answer: (l: LoanListItem[]) => void = () => {};
    const api = mount(<ApplicationForm memberId={borrower.id} />, { drafts: new Promise((r) => { answer = r; }) });
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,000,000');
    type(/^What the loan is for/, 'business');
    expect(screen.getByText('Looking for this member\'s other drafts.')).toBeTruthy();
    send();
    answer([newer]);
    expect(await screen.findByText('Choose one first: continue that draft, or start a new one.')).toBeTruthy();
    send();
    await tick();
    expect(api.calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Start a new one' }));
    send();
    await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['create', 'submit']));
  });

  it('still starts a new one when asked, and sends it', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />, { drafts: [newer] });
    fireEvent.click(await screen.findByRole('button', { name: 'Start a new one' }));
    expect(screen.queryByText(/already has a draft loan/)).toBeNull();
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,000,000');
    type(/^What the loan is for/, 'business');
    send();
    await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['create', 'submit']));
  });

  // JUSTIFICATION-A3: the round 1 review of #711 asks that Send never makes a second draft with the question unanswered.
  it('sends nothing while the question is unanswered, and says to choose first', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />, { drafts: [newer] });
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,000,000');
    type(/^What the loan is for/, 'business');
    send();
    expect(await screen.findByText('Choose one first: continue that draft, or start a new one.')).toBeTruthy();
    expect(api.calls).toEqual([]);
    expect(screen.getByRole('button', { name: 'Start a new one' }).className).toBe('btn btn-block');
  });
});

describe('changing a draft', () => {
  it('checks the draft against the product version it was made on, as the server does, not a newer one', async () => {
    // The product's current version (in the list and on the detail) now lends at most 500,000.
    const api = mount(<ApplicationForm loan={loan('draft', { product_version_id: 'v1' })} />, { loan: loan('draft', { product_version_id: 'v1' }), tightened: true });
    expect(await screen.findByText(says('UGX 100,000 to UGX 5,000,000'))).toBeTruthy();
    type(/^Amount asked for/, '2,000,000');
    fireEvent.blur(screen.getByLabelText(/^Amount asked for/));
    expect(errorOf('af-requested-principal-minor')).toBe('');
    send();
    await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['update', 'submit']));
    expect(api.calls[0]).toMatchObject({ version: 3, body: { requested_principal_minor: 2_000_000 } });
  });
});

describe('the route gates (applicationSteps on the loaded loan)', () => {
  const scoped = (permission: string) => staff([permission], { [permission]: { all_branches: false, branch_ids: [OTHER] }, 'lending.loans.read': { all_branches: true } });
  const gate = async (node: ReactElement, opts: { me: Me; loan: Loan }, form: string) => {
    mount(node, opts);
    await screen.findByText(/You do not have access/);
    expect(screen.queryByRole('form', { name: form })).toBeNull();
    cleanup();
  };

  // Past or before its time, for a person who may take the step: its status is said, not a right they already have (issue #1412).
  const notNow = async (node: ReactElement, opts: { me: Me; loan: Loan }, form: string, words: string) => {
    cleanup();
    mount(node, opts);
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByRole('form', { name: form })).toBeNull();
    expect(screen.queryByText(/You do not have access/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open the loan' }).getAttribute('href')).toBe('/staff/lending/loans/l1');
  };

  it('opens Change the application only to a creator in the loan\'s branch, on a draft', async () => {
    mount(<EditApplicationBody loanId="l1" />, { loan: loan('draft') });
    expect(await screen.findByRole('form', { name: 'Change the application' })).toBeTruthy();
    cleanup();
    await gate(<EditApplicationBody loanId="l1" />, { me: APPRAISER, loan: loan('draft') }, 'Change the application');
    await gate(<EditApplicationBody loanId="l1" />, { me: scoped('lending.loans.create'), loan: loan('draft') }, 'Change the application');
    await notNow(<EditApplicationBody loanId="l1" />, { me: OFFICER, loan: loan('submitted') }, 'Change the application', 'You cannot change this application now. Its status is: Submitted.');
  });

  it('opens Appraise only to an appraiser in the loan\'s branch, on a submitted or appraised loan', async () => {
    mount(<AppraiseBody loanId="l1" />, { me: APPRAISER, loan: loan('submitted') });
    expect(await screen.findByRole('form', { name: 'Appraise the application' })).toBeTruthy();
    cleanup();
    await gate(<AppraiseBody loanId="l1" />, { me: MANAGER, loan: loan('submitted') }, 'Appraise the application');
    await gate(<AppraiseBody loanId="l1" />, { me: scoped('lending.loans.appraise'), loan: loan('submitted') }, 'Appraise the application');
    await notNow(<AppraiseBody loanId="l1" />, { me: APPRAISER, loan: loan('draft') }, 'Appraise the application', 'You cannot appraise this application now. Its status is: Draft, not sent yet.');
  });

  it('opens the decision only to an approver in the loan\'s branch, on an appraised loan', async () => {
    mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised') });
    expect(await screen.findByRole('form', { name: 'Decide on the application' })).toBeTruthy();
    cleanup();
    await gate(<DecideBody loanId="l1" />, { me: APPRAISER, loan: loan('appraised') }, 'Decide on the application');
    await gate(<DecideBody loanId="l1" />, { me: scoped('lending.loans.approve'), loan: loan('appraised') }, 'Decide on the application');
    await notNow(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('submitted') }, 'Decide on the application', 'You cannot decide on this application now. Its status is: Submitted.');
  });
});

describe('the application on the loan page', () => {
  it('offers Send for appraisal, as the one primary action, only to who may create', () => {
    mount(<LoanView loan={loan('draft')} />);
    const primary = screen.getByRole('button', { name: 'Send for appraisal' });
    expect(primary.className).toMatch(/rt-primary/);
    expect(primary.closest('.mf-savebar')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Change the application' })).toBeTruthy();
    cleanup();
    mount(<LoanView loan={loan('draft')} />, { me: READER });
    expect(screen.queryByRole('button', { name: 'Send for appraisal' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Change the application' })).toBeNull();
    expect(screen.getByText('Draft: not sent for appraisal yet.')).toBeTruthy();
  });

  it('shows an approved loan\'s payments once, with Disburse as its action', async () => {
    mount(<LoanView loan={loan('approved', { approved_principal_minor: 1_000_000, approved_term_count: 6 })} />, { me: staff(['lending.disbursements.request']) });
    expect(screen.getByRole('button', { name: 'Disburse' })).toBeTruthy();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getByText(/Until then, see Payments it would mean above\./)).toBeTruthy();
  });

  it('sends a draft for appraisal with its version', async () => {
    const api = mount(<LoanView loan={loan('draft')} />, { loan: loan('draft') });
    fireEvent.click(screen.getByRole('button', { name: 'Send for appraisal' }));
    await waitFor(() => expect(api.calls).toEqual([{ name: 'submit', version: 3, body: undefined }]));
  });

  it('gives the appraiser Appraise, the manager Decide, Send back and Cancel, and neither to the other', async () => {
    mount(<LoanView loan={loan('submitted')} />, { me: APPRAISER });
    expect(screen.getByRole('link', { name: 'Appraise' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Decide' })).toBeNull();
    cleanup();
    mount(<LoanView loan={loan('appraised')} />, { me: MANAGER });
    expect(screen.getByRole('link', { name: 'Decide' }).className).toMatch(/rt-primary/);
    expect(screen.getByRole('button', { name: 'Send back for changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel the application' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Appraise/ })).toBeNull();
    expect(await screen.findByText('68 of 100')).toBeTruthy();
    expect(screen.getByText('The member joined less than 30 days ago.')).toBeTruthy();
  });

  it('keeps the appraisal on a cancelled application, and marks an appraisal earlier once the application was sent back and sent again', async () => {
    mount(<LoanView loan={loan('cancelled', { cancelled_reason: 'Member withdrew.' })} />, { me: MANAGER });
    expect(await screen.findByText('68 of 100')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Appraisal' })).toBeTruthy();
    cleanup();
    mount(<LoanView loan={loan('submitted')} />, { me: APPRAISER });
    expect(await screen.findByRole('heading', { name: 'Earlier appraisal' })).toBeTruthy();
    expect(screen.getByText(/It no longer stands/)).toBeTruthy();
  });

  it('follows the branch scope of the permission, as the server does', () => {
    mount(<LoanView loan={loan('appraised')} />, { me: staff(['lending.loans.approve'], { 'lending.loans.approve': { all_branches: false, branch_ids: [OTHER] }, 'lending.loans.read': { all_branches: true } }) });
    expect(screen.queryByRole('link', { name: 'Decide' })).toBeNull();
  });

  it('needs a note to send an application back, said under the box', async () => {
    const api = mount(<LoanView loan={loan('appraised')} />, { me: MANAGER, loan: loan('appraised') });
    fireEvent.click(screen.getByRole('button', { name: 'Send back for changes' }));
    const form = screen.getByRole('form', { name: 'Send back for changes' });
    fireEvent.click(form.querySelector('button[type="submit"]') as HTMLButtonElement);
    expect(errorOf('sb-note')).toMatch(/short note/);
    type(/^What needs changing/, 'Add a second guarantor.');
    await tick();
    fireEvent.click(form.querySelector('button[type="submit"]') as HTMLButtonElement);
    await waitFor(() => expect(api.calls).toEqual([{ name: 'send_back', version: 3, body: 'Add a second guarantor.' }]));
  });

  it('lets an officer cancel their own draft but not someone else\'s', () => {
    const officer = staff(['lending.loans.create', 'lending.loans.cancel']);
    mount(<LoanView loan={loan('draft')} />, { me: officer });
    expect(screen.getByRole('button', { name: 'Cancel the application' })).toBeTruthy();
    cleanup();
    mount(<LoanView loan={loan('draft', { created_by: COLLEAGUE })} />, { me: officer });
    expect(screen.queryByRole('button', { name: 'Cancel the application' })).toBeNull();
  });

  it('starts a new application from the loans list only for who may create one', () => {
    mount(<Loans />);
    expect(screen.getByRole('link', { name: 'New loan application' })).toBeTruthy();
    cleanup();
    mount(<Loans />, { me: READER });
    expect(screen.queryByRole('link', { name: 'New loan application' })).toBeNull();
  });

  it('offers Export of every loan on screen, with the status and search chosen (issue #1243 slice 3)', async () => {
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue({ id: 'run-1', export_key: 'lending.export.loans', format: 'xlsx', status: 'queued', file_name: 'Loans.xlsx' });
    const get = vi.spyOn(exportsClient, 'get').mockResolvedValue({ id: 'run-1', export_key: 'lending.export.loans', format: 'xlsx', status: 'queued', file_name: 'Loans.xlsx' });
    try {
      mount(<Loans />);
      fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'active' } });
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(create).toHaveBeenCalledWith('lending.export.loans', 'xlsx', expect.objectContaining({ status: 'active' }));
    } finally {
      create.mockRestore();
      get.mockRestore();
    }
  });
});

describe('appraising', () => {
  it('says the member\'s declared income is used when the box is empty, and sends what was typed in minor units', async () => {
    const api = mount(<AppraiseForm loan={loan('submitted')} />, { me: APPRAISER, loan: loan('submitted') });
    expect(await screen.findByText(/Leave empty to use the income on the member's details, UGX 800,000\./)).toBeTruthy();
    expect(screen.getByText('UGX 196,667')).toBeTruthy();
    type(/^Other payments a month/, '12.5');
    fireEvent.blur(screen.getByLabelText(/^Other payments a month/));
    expect(errorOf('apf-monthly-obligations-minor')).toMatch(/in shillings, with no letters or decimals/);
    type(/^Other payments a month/, '150,000');
    type(/^Notes from the visit/, 'Test shop visited, stock seen.');
    fireEvent.click(screen.getByRole('button', { name: 'Appraise' }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toEqual({ name: 'appraise', version: 3, body: { declared_monthly_income_minor: undefined, monthly_obligations_minor: 150_000, visit_notes: 'Test shop visited, stock seen.' } });
  });
});

describe('deciding', () => {
  // JUSTIFICATION-A3: issue #1405 asks that a decision is never made without the name, what the person owes and what is late.
  it('is headed by the borrower, the amount and the time, then what they already owe and what is late, before Approve (issue #1405)', async () => {
    const other = (over: Partial<LoanListItem>): LoanListItem => ({ id: 'x', status: 'active', currency: 'UGX', total_outstanding_minor: 0, days_past_due: 0, ...over });
    mount(<DecideBody loanId="l1" />, {
      me: MANAGER,
      loan: loan('appraised', { member_name: 'Test Borrower 01', purpose_text: 'More stock' }),
      others: [other({ id: 'a', total_outstanding_minor: 300_000 }), other({ id: 'b', total_outstanding_minor: 150_000, days_past_due: 3, days_late_now: 12 }), other({ id: 'c', status: 'approved', approved_principal_minor: 200_000 }), other({ id: 'd', status: 'written_off' }), other({ id: 'l1', status: 'approved', approved_principal_minor: 1_000_000 })],
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Borrower 01' })).toBeTruthy();
    const top = screen.getByRole('region', { name: 'The application' });
    const owes = await within(top).findByTestId('already-owes');
    expect(top.textContent).toContain('UGX 1,000,000 over 6 months');
    expect(top.textContent).toContain('More stock');
    expect(owes.textContent).toContain('Owes UGX 450,000 on 2 other loans.');
    expect(owes.textContent).toContain('Late now on 1 loan by 12 days.');
    expect(owes.textContent).toContain('UGX 200,000 more is approved, not paid out.');
    expect(owes.textContent).toContain('An earlier loan was written off.');
    const approve = screen.getByRole('radio', { name: 'Approve' });
    expect(top.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(approve.compareDocumentPosition(screen.getByRole('region', { name: 'Appraisal' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says which branches the sum covers for a person of some branches, and never reads a failed look as owing nothing', async () => {
    const scoped = staff(['lending.loans.approve'], { 'lending.loans.read': { all_branches: false, branch_ids: [BRANCH] }, 'lending.loans.approve': { all_branches: false, branch_ids: [BRANCH] } } as Me['permission_scopes']);
    const covers: FiguresCover = { count: 1, of: 3, every: false, open_only: false, branch: 'Town Branch', branch_closed: false, people: 'everyone' };
    mount(<DecideBody loanId="l1" />, { me: scoped, loan: loan('appraised'), covers });
    expect((await screen.findByTestId('already-owes')).textContent).toBe('No other loan running in Town Branch.');
    // An older answer without the name still says whose loan it is, by member number.
    expect(screen.getByRole('heading', { level: 1, name: 'Member M000201' })).toBeTruthy();
    cleanup();
    let down = true;
    mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised'), others: () => (down ? Promise.reject(new Error('down')) : Promise.resolve([])) });
    expect((await screen.findByText(/Could not check what they already owe/)).textContent).toContain('before you decide');
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect((await screen.findByTestId('already-owes')).textContent).toBe('No other loan running.');
    cleanup();
    // The person's rights reach every branch; the answer counted two of three.
    mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised'), covers: { ...covers, count: 2, branch: undefined } });
    expect((await screen.findByTestId('already-owes')).textContent).toBe('No other loan running in 2 of 3 branches.');
    cleanup();
    // An answer that does not say what it covers never reads as every branch (review of #1437).
    mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised'), covers: null });
    expect((await screen.findByTestId('already-owes')).textContent).toBe('No other loan running in the branches you may read.');
  });

  it('holds Approve until it is known what they owe, offline too, and never holds Decline (review of #1417)', async () => {
    let answer: (loans: LoanListItem[]) => void = () => undefined;
    const waiting = mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised'), others: () => new Promise((done) => { answer = done; }) });
    fireEvent.click(await screen.findByRole('radio', { name: 'Approve' }));
    const approve = () => screen.getByRole('button', { name: 'Approve the loan' }) as HTMLButtonElement;
    expect(approve().disabled).toBe(true);
    expect(screen.getByText('Checking what they already owe. You can approve once it is known.')).toBeTruthy();
    fireEvent.submit(screen.getByRole('form', { name: 'Decide on the application' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Decline' }));
    expect((screen.getByRole('button', { name: 'Decline the application' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    answer([]);
    await waitFor(() => expect(approve().disabled).toBe(false));
    expect(waiting.calls).toEqual([]);
    cleanup();
    onlineManager.setOnline(false);
    try {
      mount(<DecisionForm loan={loan('appraised')} appraisal={appraisal} />, { me: MANAGER, loan: loan('appraised') });
      expect(screen.getByRole('alert').textContent).toContain('There is no connection, so what they already owe cannot be known now.');
      fireEvent.click(screen.getByRole('radio', { name: 'Approve' }));
      expect(approve().disabled).toBe(true);
      // The way on is beside the button too: the one at the top may be scrolled away by then.
      expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(2);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('writes the appraisal\'s warnings out where Approve is chosen, and brings them on the screen', async () => {
    const brought = vi.fn();
    Element.prototype.scrollIntoView = brought;
    mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised'), appraisals: [{ ...appraisal, flags: ['LINKED_PARTY_IN_ARREARS', 'COLLATERAL_BELOW_PRODUCT_MINIMUM'] }] });
    const top = await screen.findByRole('region', { name: 'The application' });
    expect(top.textContent).toContain('The score suggests: Approve. 2 warnings.');
    expect(screen.queryByRole('note', { name: 'Before you approve' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    const warnings = screen.getByRole('note', { name: 'Before you approve' });
    expect(warnings.textContent).toContain('A guarantor or a linked member has a loan more than 30 days behind.');
    expect(warnings.textContent).toContain('The collateral covers less of the loan than the product needs.');
    expect(brought).toHaveBeenCalledTimes(1);
    expect(brought.mock.instances[0]).toBe(warnings);
    expect(warnings.compareDocumentPosition(screen.getByLabelText(/^Amount to lend/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says plainly when an application marked appraised has no appraisal to read, on the decision and on the loan', async () => {
    mount(<DecideBody loanId="l1" />, { me: MANAGER, loan: loan('appraised'), appraisals: [] });
    expect((await screen.findByText(/no appraisal to show for it/)).textContent).toContain('marked as appraised');
    expect(screen.queryByText(/No appraisal is on record/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Appraisal' })).toBeNull();
    cleanup();
    mount(<LoanView loan={loan('appraised')} />, { me: MANAGER, loan: loan('appraised'), appraisals: [] });
    expect(await screen.findByText(/no appraisal to show for it/)).toBeTruthy();
  });

  it('heads Appraise and Change the application with the borrower, the amount and the time (issue #1405)', async () => {
    const named = { member_name: 'Test Borrower 01' };
    mount(<AppraiseBody loanId="l1" />, { me: APPRAISER, loan: loan('submitted', named) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Borrower 01' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'The application' }).textContent).toContain('UGX 1,000,000 over 6 months');
    cleanup();
    mount(<EditApplicationBody loanId="l1" />, { loan: loan('draft', named) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Borrower 01' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'The application' }).textContent).toContain('UGX 1,000,000 over 6 months');
  });

  it('switches Approve off, with the reason, for whoever sent or appraised the application, and leaves Decline (FR-APR-03)', () => {
    mount(<DecisionForm loan={loan('appraised', { submitted_by: COLLEAGUE, appraised_by: ME_ID })} appraisal={appraisal} />, { me: MANAGER });
    expect((screen.getByRole('radio', { name: 'Approve' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('radio', { name: 'Decline' }) as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByText(/You appraised this application, so someone else must approve it/)).toBeTruthy();
  });

  it('needs a choice, and a reason to decline, each said under its field', async () => {
    const api = mount(<DecisionForm loan={loan('appraised')} appraisal={appraisal} />, { me: MANAGER, loan: loan('appraised') });
    fireEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    expect(errorOf('dc-decision')).toMatch(/Choose Approve or Decline/);
    fireEvent.click(screen.getByRole('radio', { name: 'Decline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decline the application' }));
    expect(errorOf('dc-note')).toMatch(/Say why/);
    type(/^Reason/, 'Income too low for this amount.');
    await tick();
    fireEvent.click(screen.getByRole('button', { name: 'Decline the application' }));
    await waitFor(() => expect(api.calls).toEqual([{ name: 'decide', version: 3, body: { decision: 'reject', note: 'Income too low for this amount.' } }]));
  });

  it('approves at or below what was asked, sending only what the approver changed', async () => {
    const api = mount(<DecisionForm loan={loan('appraised')} appraisal={appraisal} />, { me: MANAGER, loan: loan('appraised') });
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    await screen.findByTestId('already-owes');
    expect((screen.getByLabelText(/^Amount to lend/) as HTMLInputElement).value).toBe('1,000,000');
    type(/^Amount to lend/, '1,500,000');
    fireEvent.blur(screen.getByLabelText(/^Amount to lend/));
    expect(errorOf('dc-approved-principal-minor')).toBe('You can approve at most what was asked for, UGX 1,000,000.');
    type(/^Amount to lend/, '800,000');
    fireEvent.click(screen.getByRole('button', { name: 'Approve the loan' }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toEqual({ name: 'decide', version: 3, body: { decision: 'approve', approved_principal_minor: 800_000, approved_term_count: undefined, note: undefined } });
  });

  it('shows a refusal from the server in plain words', async () => {
    const api = mount(<DecisionForm loan={loan('appraised')} appraisal={appraisal} />, { me: MANAGER, loan: loan('appraised') });
    api.failNext('decide', new FormError('The collateral covers less of the loan than this product needs. Approve a smaller amount, or send it back for more collateral.', 422, 'collateral_below_product_minimum'));
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    await screen.findByTestId('already-owes');
    fireEvent.click(screen.getByRole('button', { name: 'Approve the loan' }));
    expect(await screen.findByText(/covers less of the loan than this product needs/)).toBeTruthy();
  });
});

describe('tap targets', () => {
  const buttons = readFileSync(join(process.cwd(), 'src/app/ui/buttons.css'), 'utf8');
  const lending = readFileSync(join(process.cwd(), 'src/app/ui/lending.css'), 'utf8');
  const block = (css: string, selector: string) => new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';

  it('keeps every Remove button (.btn-sm) and every choice row at the 48px target', () => {
    mount(<ApplicationForm loan={loan('draft', { guarantors: [{ member_id: guarantor.id, member_no: 'M000202', guaranteed_amount_minor: 100_000 }] })} />);
    const remove = screen.getByRole('button', { name: /^Remove/ });
    expect(remove.tagName).toBe('BUTTON');
    // Every button takes min-height: var(--tap), 48px; .btn-sm changes only its padding and type size.
    expect(block(buttons, 'button,\n.btn')).toMatch(/min-height:\s*var\(--tap\)/);
    expect(block(buttons, '.btn-sm')).toMatch(/padding/);
    expect(block(buttons, '.btn-sm')).not.toMatch(/height/);
    expect(block(lending, '.mf-check')).toMatch(/min-height:\s*var\(--tap\)/);
  });
});

// JUSTIFICATION-A3: the loan form's tests issue #1013 asks for (saved, offered, removed on save, sign-out and after 24 hours); none exists yet.
// An unfinished new application kept on the phone (issue #1013, ADR-137), the same rules as the new member form (kept-form.dom.test.tsx).
describe('keeping the new loan application form', () => {
  const KEY = keptKey(window.location.host, ME_ID, 'loan');
  const kept = () => localStorage.getItem(KEY);
  const offer = () => screen.queryByTestId('kept-form-offer');

  it('writes what is typed after a pause, offers it after a reload with the member shown, and Continue puts it back', async () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByText('Test Borrower 01');
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,200,000');
    type(/^What the loan is for/, 'business');
    await waitFor(() => expect(kept()).toContain('1,200,000'), { timeout: 2000 });
    cleanup();
    mount(<ApplicationForm memberId={borrower.id} />);
    expect(offer()?.textContent).toMatch(/You have an unfinished new loan application from \d\d:\d\d\. Continue or start again\?/);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('option', { name: /Test monthly loan/ });
    expect((screen.getByLabelText(/^Amount asked for/) as HTMLInputElement).value).toBe('1,200,000');
    expect((screen.getByLabelText(/^Loan product/) as HTMLSelectElement).value).toBe('p1');
    expect((screen.getByLabelText(/^What the loan is for/) as HTMLSelectElement).value).toBe('business');
    expect(screen.getByText('Test Borrower 01')).toBeTruthy();
  });

  it('keeps the member the form opened with beside what was typed, so the offer names them when the form is opened with no member given', async () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByText('Test Borrower 01');
    type(/^Amount asked for/, '900,000');
    cleanup();
    expect(JSON.parse(kept() ?? '{}').draft.chosen).toEqual({ id: borrower.id, name: 'Test Borrower 01', no: 'M000201' });
    mount(<ApplicationForm />);
    expect(offer()?.textContent).toContain('It is for member M000201, Test Borrower 01.');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Test Borrower 01')).toBeTruthy();
    expect((screen.getByLabelText(/^Amount asked for/) as HTMLInputElement).value).toBe('900,000');
  });

  it('names the member a draft was started for when the form is opened from another member, and Start again keeps the one opened from (review of #1016)', async () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByText('Test Borrower 01');
    type(/^Amount asked for/, '650,000');
    cleanup();
    mount(<ApplicationForm memberId={guarantor.id} />);
    expect(offer()?.textContent).toContain('It is for member M000201, Test Borrower 01.');
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(kept()).toBeNull();
    await screen.findByText('Test Guarantor 01');
    expect(screen.queryByText('Test Borrower 01')).toBeNull();
    expect((screen.getByLabelText(/^Amount asked for/) as HTMLInputElement).value).toBe('');
  });

  it('keeps nothing, and holds no update back, for a form opened from a member page and not typed in', async () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    await screen.findByText('Test Borrower 01');
    await new Promise((r) => setTimeout(r, 700));
    expect(kept()).toBeNull();
    expect(hasUnsavedWork()).toBe(false);
    cleanup();
    expect(kept()).toBeNull();
  });

  it('does not count the member the form opened with as typed work, even once a member is chosen (review of #1016)', async () => {
    writeKept(localStorage, KEY, { draft: blankApplication(borrower.id), chosen: { id: borrower.id, name: 'Test Borrower 01', no: 'M000201' } });
    mount(<ApplicationForm memberId={borrower.id} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('Test Borrower 01');
    expect(hasUnsavedWork()).toBe(false);
    cleanup();
    expect(kept()).toBeNull();
  });

  it('keeps the draft when the form closes, and Start again removes it', () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    type(/^Amount asked for/, '700,000');
    expect(kept()).toBeNull();
    cleanup();
    expect(kept()).toContain('700,000');
    mount(<ApplicationForm memberId={borrower.id} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(kept()).toBeNull();
    expect((screen.getByLabelText(/^Amount asked for/) as HTMLInputElement).value).toBe('');
  });

  it('removes the draft once the loan draft exists on the server, and holds the app update back until then', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    expect(hasUnsavedWork()).toBe(false);
    await screen.findByRole('option', { name: /Test monthly loan/ });
    type(/^Loan product/, 'p1');
    type(/^Amount asked for/, '1,000,000');
    type(/^What the loan is for/, 'business');
    expect(hasUnsavedWork()).toBe(true);
    await waitFor(() => expect(kept()).toContain('1,000,000'), { timeout: 2000 });
    api.failNext('submit', new FormError('The member\'s details have not been checked yet.', 422, 'kyc_not_verified'));
    send();
    await screen.findByText(/saved as draft LN000001, but it was not sent for appraisal/);
    expect(kept()).toBeNull();
    expect(hasUnsavedWork()).toBe(false);
    cleanup();
    expect(kept()).toBeNull();
  });

  it('removes the draft on sign-out, forgets one after 24 hours and never shows it to another person', () => {
    writeKept(localStorage, KEY, { draft: blankApplication(), chosen: null }, Date.now() - KEPT_FOR_MS - 1000);
    mount(<ApplicationForm />);
    expect(offer()).toBeNull();
    expect(kept()).toBeNull();
    cleanup();
    writeKept(localStorage, KEY, { draft: { ...blankApplication(), amount: '800,000' }, chosen: null });
    mount(<ApplicationForm />, { me: { ...OFFICER, user_id: COLLEAGUE } });
    expect(offer()).toBeNull();
    cleanup();
    dropKeptFor(ME_ID);
    expect(kept()).toBeNull();
    mount(<ApplicationForm />);
    expect(offer()).toBeNull();
  });
});

// Issue #1407: the form on a phone. It carries a customer's money and data, so what it sends is compared with the laptop's, and one
// press of Send goes to the first wrong box and says what is wrong there.
describe('on a phone (issue #1407)', () => {
  beforeEach(onAPhone);
  afterEach(() => vi.unstubAllGlobals());
  const button = () => screen.getByRole('button', { name: 'Send for appraisal' });
  const el = (id: string) => document.getElementById(id) as HTMLElement;

  const fill = async (without: string) => {
    if (without !== 'member') await screen.findByText('Test Borrower 01');
    await screen.findByRole('option', { name: /Test monthly loan/ });
    if (without !== 'product') type(/^Loan product/, ['guarantor', 'finding a guarantor', 'collateral', 'pledge'].includes(without) ? 'p2' : 'p1');
    type(/^Amount asked for/, without === 'amount' ? '12 thousand' : '1,200,000');
    if (without === 'time') type(/^How long, in months/, 'six');
    if (without !== 'purpose') type(/^What the loan is for/, 'business');
    if (without === 'date') type(/^When the member wants the money/, '2020-01-01');
    if (['guarantor amount', 'collateral', 'pledge', 'own guarantor'].includes(without)) {
      fireEvent.click(screen.getByRole('button', { name: 'Add a guarantor' }));
      type(/^Find the guarantor/, without === 'own guarantor' ? 'Borrower' : 'Guarantor');
      fireEvent.click(await screen.findByRole('button', { name: without === 'own guarantor' ? /Test Borrower 01/ : /Test Guarantor 01/ }));
      type(/^Amount they guarantee/, without === 'guarantor amount' ? 'all' : '400,000');
    }
    if (without === 'finding a guarantor') fireEvent.click(screen.getByRole('button', { name: 'Add a guarantor' }));
    if (without === 'pledge') {
      fireEvent.click(await screen.findByRole('checkbox', { name: /Land title: Test plot/ }));
      type(/^Amount of the loan it secures/, '9,000,000');
    }
  };

  it.each([
    ['member', 'af-member-id', /Choose the member/],
    ['product', 'af-product-id', /Choose the loan product/],
    ['amount', 'af-requested-principal-minor', /Type the amount/],
    ['time', 'af-requested-term-count', /whole number/],
    ['purpose', 'af-purpose-category', /what the loan is for/],
    ['date', 'af-proposed-disbursement-date', /today or a later day/],
    ['guarantor', 'af-guarantors', /at least one guarantor/],
    ['finding a guarantor', 'af-guarantors', /at least one guarantor/],
    ['guarantor amount', 'af-guarantors[0].guaranteed-amount-minor', /how much they guarantee/],
    ['own guarantor', 'af-guarantors[0].member-id', /cannot guarantee their own loan/],
    ['collateral', 'af-collateral', /needs collateral/],
    ['pledge', 'af-collateral[0].pledged-value-minor', /is worth/],
  ])('one press of Send goes to the wrong %s and says it, sending nothing', async (without, id, words) => {
    const api = mount(<ApplicationForm memberId={without === 'member' ? undefined : borrower.id} />);
    await fill(without);
    pressSave(button(), el('af-purpose-text'));
    expect(document.activeElement).toBe(el(id));
    expect(errorOf(id)).toMatch(words);
    expect(api.calls).toEqual([]);
  });

  it('goes there on the one press from the wrong box itself, whose words wait until the press has ended', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    await fill('amount');
    pressSave(button(), el('af-requested-principal-minor'));
    expect(document.activeElement).toBe(el('af-requested-principal-minor'));
    expect(errorOf('af-requested-principal-minor')).toMatch(/Type the amount/);
    expect(api.calls).toEqual([]);
  });

  it('goes to the way to choose another member when the server refuses the one chosen, and says why there', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    await fill('');
    api.failNext('create', new FormError('Refused.', 422, 'validation', { member_id: 'Search for the member again.' }));
    pressSave(button(), el('af-purpose-text'));
    await waitFor(() => expect(errorOf('af-member-id')).toBe('Search for the member again.'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Choose another member' }));
  });

  it('sends exactly what a laptop sends: the member, the terms, the day, the guarantor and the collateral', async () => {
    const day = '2099-01-05';
    const save = async () => {
      const api = mount(<ApplicationForm memberId={borrower.id} />);
      await fill('');
      type(/^How long, in months/, '6');
      type(/^More about what it is for/, 'Test stock for a shop');
      type(/^When the member wants the money/, day);
      fireEvent.click(screen.getByRole('button', { name: 'Add a guarantor' }));
      type(/^Find the guarantor/, 'Guarantor');
      fireEvent.click(await screen.findByRole('button', { name: /Test Guarantor 01/ }));
      type(/^How they know the member/, 'Test neighbour');
      fireEvent.click(await screen.findByRole('checkbox', { name: /Land title: Test plot/ }));
      // Everything a laptop shows is on the phone too: every labelled box, in whatever order.
      const boxes = [...document.querySelectorAll('form :is(input, select, textarea)')].map((b) => b.id || (b as HTMLInputElement).type).sort();
      const facts = screen.getByLabelText('What the product allows').textContent;
      pressSave(button());
      await waitFor(() => expect(api.calls.map((c) => c.name)).toEqual(['create', 'guarantors', 'collateral', 'submit']));
      cleanup();
      localStorage.clear();
      return { calls: api.calls, boxes, facts };
    };
    const phone = await save();
    vi.unstubAllGlobals();
    expect(phone).toEqual(await save());
    expect(phone.calls[0]?.body).toEqual({ member_id: borrower.id, product_id: 'p1', requested_principal_minor: 1_200_000, requested_term_count: 6, purpose_category: 'business', purpose_text: 'Test stock for a shop', proposed_disbursement_date: day });
  });

  it('has one save bar with the one button, and what the product allows under the amount', async () => {
    mount(<ApplicationForm memberId={borrower.id} />);
    await fill('');
    const bar = button().closest('.action-bar') as HTMLElement;
    expect(within(bar).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
    expect(screen.getByLabelText(/^Amount asked for/).compareDocumentPosition(screen.getByLabelText('What the product allows')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the one bar and the pressed button through sending and after a send that failed', async () => {
    const api = mount(<ApplicationForm memberId={borrower.id} />);
    await fill('');
    let fail: (e: unknown) => void = () => undefined;
    const submit = vi.spyOn(api.api, 'submit').mockImplementation(() => new Promise((_, no) => { fail = no; }));
    const pressed = button();
    const same = () => {
      expect(button()).toBe(pressed);
      expect(document.activeElement).toBe(pressed);
      expect(pressed.closest('.action-bar')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
    };
    pressSave(pressed);
    // The draft exists now, and the send is still out.
    await waitFor(() => expect(submit).toHaveBeenCalled());
    same();
    fail(new Error('Test refusal'));
    await screen.findByText(/is saved as draft/);
    same();
  });
});
