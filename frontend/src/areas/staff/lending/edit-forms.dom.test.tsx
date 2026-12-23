// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollateralApi, CollateralItem } from '../../../api/collateral';
import type { Me } from '../../../api/client';
import type { Loan } from '../../../api/lending';
import { LendingApiContext } from '../../../api/lending-context';
import { FormError } from '../../../api/lending-forms';
import type { ApplicationsApi } from '../../../api/loan-applications';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import type { MemberRecord, MembersApi, NextOfKin } from '../../../api/members';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// Issue #1436, step 2: the lending forms open here while a colleague changes the same record. The stand-in server keeps one record with
// its version and refuses a save over an older one. The next of kin and the savings product are read again under the open form; the
// member, the collateral and the loan application keep the record they opened on, so it is the save after a refusal that must not undo
// the colleague's change. Every name, number and amount is invented.

vi.setConfig({ testTimeout: 20000 });

type Row = Record<string, unknown> & { version: number };
let kept: Row;
let slowRead: () => Promise<void> = async () => undefined;
let sent: { version: number; body: Record<string, unknown> }[] = [];
const save = async (version: number, body: Record<string, unknown>) => {
  sent.push({ version, body });
  if (version !== kept.version) throw new FormError('Someone else changed this since you opened it.', 409, 'version_conflict');
  kept = { ...kept, ...body, version: kept.version + 1 };
  return { ...kept };
};

vi.mock('../../../api/savings', async (original) => {
  const real = await original<typeof import('../../../api/savings')>();
  return { ...real, savings: { ...real.savings, listProducts: async () => [{ ...kept }], updateProduct: (_id: string, version: number, terms: Record<string, unknown>, status: string) => save(version, { ...terms, status }) } };
});

const { NextOfKinSection } = await import('./member-kin');
const { Products } = await import('./savings-products');
const { MemberForm } = await import('./member-form');
const { CollateralForm } = await import('./collateral-form');
const { ApplicationForm } = await import('./application-form');

const BRANCH = '00000000-0000-4000-8000-0000000000b1';
const me: Me = {
  user_id: 'u1', full_name: 'Test Officer 01', kind: 'staff', all_branches: true, modules: ['lending'],
  permissions: ['lending.members.read', 'lending.members.create', 'lending.members.update', 'lending.collateral.read', 'lending.collateral.manage', 'lending.loans.read', 'lending.loans.create', 'lending.savings.deposit', 'lending.savings.open', 'lending.savings.read', 'lending.savings.withdraw', 'lending.savings.withdraw_approve', 'lending.savings_products.manage'],
  branches: [{ id: BRANCH, code: 'BR1', name: 'Test Branch A' }],
};
let client: QueryClient;
function mount(node: ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const members = { ...createMembersMock([]).api, get: async () => { await slowRead(); return { ...kept }; }, update: (_id: string, v: number, body: object) => save(v, body as Row), listKin: async () => [{ ...kept }], updateKin: (_id: string, v: number, { phone, ...body }: { phone?: string }) => save(v, { ...body, ...(phone ? { phone_e164: phone } : {}) }) } as unknown as MembersApi;
  const collateral = { ...createCollateralMock([]).api, get: async () => ({ item: { ...kept } }), update: (_id: string, v: number, body: object) => save(v, body as Row) } as unknown as CollateralApi;
  const applications = {
    products: async () => [], product: async () => ({ id: 'p1', code: 'TEST-M', name: 'Test monthly', status: 'active', versions: [{ ...TERMS, id: 'v1' }], current_version: { ...TERMS, id: 'v1' } }),
    drafts: async () => [], owing: async () => [], history: async () => [], get: async () => ({ ...kept }),
    update: (_id: string, v: number, body: object) => save(v, body as Row), submit: (_id: string, v: number) => save(v, { status: 'submitted' }),
    setGuarantors: (_id: string, v: number, guarantors: object[]) => save(v, { guarantors }), setCollateral: (_id: string, v: number, collateral_: object[]) => save(v, { collateral: collateral_ }),
  } as unknown as ApplicationsApi;
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <LendingApiContext.Provider value={{ members, collateral, applications }}>
          <StaffContext.Provider value={{ me, branch: BRANCH }}>{node}</StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}
const TERMS = { currency: 'UGX', min_principal_minor: 100_000, max_principal_minor: 5_000_000, min_term_count: 1, max_term_count: 12, default_term_count: 6, term_unit: 'month', interest_rate_bp: 300, rate_unit: 'per_month', interest_method: 'flat' };

/** A colleague saves; a list that is on screen reads itself again. */
async function colleague(change: Record<string, unknown>) {
  kept = { ...kept, ...change, version: kept.version + 1 };
  await act(async () => {
    await client.refetchQueries();
    await new Promise((done) => setTimeout(done, 20));
  });
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const valueOf = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const press = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const REFUSED = /while this form was open, so nothing was saved/;
const MINE = /^Use their changes and keep mine/;

beforeEach(() => {
  sent = [];
  slowRead = async () => undefined;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('a next of kin', () => {
  it('a colleague\'s new phone stands when only the place is changed here', async () => {
    kept = { id: 'k1', member_id: 'm1', full_name: 'Test Kin 01', phone_e164: '+256700000031', relationship: 'sibling', location: 'Test Village A', is_primary: false, version: 2 } satisfies NextOfKin as Row;
    mount(<NextOfKinSection memberId="m1" canChange />);
    fireEvent.click(await screen.findByRole('button', { name: /^Change/ }));
    type(/^Where they live/, 'Test Village B');
    await colleague({ phone_e164: '+256700000077' });
    press(/^Save$/);
    await settle();
    expect(kept.phone_e164).toBe('+256700000077');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(/You had chosen: where they live Test Village B\./)).toBeTruthy();
    type(/^Where they live/, 'Test Village B');
    press(/^Save$/);
    await waitFor(() => expect(kept.location).toBe('Test Village B'));
    expect(kept.phone_e164).toBe('+256700000077');
  });
});

describe('a savings product', () => {
  it('a colleague\'s new fee stands when only the name is changed here', async () => {
    kept = { id: 's1', code: 'SAVE-01', name: 'Test savings', currency: 'UGX', interest_rate_bp: 0, interest_calc: 'none', interest_posting: 'monthly', withdrawal_fee_minor: 1000, status: 'active', accounts: 0, version: 3 };
    mount(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SAVE-01' }));
    type(/^Name/, 'Test savings plus');
    await colleague({ withdrawal_fee_minor: 2500 });
    press(/^Save changes/);
    await settle();
    expect(kept.withdrawal_fee_minor).toBe(2500);
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    type(/^Name/, 'Test savings plus');
    press(/^Save changes/);
    await waitFor(() => expect(kept.name).toBe('Test savings plus'));
    expect(kept.withdrawal_fee_minor).toBe(2500);
  });
});

describe('a member', () => {
  const MEMBER = { id: 'm1', branch_id: BRANCH, member_no: 'M000001', full_name: 'Test Member 01', phone_e164: '+256700000001', id_type: 'none', occupation: 'Farmer', village: 'Test Village A', kyc_status: 'verified', status: 'active', version: 4 };
  const open = () => {
    kept = { ...MEMBER };
    mount(<MemberForm member={{ ...MEMBER } as MemberRecord} onSaved={() => undefined} />);
  };

  it('Use their changes and keep mine keeps the colleague\'s phone and what was typed here', async () => {
    open();
    type(/^Work or business/, 'Trader');
    await colleague({ phone_e164: '+256700000077' });
    press(/^Save changes/);
    fireEvent.click(await screen.findByRole('button', { name: MINE }));
    await waitFor(() => expect(valueOf(/^Phone number/)).toContain('77'));
    expect(valueOf(/^Work or business/)).toBe('Trader');
    press(/^Save changes/);
    await waitFor(() => expect(kept.occupation).toBe('Trader'));
    expect(kept.phone_e164).toBe('+256700000077');
  });

  it('a field both changed keeps what was typed here, and says what they had put before Save replaces it', async () => {
    open();
    type(/^Work or business/, 'Trader');
    await colleague({ occupation: 'Teacher' });
    press(/^Save changes/);
    fireEvent.click(await screen.findByRole('button', { name: MINE }));
    expect(await screen.findByText(/^They had put in Teacher for work or business\. Yours is kept/)).toBeTruthy();
    expect(valueOf(/^Work or business/)).toBe('Trader');
    expect(kept.occupation).toBe('Teacher');
    press(/^Save changes/);
    await waitFor(() => expect(kept.occupation).toBe('Trader'));
  });

  it('a check of the member\'s papers by a colleague does not stop the save', async () => {
    open();
    type(/^Work or business/, 'Trader');
    await colleague({ kyc_status: 'rejected' });
    press(/^Save changes/);
    await waitFor(() => expect(kept.occupation).toBe('Trader'));
    expect(kept.kyc_status).toBe('rejected');
  });
});

describe('a form left while the newest record is being read', () => {
  it('saves nothing more', async () => {
    kept = { id: 'm1', branch_id: BRANCH, member_no: 'M000001', full_name: 'Test Member 01', phone_e164: '+256700000001', id_type: 'none', occupation: 'Farmer', kyc_status: 'verified', status: 'active', version: 4 };
    const view = mount(<MemberForm member={{ ...kept } as MemberRecord} onSaved={() => undefined} />);
    type(/^Work or business/, 'Trader');
    await colleague({ kyc_status: 'rejected' });
    let answer: () => void = () => undefined;
    const wait = new Promise<void>((done) => (answer = done));
    slowRead = () => wait;
    press(/^Save changes/);
    await waitFor(() => expect(sent).toHaveLength(1));
    await settle();
    view.unmount();
    answer();
    await settle();
    expect(sent).toHaveLength(1);
    expect(kept.occupation).toBe('Farmer');
  });
});

describe('a collateral item', () => {
  it('Use their changes and keep mine keeps the colleague\'s owner and what was typed here', async () => {
    const item = { id: 'c1', branch_id: BRANCH, member_id: 'm1', collateral_type: 'land_title', description: 'Test plot', reference_no: 'TEST-1', owner_relationship: 'other', owner_name: 'Test Owner 01', custody_status: 'pledged', currency: 'UGX', version: 2 };
    kept = { ...item };
    mount(<CollateralForm item={{ ...item } as CollateralItem} />);
    type(/^Describe the item/, 'Test plot, half an acre');
    await colleague({ owner_name: 'Test Owner 02' });
    press(/^Save changes/);
    fireEvent.click(await screen.findByRole('button', { name: MINE }));
    await waitFor(() => expect(valueOf(/^Owner's name/)).toBe('Test Owner 02'));
    expect(valueOf(/^Describe the item/)).toBe('Test plot, half an acre');
    press(/^Save changes/);
    await waitFor(() => expect(kept.description).toBe('Test plot, half an acre'));
    expect(kept.owner_name).toBe('Test Owner 02');
  });
});

describe('a loan application', () => {
  const loan = { id: 'l1', loan_no: 'LN000001', branch_id: BRANCH, member_id: 'm1', member_no: 'M000001', product_id: 'p1', product_version_id: 'v1', product_code: 'TEST-M', status: 'draft', currency: 'UGX', requested_principal_minor: 1_000_000, requested_term_count: 6, term_unit: 'month', purpose_category: 'business', purpose_text: 'Test stock', guarantors: [{ member_id: 'm2', member_no: 'M000002', guaranteed_amount_minor: 300_000 }], collateral: [], created_by: 'u1', version: 3 };

  it('the next try after a refusal sends neither the old amount nor the old guarantors', async () => {
    kept = { ...loan };
    mount(<ApplicationForm loan={{ ...loan } as unknown as Loan} />);
    await settle();
    type(/^More about what it is for/, 'Test stock for the shop');
    await colleague({ requested_principal_minor: 700_000, guarantors: [{ member_id: 'm2', member_no: 'M000002', guaranteed_amount_minor: 500_000 }] });
    press(/^Send for appraisal/);
    await waitFor(() => expect(valueOf(/^Amount asked for/)).toMatch(/700/));
    expect(valueOf(/^More about what it is for/)).toBe('Test stock for the shop');
    await settle();
    press(/^Send for appraisal/);
    await waitFor(() => expect(kept.status).toBe('submitted'));
    expect(kept.requested_principal_minor).toBe(700_000);
    expect((kept.guarantors as { guaranteed_amount_minor: number }[])[0]?.guaranteed_amount_minor).toBe(500_000);
    expect(kept.purpose_text).toBe('Test stock for the shop');
  });
});
