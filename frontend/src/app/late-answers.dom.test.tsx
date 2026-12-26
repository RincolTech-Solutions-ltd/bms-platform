// @vitest-environment jsdom
import type { RouteComponent } from '@tanstack/react-router';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { investments } from '../api/investments';
import { LendingApiContext } from '../api/lending-context';
import { FormError } from '../api/lending-forms';
import type { Loan } from '../api/lending';
import type { ApplicationsApi } from '../api/loan-applications';
import type { CollateralItem } from '../api/collateral';
import type { MemberRecord } from '../api/members';
import { createCollateralMock, createMembersMock } from '../api/members-mock';
import { RetailError, businessToday, retail } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { markSent } from '../api/sent-keys';
import { EditRoute as EditApplicationRoute } from '../areas/staff/lending/application-form';
import { Route as AppraiseRoute } from '../areas/staff/lending/appraise';
import { EditRoute as EditCollateralRoute } from '../areas/staff/lending/collateral-form';
import { Route as DecideRoute } from '../areas/staff/lending/decide';
import { Route as InvestmentRoute } from '../areas/staff/lending/investment';
import { EditRoute as EditMemberRoute, NewRoute as NewMemberRoute } from '../areas/staff/lending/member-form';
import { Route as CustomerPaymentRoute } from '../areas/staff/retail/customer-payment';
import { saveDraft } from '../areas/staff/retail/idempotency';
import { Route as LandedRoute } from '../areas/staff/retail/landed-cost-new';
import { addReceipt, blankLanded } from '../areas/staff/retail/landed-state';
import { Route as CreditRoute } from '../areas/staff/retail/supplier-credit-new';
import { Route as PaymentRoute } from '../areas/staff/retail/supplier-payment-new';
import { WaitingCounts } from '../areas/staff/retail/stocktake-waiting';
import { showsFor } from '../auth/session';
import { openRecord } from '../test-utils/record-page';
import { writeParams } from './back';

vi.mock('../areas/staff/lending/image-prep', async (original) => ({ ...(await original<object>()), prepareFile: async (file: File) => ({ blob: file, fileName: file.name }) }));

// Issue #1568 (ADR-239): the answer to a save comes after the page went to another record. It must leave that page alone, and a failure is
// said in the app's toast, since the form it belongs to is gone. Each form is on its real page, with the answer held back. Every name,
// number and amount is invented.

const base = mockMe('admin');
const branch = base.branches?.[0]?.id ?? '';
const me = {
  ...base, modules: ['lending', 'retail'], module_capabilities: { retail: ['purchasing', 'landed_costs', 'customer_accounts'] }, permission_scopes: undefined,
  permissions: [...(base.permissions ?? []), 'lending.loans.read', 'lending.loans.create', 'lending.loans.appraise', 'lending.loans.approve', 'lending.members.read', 'lending.members.create', 'lending.members.update',
    'lending.collateral.read', 'lending.collateral.manage', 'lending.investments.read', 'lending.investments.payout', 'lending.investments.rollover'],
} as Me;

const member = (id: string) => ({ id, branch_id: branch, member_no: `M-${id}`, full_name: `Test Borrower ${id}`, phone_e164: '+256700000021', status: 'active', kyc_status: 'verified', version: 1 }) as MemberRecord;
const item = (id: string) => ({ id, branch_id: branch, member_id: 'a', collateral_type: 'household_item', description: `Test Fridge ${id}`, owner_relationship: 'self', custody_status: 'pledged', currency: 'UGX', collateral_value_minor: 90_000, version: 1 }) as unknown as CollateralItem;
const loan = (id: string, status: string) => ({
  id, loan_no: `LN-${id}`, branch_id: branch, member_id: id, member_no: `M-${id}`, member_name: `Test Borrower ${id}`, product_id: 'p1', product_code: 'TEST', status, currency: 'UGX',
  requested_principal_minor: 1_000_000, requested_term_count: 6, term_unit: 'month', purpose_category: 'business', guarantors: [], collateral: [], created_by: base.user_id, version: 1,
}) as Loan;
const product = { id: 'p1', code: 'TEST', name: 'Test loan', status: 'active', versions: [], current_version: { currency: 'UGX', min_principal_minor: 1, max_principal_minor: 5_000_000, min_term_count: 1, max_term_count: 12, term_unit: 'month' } };

/** Two sales of a customer, as RS-a1 of 90,000 and RS-a2 of 60,000 of customer a. */
const owedBy = (id: string) => [90_000, 60_000].map((owes, i) => ({
  id: `${id}${i + 1}`, sale_no: `RS-${id}${i + 1}`, branch_id: branch, customer_id: id, buyer_name: `Test Buyer ${id}`, payment_method: 'credit', status: 'completed', sale_date: `2026-01-0${i + 1}`,
  created_at: `2026-01-0${i + 1}T08:00:00Z`, total_minor: owes, paid_minor: 0, balance_minor: owes, lines: [],
}));

/** The lending clients of this test; a case holds back the one answer it is about. */
let status = 'draft';
let applications: Record<keyof ApplicationsApi, ReturnType<typeof vi.fn>>;
let members: ReturnType<typeof createMembersMock>['api'];
let collateral: ReturnType<typeof createCollateralMock>['api'];
const apis = (page: ReactNode) => <LendingApiContext.Provider value={{ members, collateral, applications: applications as unknown as ApplicationsApi }}>{page}</LendingApiContext.Provider>;

/** An answer that comes when the test says so. */
function held() {
  let give: (value: unknown) => void = () => undefined;
  let refuse: (error: unknown) => void = () => undefined;
  const promise = new Promise((yes, no) => { give = yes; refuse = no; });
  return { promise, give: (value: unknown) => act(async () => give(value)), refuse: (error: unknown) => act(async () => refuse(error)) };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  status = 'draft';
  applications = Object.fromEntries(['products', 'product', 'get', 'drafts', 'owing', 'history', 'create', 'update', 'setGuarantors', 'setCollateral', 'submit', 'appraise', 'appraisals', 'decide', 'sendBack', 'cancel'].map((k) => [k, vi.fn(async () => [])])) as never;
  applications.products.mockImplementation(async () => [product]);
  applications.product.mockImplementation(async () => product);
  applications.owing.mockImplementation(async () => ({ items: [] }));
  applications.get.mockImplementation(async (id: string) => loan(id, status));
  members = createMembersMock([member('a'), member('b')]).api;
  collateral = createCollateralMock([item('a'), item('b')]).api;
  vi.spyOn(retail, 'listSuppliers').mockResolvedValue([{ id: 'a', name: 'Test Supplier 01', active: true }, { id: 'b', name: 'Test Supplier 02', active: true }] as never);
  vi.spyOn(retail, 'supplierOpenItems').mockResolvedValue({ items: [{ id: 'x', kind: 'bill', number: 'SB-1', open_minor: 90_000, date: '2026-01-01', due_date: '2026-01-02', days_past_due: 1 }] } as never);
  vi.spyOn(retail, 'getSupplierBill').mockImplementation(async (id) => ({ id, bill_no: `SB-${id}`, supplier_ref: `T-${id}`, status: 'posted', open_minor: 90_000, total_minor: 90_000, lines: [{ id: `line-${id}`, description: 'Test item', qty: '10', unit_price_minor: 9_000, line_total_minor: 90_000 }] }) as never);
  vi.spyOn(retail, 'listSupplierCredits').mockResolvedValue({ items: [] } as never);
  vi.spyOn(retail, 'customerBalance').mockImplementation(async (id) => ({ customer_id: id, currency: 'UGX', balance_minor: 150_000, open_sales: owedBy(id).map((s) => ({ ...s, sale_id: s.id })) }) as never);
  vi.spyOn(retail, 'customerAccount').mockImplementation(async (id) => ({ customer_id: id, name: `Test Buyer ${id}`, currency: 'UGX', balance_minor: 150_000, version: 1 }) as never);
  vi.spyOn(retail, 'listSales').mockImplementation(async (query) => ({ items: owedBy((query as { customerId?: string }).customerId ?? '') }) as never);
  vi.spyOn(retail, 'previewLandedCost').mockResolvedValue({ total_minor: 9_000, charges_total_minor: 9_000, lines: [], allocations: [] } as never);
  vi.spyOn(investments, 'get').mockImplementation(async (id) => ({ id, account_no: `IV-${id}`, status: 'matured', currency: 'UGX', branch_id: branch, principal_minor: 90_000, principal_held_minor: 90_000, term_months: 3, maturity_date: '2026-01-02' }));
  vi.spyOn(investments, 'statement').mockResolvedValue({ investment: { currency: 'UGX' }, lines: [] } as never);
});
afterEach(() => {
  // A failure told late stays until it is closed, so it would be here in the next test.
  for (let close; (close = document.querySelector('.toast-late button')) !== null;) fireEvent.click(close);
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const type = async (label: RegExp | string, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const press = async (name: RegExp | string) => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button.getAttribute('data-not-ready')).toBeNull());
  fireEvent.click(button);
};

interface Case {
  name: string;
  path: string;
  component: () => RouteComponent | undefined;
  /** The page on one record, and where the person goes while the save runs. */
  address: string;
  next?: string;
  before?: () => void;
  /** Holds the answer back; the call itself is what it returns. */
  hold: (answer: Promise<unknown>) => { mock: { calls: unknown[][] } };
  fill: () => Promise<void>;
  saved: unknown;
  /** Where the form goes when it is still there. */
  goes: string;
  /** What the notice says when it fails late. */
  says: string;
}

const CASES: Case[] = [
  {
    name: 'a payment to a supplier', path: '/staff/retail/supplier-payments/new', component: () => PaymentRoute.options.component, address: '/staff/retail/supplier-payments/new?supplier=RECORD',
    hold: (answer) => vi.spyOn(retail, 'createSupplierPayment').mockReturnValue(answer as never),
    fill: async () => { await type(/^Amount paid/, '45000'); await press(/^Save payment/); },
    saved: { id: 'p9', payment_no: 'SP-9', amount_minor: 45_000 }, goes: '/staff/retail/supplier-payments/p9', says: 'The payment to Test Supplier 01',
  },
  {
    name: 'a payment from a customer', path: '/staff/retail/credit-sales/pay/$customerId', component: () => CustomerPaymentRoute.options.component, address: '/staff/retail/credit-sales/pay/RECORD',
    hold: (answer) => vi.spyOn(retail, 'payOnAccount').mockReturnValue(answer as never),
    fill: async () => { await type('Amount received', '45000'); await press(/^Save payment/); },
    saved: { receipt_no: 'RC-9', amount_minor: 45_000 }, goes: '/staff/retail/credit-sales', says: 'The payment of Test Buyer a',
  },
  {
    name: 'a credit note against an invoice', path: '/staff/retail/supplier-credits/new', component: () => CreditRoute.options.component, address: '/staff/retail/supplier-credits/new?bill=RECORD',
    hold: (answer) => vi.spyOn(retail, 'createSupplierCredit').mockReturnValue(answer as never),
    fill: async () => {
      fireEvent.click(await screen.findByLabelText(/^A price adjustment/));
      await type(/^Amount to take off/, '45000');
      await type(/^Supplier's credit note number/, 'CN-T');
      await type(/^Why is it given/, 'Agreed with them on the phone');
      await type('Credit total, as printed', '45000');
      await press(/^Save credit note/);
    },
    saved: { id: 'c9', credit_no: 'SC-9' }, goes: '/staff/retail/supplier-credits/c9', says: 'The credit note against invoice SB-a',
  },
  {
    name: 'a landed cost', path: '/staff/retail/landed-costs/new', component: () => LandedRoute.options.component, address: '/staff/retail/landed-costs/new', next: '/staff/retail/supplier-bills',
    before: () => {
      const filled = { ...blankLanded(businessToday()), supplierId: 'a', supplierRef: 'FWD-1', dueDate: businessToday(), total: '9000', charges: [{ key: 'c1', kind: 'freight' as const, description: '', amount: '9000' }] };
      saveDraft(sessionStorage, `landed-cost:${me.user_id ?? ''}`, { key: 'k-landed', draft: addReceipt(filled, { id: 'r1', receipt_no: 'GR-1', lines: [{ id: 'l1', description: 'Test item', qty: '10', line_total_minor: 90_000, unit_cost_minor: 9_000 }] } as never) });
    },
    hold: (answer) => vi.spyOn(retail, 'createLandedCost').mockReturnValue(answer as never),
    fill: async () => { await press(/^Review|^See/); await press(/^Save landed cost/); },
    saved: { id: 'l9', landed_no: 'LC-9' }, goes: '/staff/retail/landed-costs/l9', says: 'The landed cost',
  },
  {
    name: 'a decision', path: '/staff/lending/loans/$loanId/decide', component: () => DecideRoute.options.component, address: '/staff/lending/loans/RECORD/decide',
    before: () => { status = 'appraised'; },
    hold: (answer) => applications.decide.mockReturnValue(answer) as never,
    fill: async () => { fireEvent.click(await screen.findByLabelText('Decline')); await type(/^Reason/, 'Income too low'); await press(/^Decline/); },
    saved: loan('a', 'rejected'), goes: '/staff/lending/loans/a', says: 'The decision on loan LN-a',
  },
  {
    name: 'an appraisal', path: '/staff/lending/loans/$loanId/appraise', component: () => AppraiseRoute.options.component, address: '/staff/lending/loans/RECORD/appraise',
    before: () => { status = 'submitted'; },
    hold: (answer) => applications.appraise.mockReturnValue(answer) as never,
    fill: async () => { await type(/^Income a month/, '45000'); await press(/^Appraise/); },
    saved: {}, goes: '/staff/lending/loans/a', says: 'The appraisal of loan LN-a',
  },
  {
    name: 'an application sent for appraisal', path: '/staff/lending/loans/$loanId/edit', component: () => EditApplicationRoute.options.component, address: '/staff/lending/loans/RECORD/edit',
    hold: (answer) => applications.submit.mockReturnValue(answer) as never,
    fill: () => press(/^Send for appraisal/),
    saved: loan('a', 'submitted'), goes: '/staff/lending/loans/a', says: 'The application is saved as draft LN-a, but it',
  },
  {
    name: "a change to a member's details", path: '/staff/lending/members/$memberId/edit', component: () => EditMemberRoute.options.component, address: '/staff/lending/members/RECORD/edit',
    hold: (answer) => vi.spyOn(members, 'update').mockReturnValue(answer as never),
    fill: async () => { await type(/^Village or town/, 'Test Village'); await press(/^Save changes/); },
    saved: member('a'), goes: '/staff/lending/members/a', says: 'The change to member Test Borrower a',
  },
  {
    name: 'a change to collateral', path: '/staff/lending/collateral/$collateralId/edit', component: () => EditCollateralRoute.options.component, address: '/staff/lending/collateral/RECORD/edit',
    hold: (answer) => vi.spyOn(collateral, 'update').mockReturnValue(answer as never),
    fill: async () => { await type(/^What it is worth/, '45000'); await press(/^Save changes/); },
    saved: item('a'), goes: '/staff/lending/collateral/a', says: 'The change to collateral Test Fridge a',
  },
  {
    name: 'a rollover', path: '/staff/lending/investments/$investmentId', component: () => InvestmentRoute.options.component, address: '/staff/lending/investments/RECORD',
    hold: (answer) => vi.spyOn(investments, 'rollover').mockReturnValue(answer as never),
    fill: async () => { fireEvent.click((await screen.findAllByRole('button', { name: /^Roll over/ }))[0]!); fireEvent.submit(await screen.findByRole('form', { name: 'Roll over' })); },
    saved: { next: { id: 'n9' } }, goes: '/staff/lending/investments/n9', says: 'The rollover of investment IV-a',
  },
];

const refusal = (says: string) => (says.includes('loan') || says.includes('application') || says.includes('member') || says.includes('collateral') ? new FormError('The server said no.', 422, 'refused') : new RetailError('The server said no.', 422, 'refused'));
const lost = () => new TypeError('Failed to fetch');
const notices = () => screen.queryAllByRole('alert').filter((a) => a.classList.contains('toast'));
const said = () => notices().map((n) => n.querySelector('span:not(.toast-icon)')?.textContent);

describe.each(CASES)('$name', ({ path, component, address, next, before, hold, fill, saved, goes, says }) => {
  const start = async () => {
    before?.();
    const answer = held();
    const send = hold(answer.promise);
    const page = await openRecord(path, component(), address, { me, branch, wrap: apis, toast: true, straight: !address.includes('RECORD') });
    await fill();
    await waitFor(() => expect(send.mock.calls).toHaveLength(1));
    return { ...page, answer, away: next ?? page.at('b') };
  };

  it('answered while its form is there goes to what was saved', async () => {
    const { answer, router } = await start();
    await answer.give(saved);
    await waitFor(() => expect(router.state.location.pathname).toBe(goes));
  });

  it('answered after the page moved on leaves the person where they are, and is still said', async () => {
    const { answer, router, go, away } = await start();
    await go(away);
    await answer.give(saved);
    await waitFor(() => expect(document.querySelector('.toast-success')).not.toBeNull());
    expect(router.state.location.href).toBe(away);
  });

  it('refused after the page moved on is told there, by the name of its record, and moves nothing', async () => {
    const { answer, router, go, away } = await start();
    await go(away);
    await answer.refuse(refusal(says));
    await waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]?.textContent).toContain(says);
    expect(notices()[0]?.textContent).toMatch(/was not .*The server said no\./);
    expect(router.state.location.href).toBe(away);
  });

  it('whose answer was lost after the page moved on is not said to have failed', async () => {
    const { answer, go, away } = await start();
    await go(away);
    await answer.refuse(lost());
    await waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]?.textContent).toContain(says);
    if (says.startsWith('The application')) expect(notices()[0]?.textContent).toContain('Open it to send it again.'); // looked up: still a draft
    else expect(notices()[0]?.textContent).toMatch(/may not be saved: the answer was lost/);
  });

  it('refused while its form is there is said by the form alone', async () => {
    const { answer } = await start();
    await answer.refuse(refusal(says));
    expect((await screen.findAllByText(/The server said no\./)).length).toBe(1);
    expect(notices()).toHaveLength(0);
  });
});

describe('a count waiting for the owner', () => {
  const count = (id: string) => ({ id, status: 'waiting', branch_id: branch, branch_name: 'Test Shop A', counted_by_name: `Test Counter ${id}`, created_at: '2026-01-02T08:00:00Z', lines: [] });
  const start = async () => {
    vi.spyOn(retail, 'waitingStocktakes').mockResolvedValue([count('a'), count('b')] as never);
    vi.spyOn(retail, 'getStocktake').mockImplementation(async (id) => count(id) as never);
    const answer = held();
    vi.spyOn(retail, 'commitStocktake').mockReturnValue(answer.promise as never);
    await openRecord('/staff/retail/stock', WaitingCounts, '/staff/retail/stock?review=b', { me, branch, browser: true, straight: true, toast: true });
    await screen.findByText(/^Counted by Test Counter b/);
    act(() => writeParams({ review: 'a' }, true));
    await screen.findByText(/^Counted by Test Counter a/);
    await press(/^Approve/);
    return answer;
  };
  const openB = async () => {
    act(() => writeParams({ review: 'b' }, true));
    await screen.findByText(/^Counted by Test Counter b/);
  };

  it('approved while it is open closes it', async () => {
    const answer = await start();
    await answer.give({});
    await waitFor(() => expect(screen.queryByTestId('waiting-review')).toBeNull());
  });

  it('approved after another one was opened leaves that one open', async () => {
    const answer = await start();
    await openB();
    await answer.give({});
    expect(await screen.findByText(/^Count approved/)).toBeTruthy();
    expect(screen.getByText(/^Counted by Test Counter b/)).toBeTruthy();
  });

  it('refused after another one was opened is told, by who counted', async () => {
    const answer = await start();
    await openB();
    await answer.refuse(new RetailError('The server said no.', 422, 'refused'));
    await waitFor(() => expect(said()).toEqual(['The approval of the count by Test Counter a was not saved. The server said no.']));
  });
});

describe('a payment on one sale of a customer', () => {
  const start = async () => {
    const seller = { ...me, module_capabilities: { retail: [] as string[] } } as Me;
    const answer = held();
    vi.spyOn(retail, 'paySale').mockReturnValue(answer.promise as never);
    const page = await openRecord('/staff/retail/credit-sales/pay/$customerId', CustomerPaymentRoute.options.component, '/staff/retail/credit-sales/pay/RECORD', { me: seller, branch, browser: true, straight: true, toast: true });
    await screen.findByText('Which sale is it for?');
    show('a1');
    await paying('RS-a1');
    await type('Amount received', '45000');
    fireEvent.submit(screen.getByRole('form', { name: 'Record a payment' }));
    await waitFor(() => expect(retail.paySale).toHaveBeenCalledTimes(1));
    return { ...page, answer };
  };
  const show = (sale: string | null) => act(() => writeParams({ sale }, true));
  const paying = (no: string) => waitFor(() => expect(screen.getByTestId('paying-sale').textContent).toContain(no));
  const paid = { sale_balance_minor: 45_000, payment: { amount_minor: 45_000 } };

  it('answered while it is open goes back to the list', async () => {
    const { answer } = await start();
    await answer.give(paid);
    expect(await screen.findByText('Which sale is it for?')).toBeTruthy();
  });

  it('answered after another sale was opened leaves that one open, and the first is offered at what it still owes', async () => {
    const { answer } = await start();
    show('a2');
    await paying('RS-a2');
    // The sales are not read again in this test, so only the answer can say what is left.
    vi.mocked(retail.listSales).mockReturnValue(new Promise(() => undefined));
    await answer.give(paid);
    await waitFor(() => expect(document.querySelector('.toast-success')).not.toBeNull());
    await paying('RS-a2');
    show('a1');
    await paying('RS-a1');
    expect(screen.getByRole('form', { name: 'Record a payment' }).textContent).toContain('Still owes UGX 45,000');
  });

  it('answered after the page went to another customer leaves the person there', async () => {
    const { answer, go, at, router } = await start();
    await go(at('b'));
    await answer.give(paid);
    await waitFor(() => expect(document.querySelector('.toast-success')).not.toBeNull());
    expect(router.state.location.href).toBe(at('b'));
    expect(screen.getByText('Test Buyer b owes')).toBeTruthy();
  });

  it('refused after another sale was opened is told, by the number of its sale', async () => {
    const { answer } = await start();
    show('a2');
    await paying('RS-a2');
    await answer.refuse(new RetailError('The server said no.', 422, 'refused'));
    await waitFor(() => expect(said()).toEqual(['The payment on sale RS-a1 was not saved. The server said no.']));
    await paying('RS-a2');
  });
});

it('a failure of one person is never told to the next at a shared phone', async () => {
  showsFor('person-1');
  const { hold, path, component, address, fill } = CASES[0]!;
  const answer = held();
  const send = hold(answer.promise);
  const { go } = await openRecord(path, component(), address, { me, branch, toast: true });
  await fill();
  await waitFor(() => expect(send.mock.calls).toHaveLength(1));
  await go('/staff/other');
  act(() => showsFor('person-2'));
  await answer.refuse(lost());
  expect(notices()).toHaveLength(0);
});

describe('a late failure', () => {
  const [first] = CASES;
  const start = async (slow?: Promise<unknown>) => {
    const answer = held();
    const send = first!.hold(answer.promise);
    const page = await openRecord(first!.path, first!.component(), first!.address, { me, branch, toast: true, slow });
    await first!.fill();
    await waitFor(() => expect(send.mock.calls).toHaveLength(1));
    return { ...page, answer, key: send.mock.calls[0]?.[1] as string };
  };

  it('that lands while the next page still loads is told', async () => {
    const load = held();
    const { answer, router } = await start(load.promise);
    act(() => router.history.push('/slow'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/slow'));
    expect(router.state.resolvedLocation?.pathname).toBe(first!.path); // the form is still drawn
    await answer.refuse(new RetailError('The server said no.', 422, 'refused'));
    await waitFor(() => expect(said()).toHaveLength(1));
    await load.give(null);
    await screen.findByText('Another page');
    expect(said()[0]).toContain(first!.says);
  });

  it.each([['the app updating', new RetailError('The app is updating.', 409, 'app_updating')], ['no permission', new RetailError('No permission.', 403, 'forbidden')], ['a business that is read only', new RetailError('Read only.', 423, 'read_only')]])(
    'refused for %s after a first try whose answer was lost is not called not saved', async (_why, error) => {
      const { answer, go, key } = await start();
      await markSent(key, () => Promise.reject(lost())).catch(() => undefined);
      await go('/staff/other');
      await answer.refuse(error);
      await waitFor(() => expect(said()).toHaveLength(1));
      expect(said()[0]).toMatch(/may not be saved: the answer was lost/);
    });

  it('names the supplier it was sent for, whatever the form is filled in with next', async () => {
    const { answer, go, at } = await start();
    await go(at('b'));
    await answer.refuse(new RetailError('The server said no.', 422, 'refused'));
    await waitFor(() => expect(said()).toEqual(['The payment to Test Supplier 01 was not saved. The server said no.']));
  });
});

it('a success of one person is never told to the next at a shared phone, by a form that saves by hand either', async () => {
  showsFor('person-1');
  const { path, component, address, hold, fill, saved } = CASES.find((c) => c.name === 'a change to collateral')!;
  const answer = held();
  const send = hold(answer.promise);
  const { go } = await openRecord(path, component(), address, { me, branch, wrap: apis, toast: true });
  await fill();
  await waitFor(() => expect(send.mock.calls).toHaveLength(1));
  await go('/staff/other');
  act(() => showsFor('person-2'));
  await answer.give(saved);
  expect(document.querySelector('.toast')).toBeNull();
});

describe('a new member', () => {
  const path = '/staff/lending/members/new';
  const start = async (photo: boolean) => {
    const answer = held();
    vi.spyOn(members, 'create').mockReturnValue(answer.promise as never);
    const page = await openRecord(path, NewMemberRoute.options.component, path, { me, branch, wrap: apis, toast: true, straight: true });
    await type(/^Full name/, 'Test Borrower 09');
    await type(/^Phone number/, '0700000099');
    await type(/^National ID number/, 'CM000000000099');
    if (photo) {
      fireEvent.change(document.querySelector('#mf-front, #mf-front input, input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], 'front.jpg', { type: 'image/jpeg' })] } });
      await screen.findByText(/front\.jpg/);
    }
    await press(/^Save member/);
    await waitFor(() => expect(members.create).toHaveBeenCalledTimes(1));
    await page.go('/staff/other');
    return { ...page, answer };
  };

  it('refused after the form was left is told by name', async () => {
    const { answer } = await start(false);
    await answer.refuse(new FormError('The server said no.', 422, 'refused'));
    await waitFor(() => expect(said()).toEqual(['The new member Test Borrower 09 was not saved. The server said no.']));
  });

  it('added after the form was left, with a photo that did not go through, says both', async () => {
    vi.spyOn(members, 'uploadDocument').mockRejectedValue(new FormError('The server said no.', 422, 'refused'));
    const { answer, router } = await start(true);
    await answer.give({ ...member('m9'), full_name: 'Test Borrower 09' });
    await waitFor(() => expect(said()).toEqual(['Member Test Borrower 09 is added, but a photo of the ID did not go through. Open the member to add it again.']));
    expect(router.state.location.pathname).toBe('/staff/other');
  });
});

it('an application whose last answer was lost after the form was left, but that did go through, is said as sent', async () => {
  const { path, component, address, fill } = CASES.find((c) => c.name.startsWith('an application'))!;
  const answer = held();
  applications.submit.mockReturnValue(answer.promise);
  const { go, router } = await openRecord(path, component(), address, { me, branch, wrap: apis, toast: true });
  await fill();
  await waitFor(() => expect(applications.submit).toHaveBeenCalledTimes(1));
  await go('/staff/other');
  applications.get.mockImplementation(async (id: string) => ({ ...loan(id, 'submitted'), submitted_by: me.user_id }));
  await answer.refuse(new FormError('Lost.', 0, 'network'));
  expect(await screen.findByText('Application sent for appraisal')).toBeTruthy();
  expect(notices()).toHaveLength(0);
  expect(router.state.location.pathname).toBe('/staff/other');
});

/** A component with a save that also goes to another page, but by a tap of its own (a choice, a link), never when the save is answered. */
const GOES_BY_A_TAP = ['NamedList', 'QuickAddFields'];

it('every component of the staff area that saves and goes to another page asks first whether it is still there', () => {
  const area = join(__dirname, '..', 'areas', 'staff');
  const files = readdirSync(area, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
  const found = files.flatMap((f) => readFileSync(join(area, f), 'utf8').split(/\n(?=(?:export )?function )/)
    .filter((part) => /\buseNavigate\(\)/.test(part) && /onSuccess|sayDone\(/.test(part))
    .map((part) => /function (\w+)/.exec(part)?.[1] ?? f));
  expect(found.filter((name) => !GOES_BY_A_TAP.includes(name))).toEqual([]);
});
