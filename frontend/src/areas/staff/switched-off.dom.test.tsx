// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { Row as ApprovalRow } from './approvals';
import { StaffContext } from './context';
import { Insights } from './insights/page';
import { ExistingLoansPage } from './lending/existing-loans';
import { ExistingLoansImport } from './lending/existing-loans-import';
import { InvestmentsGate } from './lending/investments';
import { LendingGate } from './lending/loans';
import { CollateralGate, MembersGate } from './lending/member-ui';
import { LendingPerformancePage } from './lending/performance';
import { stepPassed } from './lending/permissions';
import { SavingsGate } from './lending/savings';
import { PlanCard } from './plan';
import { Reports } from './reports/page';
import { AccountScreen } from './retail/account';
import { CAPABILITIES } from './retail/capabilities-state';
import { OPENED_BY_OPERATOR, SCREEN_CAPABILITY, canOpenAccount, canUse, needsOf, type RetailScreen } from './retail/permissions';
import { FlagList } from './retail/settings';
import { draftOf } from './retail/capabilities-state';
import { RetailHome } from './retail/home';
import { SupplierPaymentView } from './retail/supplier-payments';
import { Gate } from './retail/ui';
import { OptOutRows } from './sms/opt-outs';
import { RetailRefused, retailOff } from './switched-off';

// Issue #1412: a page that is switched off says so and shows whoever may switch it on where; a page a person has no right to says
// that, whatever is switched on or off.

type Session = Me & { modules?: string[] };
const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
const ALL = [...CAPABILITIES.map((c) => c.key as string), ...OPENED_BY_OPERATOR];
const LENDING = ['lending.loans.read', 'lending.members.read', 'lending.collateral.read', 'lending.savings.read', 'lending.investments.read', 'lending.reports.portfolio', 'lending.insights.read', 'lending.loans.bring_in'];

function show(me: Session, node: ReactElement) {
  cleanup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: null }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}
const text = () => document.body.textContent ?? '';
const NO_ACCESS = 'You do not have access';

const screens = Object.keys(SCREEN_CAPABILITY) as RetailScreen[];
const owner = (capabilities: string[] = [], modules = ['retail']): Session => ({
  ...mockMe('admin'), is_owner: true, modules, module_capabilities: { retail: capabilities },
  permissions: [...new Set([...(mockMe('admin').permissions ?? []), ...screens.flatMap(needsOf), 'core.settings.manage'])], permission_scopes: undefined,
});
/** The same person without the first permission the page needs. */
const without = (me: Session, permission: string): Session => ({ ...me, is_owner: false, permissions: (me.permissions ?? []).filter((p) => p !== permission) });
const phone = (on: boolean) => { window.matchMedia = ((query: string) => ({ matches: on && query.includes('max-width'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never; };

afterEach(() => { cleanup(); phone(false); vi.unstubAllGlobals(); });

describe('a retail page of a feature that is switched off', () => {
  it.each(screens)('%s: says so to the owner, with a button to its own switch', (name) => {
    const key = SCREEN_CAPABILITY[name] as string;
    show(owner(ALL.filter((c) => c !== key)), <Gate screen={name} title="The page">inside</Gate>);
    expect(text()).toContain('switched off for this business.');
    expect(text()).not.toContain(NO_ACCESS);
    expect(text()).not.toContain('inside');
    if (OPENED_BY_OPERATOR.includes(key)) {
      expect(text()).toContain('Ask Rincol Tech');
      expect(screen.getByRole('link').getAttribute('href')).toBe('/staff');
    } else {
      expect(screen.getByRole('link', { name: /^Switch (it|them) on in Retail settings$/ }).getAttribute('href')).toBe(`/staff/retail/settings#cap-${key}`);
    }
  });

  it.each(screens)('%s: still says no access to a person without the right, with the feature off and on', (name) => {
    for (const permission of needsOf(name)) {
      for (const capabilities of [[], ALL]) {
        show(without(owner(capabilities), permission), <Gate screen={name} title="The page">inside</Gate>);
        expect(text()).toContain(NO_ACCESS);
        expect(text()).not.toContain('switched off');
        expect(text()).not.toContain('inside');
      }
    }
  });

  it('tells a person with the right, who may not use the switch, to ask the owner', () => {
    show(without(owner([]), 'core.settings.manage'), <Gate screen="returns" title="Customer returns">inside</Gate>);
    expect(text()).toContain('Customer returns are switched off for this business. Ask the owner to switch them on in Retail settings.');
    expect(screen.getByRole('link', { name: 'Go to Home' })).toBeTruthy();
  });

  it('opens the page while the feature is on, as before', () => {
    for (const name of screens) {
      expect(canUse(owner(ALL), name)).toBe(true);
      expect(retailOff(owner(ALL), name)).toBeNull();
      show(owner(ALL), <Gate screen={name} title="The page">inside</Gate>);
      expect(text()).toContain('inside');
    }
  });

  it('says the same on the pages of one record', () => {
    show(owner([]), <AccountScreen customerId="c1" me={owner([])} />);
    expect(text()).toContain('Customer accounts are switched off for this business.');
    show(owner([]), <RetailRefused title="Take goods back" screen="returns" />);
    expect(text()).toContain('Customer returns are switched off for this business.');
    // A seller opens an account with a sales read alone, so that is what the account page asks for.
    const seller = { ...owner([]), is_owner: false, permissions: ['retail.sale.read'] };
    expect(retailOff(seller, 'customerAccounts', canOpenAccount)?.mine).toBe(false);
    expect(retailOff({ ...seller, permissions: [] }, 'customerAccounts', canOpenAccount)).toBeNull();
  });

  it('has its title in the one small row on a phone', () => {
    phone(true);
    show(owner([]), <RetailRefused title="Take goods back" screen="returns" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Take goods back' }).closest('.page-title')).toBeTruthy();
    show(owner([]), <Gate screen="goodsReceived" title="Receive goods without an order">inside</Gate>);
    expect(screen.getByRole('heading', { level: 1 }).closest('.page-title')).toBeTruthy();
  });
});

describe('a page of a module the business does not have', () => {
  const lenderPages: [string, ReactElement, string][] = [
    ['loans', <LendingGate key="l" title="Loans">inside</LendingGate>, 'lending.loans.read'],
    ['members', <MembersGate key="m" title="Members">inside</MembersGate>, 'lending.members.read'],
    ['collateral', <CollateralGate key="c" title="Collateral">inside</CollateralGate>, 'lending.collateral.read'],
    ['savings', <SavingsGate key="s" title="Savings">inside</SavingsGate>, 'lending.savings.read'],
    ['investments', <InvestmentsGate key="i" title="Investments">inside</InvestmentsGate>, 'lending.investments.read'],
    ['performance', <LendingPerformancePage key="p" />, 'lending.reports.portfolio'],
    ['existing loans', <ExistingLoansPage key="e" />, 'lending.loans.bring_in'],
    ['import', <ExistingLoansImport key="x" />, 'lending.loans.bring_in'],
    ['insights', <Insights key="n" />, 'lending.insights.read'],
    ['reports', <Reports key="r" />, 'lending.reports.portfolio'],
  ];

  it.each(lenderPages)('%s: says Lending is switched off, to the owner with the way to switch it on', (_, node) => {
    for (const permissions of [LENDING, []]) {
      show({ ...owner([]), permissions: ['core.settings.manage', ...permissions] }, node);
      expect(text()).toContain('Lending is switched off for this business.');
      expect(text()).not.toContain(NO_ACCESS);
      expect(screen.getByRole('link', { name: 'See Plan and modules' }).getAttribute('href')).toBe('/staff/setup#plan');
    }
  });

  it.each(lenderPages)('%s: says no access to anyone else without the right, with lending off and on', (_, node, permission) => {
    for (const modules of [['retail'], ['retail', 'lending']]) {
      show({ ...owner([], modules), is_owner: false, permissions: LENDING.filter((p) => p !== permission) }, node);
      expect(text()).toContain(NO_ACCESS);
      expect(text()).not.toContain('switched off');
    }
  });

  it('says it of a shop page in a business that only lends, and offers the plan to the owner alone', () => {
    show(owner(ALL, ['lending']), <Gate screen="stock" title="My stock">inside</Gate>);
    expect(text()).toContain('Shop is switched off for this business.');
    expect(text()).not.toContain('inside');
    show({ ...owner(ALL, ['lending']), is_owner: false }, <Gate screen="stock" title="My stock">inside</Gate>);
    expect(text()).toContain('Ask the owner to switch it on in Business set-up.');
  });
});

describe('the Retail page of a business without Shop', () => {
  it('says Shop is switched off to the owner and to whoever has a right in it, and no access to anyone else', () => {
    show({ ...owner([], ['lending']), permissions: ['core.settings.manage', ...LENDING] }, <RetailHome />);
    expect(text()).toContain('Shop is switched off for this business.');
    expect(text()).not.toContain(NO_ACCESS);
    expect(screen.getByRole('link', { name: 'See Plan and modules' }).getAttribute('href')).toBe('/staff/setup#plan');
    show({ ...owner([], ['lending']), is_owner: false, permissions: ['retail.sale.create'] }, <RetailHome />);
    expect(text()).toContain('Ask the owner to switch it on in Business set-up.');
    for (const modules of [['lending'], ['retail', 'lending']]) {
      show({ ...owner([], modules), is_owner: false, permissions: LENDING }, <RetailHome />);
      expect(text()).toContain('You do not have access to any retail pages.');
      expect(text()).not.toContain('switched off');
    }
  });
});

describe('where the buttons land', () => {
  it('has a place for each switch in Retail settings, its checkbox in it', () => {
    show(owner([]), <FlagList draft={draftOf(undefined)} saved={draftOf(undefined)} onToggle={() => undefined} />);
    for (const c of CAPABILITIES) expect(document.querySelector(`#cap-${c.key} input[type="checkbox"]`)).toBeTruthy();
  });

  it('lands on the heading of the plan, not on a button that stops a module', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    show(owner([]), <PlanCard mfaEnabled={false} />);
    const target = document.getElementById('plan');
    expect(target?.textContent).toBe('Plan and modules');
    expect(target?.querySelector('button')).toBeNull();
  });
});

describe('no link leads to a page that is switched off', () => {
  it('keeps the number of a paid invoice as words while purchase orders are off', () => {
    const payment = { id: 'p1', payment_no: 'SP-1', allocations: [{ bill_id: 'b1', bill_no: 'BILL-1', amount_minor: 100 }] };
    const view = <SupplierPaymentView payment={payment} nameOf={() => ''} />;
    show(owner([]), view);
    expect(screen.queryByRole('link', { name: 'BILL-1' })).toBeNull();
    expect(text()).toContain('BILL-1');
    show(owner(['purchasing']), view);
    expect(screen.getByRole('link', { name: 'BILL-1' })).toBeTruthy();
  });

  it('opens the member of an opt-out only where the member opens', () => {
    const rows = <OptOutRows items={[{ id: 'o1', kind: 'member', member_id: 'm1', scope: 'all', created_at: '2026-01-05T08:00:00Z' } as never]} term="" canManage={false} busy={false} onRemove={() => undefined} />;
    show({ ...owner([]), permissions: LENDING }, rows);
    expect(screen.queryByRole('link')).toBeNull();
    show({ ...owner([], ['retail', 'lending']), permissions: LENDING }, rows);
    expect(screen.getByRole('link', { name: 'Open the member' })).toBeTruthy();
  });

  it('opens the loan of a request only where the loan opens', () => {
    const item = { id: 'a1', action_type: 'loan_renewal', subject_id: 'l1' } as Approval;
    show({ ...owner([]), permissions: LENDING }, <table><tbody><ApprovalRow id="a1" item={item} /></tbody></table>);
    expect(screen.queryByRole('link', { name: 'Open the loan' })).toBeNull();
    show({ ...owner([], ['lending']), permissions: LENDING }, <table><tbody><ApprovalRow id="a1" item={item} /></tbody></table>);
    expect(screen.getByRole('link', { name: 'Open the loan' })).toBeTruthy();
  });
});

describe('a step of an application', () => {
  const me = { ...owner([], ['lending']), permissions: ['lending.loans.read', 'lending.loans.approve'] };
  it('is past its time, not refused, for a person who may take it', () => {
    expect(stepPassed(me, { status: 'active' }, 'decide')).toBe(true);
    expect(stepPassed(me, { status: 'appraised' }, 'decide')).toBe(false);
    expect(stepPassed(me, { status: 'active' }, 'appraise')).toBe(false);
  });
});

// The next page of a feature gets the same words: only a true question of rights says NoAccess by itself.
describe('the pages of the shop and of lending', () => {
  it('leave NoAccess to switched-off.tsx, but for these', () => {
    const allowed = ['lending/application-form.tsx', 'lending/member-form.tsx', 'lending/collateral-form.tsx', 'lending/step-refused.tsx', 'lending/loan-requests.tsx', 'lending/loan-request.tsx'];
    const found = ['retail', 'lending'].flatMap((dir) =>
      readdirSync(join(process.cwd(), 'src/areas/staff', dir))
        .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
        .filter((f) => readFileSync(join(process.cwd(), 'src/areas/staff', dir, f), 'utf8').includes('<NoAccess'))
        .map((f) => `${dir}/${f}`));
    expect(found.sort()).toEqual(allowed.sort());
  });
});
