// @vitest-environment jsdom
import type { RouteComponent } from '@tanstack/react-router';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { LendingApiContext } from '../api/lending-context';
import type { ApplicationsApi } from '../api/loan-applications';
import type { MemberRecord } from '../api/members';
import { createCollateralMock, createMembersMock } from '../api/members-mock';
import { investments } from '../api/investments';
import { lending } from '../api/lending';
import { RetailError, retail } from '../api/retail';
import { createMockRetail, mockMe } from '../api/retail-mock';
import { savings } from '../api/savings';
import { markSent } from '../api/sent-keys';
import { Route as ImportsRoute } from '../areas/staff/imports/page';
import { NewRoute as NewApplicationRoute } from '../areas/staff/lending/application-form';
import { NewRoute as NewCollateralRoute } from '../areas/staff/lending/collateral-form';
import { Route as InvestmentRoute } from '../areas/staff/lending/investment';
import { Route as LoanRoute } from '../areas/staff/lending/loan';
import { Route as AccountRoute } from '../areas/staff/lending/savings-account';
import { RepayRoute } from '../areas/staff/retail/advances';
import { RecordRoute as ExpenseRoute } from '../areas/staff/retail/expenses';
import { Route as CustomerPaymentRoute } from '../areas/staff/retail/customer-payment';
import { usePersistedDraft } from '../areas/staff/retail/idempotency';
import { Route as RestockRoute } from '../areas/staff/retail/restock';
import { Route as CreditRoute } from '../areas/staff/retail/supplier-credit-new';
import { Route as PaymentRoute } from '../areas/staff/retail/supplier-payment-new';
import { openRecord } from '../test-utils/record-page';
import { writeParams } from './back';
import { RECORD_IN_QUERY, recordOf } from './record-pages';
import { router as app } from './router';

// Each record is a page of its own (issues #1563 and #1565, ADR-239): a money form opened on one loan, account, investment or supplier
// is never still open, nor holds its amount, when the page goes to another. The pages are the real ones, with the address and the
// rule of the app's own router. Every name, number and amount is invented.

vi.mock('../api/imports', async (original) => ({
  ...(await original<typeof import('../api/imports')>()),
  signOffRuns: async () => [],
  reconciliationOf: async (run: string) => ({ id: `rec-${run}`, run_id: run, version: 1, as_at: '2026-01-02', sha256: run.repeat(64), signable: true, sections: [{ key: 'counts', title: `Rows of import ${run}`, facts: [], checks: [], items: [] }] }),
}));

const base = mockMe('admin');
const me = { ...base, modules: ['lending', 'retail'], module_capabilities: { retail: ['purchasing'] }, permission_scopes: undefined, permissions: [...(base.permissions ?? []), 'lending.loans.read', 'lending.repayments.create', 'lending.savings.read', 'lending.savings.deposit', 'lending.investments.read', 'lending.investments.fund'] } as Me;
const branch = base.branches?.[0]?.id ?? '';
const suppliers = [{ id: 'a', name: 'Test Supplier 01', active: true }, { id: 'b', name: 'Test Supplier 02', active: true }];

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(lending, 'getLoan').mockImplementation(async (id) => ({ id, loan_no: `LN-${id}`, status: 'active', currency: 'UGX', branch_id: branch, member_name: `Borrower ${id}`, balances: { total_outstanding_minor: 90_000 } }));
  vi.spyOn(lending, 'getSchedule').mockResolvedValue({ currency: 'UGX', items: [] });
  vi.spyOn(lending, 'listTransactions').mockResolvedValue([]);
  vi.spyOn(savings, 'getAccount').mockImplementation(async (id) => ({ id, account_no: `SV-${id}`, status: 'active', currency: 'UGX', branch_id: branch, balance_minor: 90_000, available_minor: 90_000 }));
  vi.spyOn(savings, 'listTransactions').mockResolvedValue({ items: [] });
  vi.spyOn(investments, 'get').mockImplementation(async (id) => ({ id, account_no: `IV-${id}`, status: 'pending_funding', currency: 'UGX', branch_id: branch, principal_minor: 90_000 }));
  vi.spyOn(investments, 'statement').mockResolvedValue({ investment: { currency: 'UGX' }, lines: [] } as never);
  vi.spyOn(retail, 'listSuppliers').mockResolvedValue(suppliers as never);
  vi.spyOn(retail, 'supplierOpenItems').mockResolvedValue({ items: [{ id: 'x', kind: 'bill', number: 'SB-1', open_minor: 90_000, date: '2026-01-01', due_date: '2026-01-02', days_past_due: 1 }] } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const open = (path: string, component: RouteComponent | undefined, first: string, more: Partial<Parameters<typeof openRecord>[3]> = {}) => openRecord(path, component, first, { me, branch, ...more });

/** Sent as the app's own client sends it, and never answered: its key may be recorded. */
const unanswered = (...args: unknown[]) => markSent(String(args.at(-1)), () => Promise.reject(new TypeError('Failed to fetch'))) as never;
/** Sent, and refused for certain. */
const refusedFor = (words: string) => async (...args: unknown[]) => {
  await markSent(String(args.at(-1)), async () => ({ response: { status: 422 }, error: { code: 'validation_failed' } }));
  throw new RetailError(words, 422, 'validation_failed');
};

const PAGES = [
  { name: 'loan', path: '/staff/lending/loans/$loanId', at: '/staff/lending/loans/RECORD', route: LoanRoute, button: 'Record repayment', field: /^Amount/, says: 'LN-' },
  { name: 'savings account', path: '/staff/lending/savings/accounts/$accountId', at: '/staff/lending/savings/accounts/RECORD', route: AccountRoute, button: 'Deposit', field: /^Amount/, says: 'SV-' },
  { name: 'investment', path: '/staff/lending/investments/$investmentId', at: '/staff/lending/investments/RECORD', route: InvestmentRoute, button: 'Record funding', field: /^Reference/, says: 'IV-' },
];

describe.each(PAGES)('a form open on one $name', ({ path, at, route, button, field, says }) => {
  const field_ = () => screen.queryByLabelText(field) as HTMLInputElement | null;
  const openForm = async () => {
    fireEvent.click((await screen.findAllByRole('button', { name: button }))[0]!);
    return (await screen.findByLabelText(field)) as HTMLInputElement;
  };

  it('is closed on another one, whose own form is empty, and what was typed is still there on the first', async () => {
    const { go, at: to } = await open(path, route.options.component, at);
    await screen.findAllByText(new RegExp(`${says}a`));
    fireEvent.change(await openForm(), { target: { value: '45000' } });
    await go(to('b'));
    expect((await screen.findAllByText(new RegExp(`${says}b`))).length).toBeGreaterThan(0);
    expect(field_()).toBeNull();
    expect((await openForm()).value).toBe('');
    await go(to('a'));
    expect(field_()).toBeNull();
    expect((await openForm()).value.replace(/,/g, '')).toBe('45000');
  });

  it('stays, with what was typed, when only the query of the address changes', async () => {
    const { go, at: to } = await open(path, route.options.component, at);
    const box = await openForm();
    fireEvent.change(box, { target: { value: '45000' } });
    await go(`${to('a')}?from=2026-01-01`);
    expect(field_()).toBe(box);
  });
});

it('a payment still being saved when the page goes to another loan is kept on its own loan, and its receipt never shows on the other', async () => {
  let answer: (r: unknown) => void = () => undefined;
  const repay = vi.spyOn(lending, 'repay').mockReturnValue(new Promise((done) => { answer = done; }) as never);
  const { go, at } = await open('/staff/lending/loans/$loanId', LoanRoute.options.component, '/staff/lending/loans/RECORD');
  const openForm = async () => {
    fireEvent.click((await screen.findAllByRole('button', { name: 'Record repayment' }))[0]!);
    return (await screen.findByLabelText(/^Amount/)) as HTMLInputElement;
  };
  fireEvent.change(await openForm(), { target: { value: '45000' } });
  fireEvent.submit(screen.getByRole('form', { name: 'Record a repayment' }));
  await waitFor(() => expect(repay).toHaveBeenCalledTimes(1));
  await go(at('b'));
  fireEvent.change(await openForm(), { target: { value: '7000' } });
  await act(async () => answer({ loan_status: 'active', transaction: { txn_type: 'repayment', receipt_no: 'RC-A', amount_minor: 45_000 }, balances: {} }));
  expect(repay.mock.calls[0]?.[0]).toBe('a');
  expect(screen.queryByText('RC-A')).toBeNull();
  // What is being typed for this loan stays, and the one that was saved is not offered again on its own.
  expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('7000');
  await go(at('a'));
  expect((await openForm()).value).toBe('');
});

describe('a payment to one supplier', () => {
  const amount = async () => (await screen.findByLabelText(/^Amount paid/)) as HTMLInputElement;
  const chosen = () => (screen.getByLabelText(/^Supplier/) as HTMLSelectElement).value;

  it('is not carried to another one, and is still there on the first', async () => {
    const { go, at } = await open('/staff/retail/supplier-payments/new', PaymentRoute.options.component, '/staff/retail/supplier-payments/new?supplier=RECORD');
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await go(at('b'));
    await waitFor(() => expect(chosen()).toBe('b'));
    expect((await amount()).value).toBe('');
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('45,000');
  });

  const at = '/staff/retail/supplier-payments/new?supplier=RECORD';
  const page = (more = {}) => open('/staff/retail/supplier-payments/new', PaymentRoute.options.component, at, more);
  const choose = async (id: string) => {
    await waitFor(() => expect(chosen()).not.toBe(id));
    fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: id } });
    await waitFor(() => expect(chosen()).toBe(id));
  };
  const save = async () => {
    await waitFor(() => expect(screen.getByRole('button', { name: /^Save payment/ }).getAttribute('data-not-ready')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^Save payment/ }));
  };

  it('chosen by hand and typed again after a lost answer and a reload goes with the same key: one payment', async () => {
    const pay = vi.spyOn(retail, 'createSupplierPayment').mockImplementation(unanswered);
    const { router } = await page();
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await choose('b');
    expect((await amount()).value).toBe('45,000');
    await save();
    await waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
    await screen.findByRole('alert');
    const address = router.state.location.href;
    cleanup();
    await open('/staff/retail/supplier-payments/new', PaymentRoute.options.component, address, { straight: true });
    await waitFor(() => expect(chosen()).toBe('b'));
    expect((await amount()).value).toBe('45,000');
    await save();
    await waitFor(() => expect(pay).toHaveBeenCalledTimes(2));
    expect(pay.mock.calls.map(([body]) => [body.supplier_id, body.amount_minor])).toEqual([['b', 45_000], ['b', 45_000]]);
    expect(pay.mock.calls[1]?.[1]).toBe(pay.mock.calls[0]?.[1]);
  });

  it('chosen by hand is the page of that supplier: the address says so, the choice keeps the focus, and nothing is left on the first', async () => {
    const { go, at: to, router } = await page();
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await choose('b');
    expect(router.state.location.href).toBe(to('b'));
    expect(document.activeElement).toBe(screen.getByLabelText(/^Supplier/));
    await go(to('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('');
    await go(to('b'));
    await waitFor(() => expect(chosen()).toBe('b'));
    expect((await amount()).value).toBe('45,000');
  });

  it('added in the form is chosen with what was typed, also once its sheet has closed', async () => {
    const added = { id: 'c', name: 'Test Supplier 03', active: true };
    vi.spyOn(retail, 'createSupplier').mockImplementation(async () => {
      vi.spyOn(retail, 'listSuppliers').mockResolvedValue([...suppliers, added] as never);
      return added as never;
    });
    const { router } = await page({ browser: true, straight: true });
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    const field = screen.getByLabelText(/^Supplier/) as HTMLSelectElement;
    fireEvent.change(field, { target: { value: [...field.options].find((o) => o.text.includes('Add a supplier'))!.value } });
    fireEvent.change(await screen.findByLabelText(/^Name of the new supplier/), { target: { value: added.name } });
    fireEvent.click(screen.getByRole('button', { name: 'Add supplier' }));
    await waitFor(() => expect(chosen()).toBe('c'));
    // The step of the sheet goes off the history after it closes: the address must still name the new one.
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.href).toBe(at.replace('RECORD', 'c'));
    expect(chosen()).toBe('c');
    expect((await amount()).value).toBe('45,000');
  });

  it('chosen by hand never writes over what was typed for that supplier before, and loses neither', async () => {
    const { go, at: to } = await page();
    await go(to('b'));
    await waitFor(() => expect(chosen()).toBe('b'));
    fireEvent.change(await amount(), { target: { value: '7000' } });
    await go(to('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await choose('b');
    expect((await amount()).value).toBe('7,000');
    await go(to('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('45,000');
  });

  it('already sent for one supplier keeps its key there: another one chosen after it is a payment of its own', async () => {
    const pay = vi.spyOn(retail, 'createSupplierPayment').mockImplementation(unanswered);
    const { go, at: to } = await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await save();
    await screen.findByRole('alert');
    await choose('b');
    // Nothing of a payment that may have gone through already is left on another supplier.
    expect((await amount()).value).toBe('');
    fireEvent.change(await amount(), { target: { value: '7000' } });
    await save();
    await waitFor(() => expect(pay).toHaveBeenCalledTimes(2));
    await go(to('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('45,000');
    await save();
    await waitFor(() => expect(pay).toHaveBeenCalledTimes(3));
    const keys = pay.mock.calls.map((c) => c[1]);
    expect(pay.mock.calls.map(([body]) => [body.supplier_id, body.amount_minor])).toEqual([['a', 45_000], ['b', 7_000], ['a', 45_000]]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('refused for certain goes along to the right supplier, but not once an earlier answer was lost', async () => {
    const pay = vi.spyOn(retail, 'createSupplierPayment').mockImplementation(refusedFor('Not this supplier.') as never);
    await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await save();
    await screen.findByRole('alert');
    await choose('b');
    expect((await amount()).value).toBe('45,000');
    // Lost, then refused: the refusal says nothing of the first request.
    pay.mockImplementation(unanswered);
    await save();
    await waitFor(() => expect(pay).toHaveBeenCalledTimes(2));
    await screen.findByRole('alert');
    pay.mockImplementation(refusedFor('Not this supplier.') as never);
    await save();
    await screen.findByText(/Not this supplier/);
    expect(pay.mock.calls.map(([body]) => [body.supplier_id, body.amount_minor])).toEqual([['a', 45_000], ['b', 45_000], ['b', 45_000]]);
    await choose('a');
    expect((await amount()).value).toBe('');
  });

  it('already sent leaves no copy on the form without a supplier either', async () => {
    vi.spyOn(retail, 'createSupplierPayment').mockImplementation(unanswered);
    await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await save();
    await screen.findByRole('alert');
    await choose('');
    expect((await amount()).value).toBe('');
  });

  it('keeps its supplier while it is being saved, and lets another be chosen once the answer is here', async () => {
    let refuse: (e: unknown) => void = () => undefined;
    vi.spyOn(retail, 'createSupplierPayment').mockReturnValue(new Promise((_, no) => { refuse = no; }) as never);
    await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    const field = screen.getByLabelText(/^Supplier/) as HTMLSelectElement;
    expect(field.disabled).toBe(false);
    await save();
    await waitFor(() => expect(field.disabled).toBe(true));
    await act(async () => refuse(new TypeError('Failed to fetch')));
    await waitFor(() => expect(field.disabled).toBe(false));
  });
});

describe('a credit note against one invoice', () => {
  const path = '/staff/retail/supplier-credits/new';
  const bill = (id: string) => ({ id, bill_no: `SB-${id}`, supplier_ref: `T-${id}`, status: 'posted', open_minor: 90_000, total_minor: 90_000, lines: [{ id: `line-${id}`, description: 'Test item', qty: '10', unit_cost_minor: 9_000, line_total_minor: 90_000 }] });
  beforeEach(() => {
    vi.spyOn(retail, 'listSupplierBills').mockResolvedValue({ items: [bill('a'), bill('b')] } as never);
    vi.spyOn(retail, 'getSupplierBill').mockImplementation(async (id) => bill(id) as never);
    vi.spyOn(retail, 'listSupplierCredits').mockResolvedValue({ items: [] } as never);
  });
  const total = async () => (await screen.findByLabelText('Credit total, as printed')) as HTMLInputElement;
  const save = () => screen.getByRole('button', { name: /^Save credit note/ });
  const fill = async (amount: string) => {
    fireEvent.click(await screen.findByLabelText(/^A price adjustment/));
    fireEvent.change(await screen.findByLabelText(/^Amount to take off/), { target: { value: amount } });
    fireEvent.change(screen.getByLabelText(/^Supplier's credit note number/), { target: { value: 'CN-T' } });
    fireEvent.change(screen.getByLabelText(/^Why is it given/), { target: { value: 'Agreed with them on the phone' } });
    fireEvent.change(await total(), { target: { value: amount } });
    await waitFor(() => expect(save().getAttribute('data-not-ready')).toBeNull());
  };

  it('is not on another invoice, and a save whose answer was lost goes again with its key', async () => {
    const send = vi.spyOn(retail, 'createSupplierCredit').mockImplementation(unanswered);
    const { go, at } = await open(path, CreditRoute.options.component, `${path}?bill=RECORD`);
    await fill('45000');
    fireEvent.click(save());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await screen.findByRole('alert');
    await go(at('b'));
    await waitFor(() => expect(screen.getByTestId('credit-invoice').textContent).toContain('SB-b'));
    expect((await total()).value).toBe('');
    await fill('7000');
    fireEvent.click(save());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    await go(at('a'));
    await waitFor(() => expect(screen.getByTestId('credit-invoice').textContent).toContain('SB-a'));
    expect((await total()).value).toBe('45,000');
    fireEvent.click(save());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls.map(([body]) => [body.bill_id, body.total_minor])).toEqual([['a', 45_000], ['b', 7_000], ['a', 45_000]]);
    const keys = send.mock.calls.map((c) => c[1]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('keeps its invoice while it is being saved', async () => {
    vi.spyOn(retail, 'createSupplierCredit').mockReturnValue(new Promise(() => undefined) as never);
    await open(path, CreditRoute.options.component, `${path}?bill=RECORD`);
    await fill('45000');
    const other = () => screen.getByRole('button', { name: 'Choose another invoice' }) as HTMLButtonElement;
    expect(other().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() => expect(other().disabled).toBe(true));
  });

  it('chosen by hand puts the invoice in the address, and a reload keeps the note and its key', async () => {
    const { router } = await open(path, CreditRoute.options.component, path, { straight: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Credit invoice SB-b' }));
    const note = async () => (await screen.findByLabelText(/^Note/)) as HTMLInputElement;
    fireEvent.change(await note(), { target: { value: 'For this invoice' } });
    await waitFor(() => expect(router.state.location.href).toBe(`${path}?bill=b`));
    const kept = () => Object.keys(sessionStorage).filter((k) => k.startsWith('retail-draft:supplier-credit:') && (sessionStorage.getItem(k) ?? '').includes('For this invoice')).map((k) => (JSON.parse(sessionStorage.getItem(k) ?? '{}') as { key: string }).key);
    const before = kept();
    expect(before).toHaveLength(1);
    cleanup();
    await open(path, CreditRoute.options.component, `${path}?bill=b`, { straight: true });
    expect((await note()).value).toBe('For this invoice');
    expect(kept()).toEqual(before);
    // Choose another invoice leaves this one for the search, as before.
    fireEvent.click(await screen.findByRole('button', { name: 'Choose another invoice' }));
    expect(await screen.findByRole('button', { name: 'Credit invoice SB-b' })).toBeTruthy();
    expect(kept()).toEqual([]);
  });

  it('Choose another invoice leaves a note that may be saved where it is, with its key (#1571)', async () => {
    const send = vi.spyOn(retail, 'createSupplierCredit').mockRejectedValue(new RetailError('Something went wrong.', 500));
    const { router } = await open(path, CreditRoute.options.component, `${path}?bill=a`, { straight: true });
    await fill('45000');
    fireEvent.click(save());
    await screen.findByTestId('maybe-saved');
    fireEvent.click(screen.getByRole('button', { name: 'Choose another invoice' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Credit invoice SB-b' }));
    await waitFor(() => expect(router.state.location.href).toBe(`${path}?bill=b`));
    expect((await total()).value).toBe('');
    expect(screen.queryByTestId('maybe-saved')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another invoice' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Credit invoice SB-a' }));
    await waitFor(async () => expect((await total()).value).toBe('45,000'));
    fireEvent.click(save());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[1]).toBe(send.mock.calls[0]?.[1]);
  });
});

describe('a repayment of one advance', () => {
  const path = '/staff/retail/advances/repay';
  const advance = (id: string) => ({ id, advance_no: `ADV-${id}`, branch_id: branch, party_name: `Test Owner ${id}`, principal_minor: 90_000, repaid_minor: 0, balance_minor: 90_000 });
  const page = () => open(path, RepayRoute.options.component, `${path}?advance=RECORD`);
  const amount = async () => (await screen.findByLabelText('Amount repaid')) as HTMLInputElement;
  const chosen = () => (screen.getByLabelText('Advance being repaid') as HTMLSelectElement).value;
  beforeEach(() => void vi.spyOn(retail, 'listAdvances').mockResolvedValue([advance('a'), advance('b')] as never));

  it('is not carried to another one, and is still there on the first', async () => {
    const { go, at } = await page();
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await go(at('b'));
    await waitFor(() => expect(chosen()).toBe('b'));
    expect((await amount()).value).toBe('');
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('45,000');
  });

  it('answered late leaves alone what is being typed for another one, also after a reload', async () => {
    let answer: (r: unknown) => void = () => undefined;
    const repay = vi.spyOn(retail, 'createRepayment').mockReturnValue(new Promise((done) => { answer = done; }) as never);
    const { go, at } = await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save repayment/ }));
    await waitFor(() => expect(repay).toHaveBeenCalledTimes(1));
    await go(at('b'));
    fireEvent.change(await amount(), { target: { value: '7000' } });
    await act(async () => answer({ id: 'r1', amount_minor: 45_000 }));
    expect((await amount()).value).toBe('7,000');
    cleanup();
    await open(path, RepayRoute.options.component, at('b'), { straight: true });
    await waitFor(() => expect(chosen()).toBe('b'));
    expect((await amount()).value).toBe('7,000');
    cleanup();
    await open(path, RepayRoute.options.component, at('a'), { straight: true });
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('');
  });

  it('chosen by hand goes with its amount to the page of that advance, and the next one after a save starts with none', async () => {
    vi.spyOn(retail, 'createRepayment').mockResolvedValue({ id: 'r1', amount_minor: 45_000, balance_minor: 45_000 } as never);
    const { at, router } = await page();
    fireEvent.change(await amount(), { target: { value: '45000' } });
    fireEvent.change(screen.getByLabelText('Advance being repaid'), { target: { value: 'b' } });
    await waitFor(() => expect(router.state.location.href).toBe(at('b')));
    await waitFor(() => expect(chosen()).toBe('b'));
    expect((await amount()).value).toBe('45,000');
    fireEvent.click(screen.getByRole('button', { name: /^Save repayment/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record another repayment' }));
    await waitFor(() => expect(chosen()).toBe(''));
    expect(router.state.location.href).toBe(path);
    expect((await amount()).value).toBe('');
    // The same advance again is a choice like any other.
    fireEvent.change(screen.getByLabelText('Advance being repaid'), { target: { value: 'b' } });
    await waitFor(() => expect(chosen()).toBe('b'));
  });

  // The address moves before the page does, and the shell draws the page once more in between (review of #1567).
  const choose = async (id: string) => {
    await waitFor(() => expect(chosen()).not.toBe(id));
    fireEvent.change(screen.getByLabelText('Advance being repaid'), { target: { value: id } });
    await waitFor(() => expect(chosen()).toBe(id));
  };
  const save = async (value?: string) => {
    if (value !== undefined) fireEvent.change(await amount(), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: /^Save repayment/ }));
  };
  const lost = () => vi.spyOn(retail, 'createRepayment').mockImplementation(unanswered);
  const sent = (repay: ReturnType<typeof lost>) => repay.mock.calls.map(([id, body]) => [id, body.amount_minor]);

  it('whose answer was lost stays with its advance: another one chosen after it has a form and a key of its own', async () => {
    const repay = lost();
    const { go, at, router } = await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    await save('45000');
    await screen.findByRole('alert');
    await choose('b');
    expect(router.state.location.href).toBe(at('b'));
    expect((await amount()).value).toBe('');
    await save('7000');
    await waitFor(() => expect(repay).toHaveBeenCalledTimes(2));
    await screen.findByRole('alert');
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('45,000');
    await save();
    await waitFor(() => expect(repay).toHaveBeenCalledTimes(3));
    expect(sent(repay)).toEqual([['a', 45_000], ['b', 7_000], ['a', 45_000]]);
    const keys = repay.mock.calls.map((c) => c[2]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('chosen by hand never writes over one already sent for that advance: it goes again with its own amount and key', async () => {
    const repay = lost();
    const { go, at } = await page();
    await go(at('b'));
    await waitFor(() => expect(chosen()).toBe('b'));
    await save('7000');
    await screen.findByRole('alert');
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await choose('b');
    expect((await amount()).value).toBe('7,000');
    await save();
    await waitFor(() => expect(repay).toHaveBeenCalledTimes(2));
    expect(sent(repay)).toEqual([['b', 7_000], ['b', 7_000]]);
    expect(repay.mock.calls[1]?.[2]).toBe(repay.mock.calls[0]?.[2]);
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('45,000');
  });

  it('pays the advance the address names when the page went straight from one to the other, and back', async () => {
    const repay = lost();
    const { go, at, router } = await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    act(() => router.history.back());
    await waitFor(() => expect(chosen()).toBe('b'));
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    await save('45000');
    await waitFor(() => expect(repay).toHaveBeenCalledTimes(1));
    expect(sent(repay)).toEqual([['a', 45_000]]);
  });

  it('keeps its advance while it is being saved', async () => {
    vi.spyOn(retail, 'createRepayment').mockReturnValue(new Promise(() => undefined) as never);
    await page();
    await waitFor(() => expect(chosen()).toBe('a'));
    const field = screen.getByLabelText('Advance being repaid') as HTMLSelectElement;
    expect(field.disabled).toBe(false);
    await save('45000');
    await waitFor(() => expect(field.disabled).toBe(true));
  });
});

it('a form given another draft name while it is open keeps the draft it opened with, and writes nothing under the other name', () => {
  const form = renderHook(({ name }) => usePersistedDraft(name, { amount: '' }), { initialProps: { name: 'test-pay:a' } });
  act(() => form.result.current.setDraft({ amount: '45000' }));
  const { key } = form.result.current;
  form.rerender({ name: 'test-pay:b' });
  act(() => form.result.current.setDraft({ amount: '46000' }));
  act(() => form.result.current.sending());
  expect(sessionStorage.getItem('retail-draft:test-pay:b')).toBeNull();
  expect(sessionStorage.getItem('retail-draft-busy:test-pay:b')).toBeNull();
  expect(JSON.parse(sessionStorage.getItem('retail-draft:test-pay:a') ?? '{}')).toMatchObject({ key, draft: { amount: '46000' } });
  expect(form.result.current.name).toBe('test-pay:a');
});

describe('the other forms whose record is in the query', () => {
  it('Buy stock again: the lines typed over one purchase are not on another, and are still there on the first', async () => {
    Object.assign(retail, createMockRetail());
    const [item] = await retail.listProducts({});
    const bought = (qty: string) => retail.createPurchase({ supplier_id: 's0000000-0000-4000-8000-000000000001', purchased_on: '2026-01-02', payment_method: 'cash', lines: [{ product_id: item?.id ?? '', cost_minor: 1000, qty_by_branch: [{ branch_id: branch, qty }] }] } as never, `k-${qty}`);
    const [a, b] = [await bought('4'), await bought('9')];
    const path = '/staff/retail/restock';
    const { go } = await open(path, RestockRoute.options.component, `${path}?again=${a.id}`, { straight: true });
    fireEvent.change(await screen.findByDisplayValue('4'), { target: { value: '3' } });
    await go(`${path}?again=${b.id}`);
    expect(await screen.findByDisplayValue('9')).toBeTruthy();
    expect(screen.queryByDisplayValue('3')).toBeNull();
    await go(`${path}?again=${a.id}`);
    expect(await screen.findByDisplayValue('3')).toBeTruthy();
  });

  it('Change an expense: opens on the expense in the address, never on the one before it', async () => {
    const path = '/staff/retail/expenses/new';
    const row = (id: string, amount_minor: number) => ({ id, branch_id: branch, business_date: '2026-01-02', amount_minor, category_id: 'c1', category_name: 'Test category 01', item_id: 'i1', item_name: 'Test item 01' });
    vi.spyOn(retail, 'listExpenses').mockResolvedValue([row('a', 4000), row('b', 9000)] as never);
    vi.spyOn(retail, 'listExpenseCategories').mockResolvedValue([] as never);
    const { go, at } = await open(path, ExpenseRoute.options.component, `${path}?edit=RECORD&day=2026-01-02`);
    const amount = async () => (await screen.findByLabelText('Amount')) as HTMLInputElement;
    await waitFor(async () => expect((await amount()).value).toBe('4,000'));
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await go(at('b'));
    await waitFor(async () => expect((await amount()).value).toBe('9,000'));
    await go(at('a'));
    await waitFor(async () => expect((await amount()).value).toBe('45,000'));
  });

  const member = (id: string) => ({ id, branch_id: branch, member_no: `M-${id}`, full_name: `Test Borrower ${id}`, status: 'active', kyc_status: 'verified', version: 1 }) as MemberRecord;
  const lender = () => ({ ...me, permissions: [...(me.permissions ?? []), 'lending.members.read', 'lending.loans.create', 'lending.collateral.read', 'lending.collateral.manage'] }) as Me;
  const lendingApis = (page: ReactNode) => (
    <LendingApiContext.Provider value={{ members: createMembersMock([member('a'), member('b')]).api, collateral: createCollateralMock([]).api, applications: { products: async () => [], drafts: async () => [] } as unknown as ApplicationsApi }}>{page}</LendingApiContext.Provider>
  );

  it.each([
    { name: 'New loan application', path: '/staff/lending/applications/new', component: () => NewApplicationRoute.options.component, field: /^Amount asked for/ },
    { name: 'Register collateral', path: '/staff/lending/collateral/new', component: () => NewCollateralRoute.options.component, field: /^What it is worth/ },
  ])('$name: an amount typed for one member is not on the form of another', async ({ path, component, field }) => {
    const { go, at } = await open(path, component(), `${path}?memberId=RECORD`, { me: lender(), wrap: lendingApis });
    expect((await screen.findAllByText(/Test Borrower a/)).length).toBeGreaterThan(0);
    fireEvent.change(await screen.findByLabelText(field), { target: { value: '45000' } });
    await go(at('b'));
    expect((await screen.findAllByText(/Test Borrower b/)).length).toBeGreaterThan(0);
    expect(((await screen.findByLabelText(field)) as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(/Test Borrower a/)).toBeNull();
  });

  it('Imports to sign off: the figures and the name typed are those of the import in the address', async () => {
    const path = '/staff/setup/imports';
    const signer = { ...me, permissions: [...(me.permissions ?? []), 'core.imports.sign_off'] } as Me;
    const { go, at } = await open(path, ImportsRoute.options.component, `${path}?run=RECORD`, { me: signer });
    expect(await screen.findByText('Rows of import a')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Your name/), { target: { value: 'Test Owner 01' } });
    await go(at('b'));
    expect(await screen.findByText('Rows of import b')).toBeTruthy();
    expect(screen.queryByText('Rows of import a')).toBeNull();
    expect((screen.getByLabelText(/^Your name/) as HTMLInputElement).value).toBe('');
  });
});

it('a credit note number typed for one invoice is not carried to another', async () => {
  vi.spyOn(retail, 'getSupplierBill').mockImplementation(async (id) => ({ id, bill_no: `SB-${id}`, lines: [] }) as never);
  vi.spyOn(retail, 'listSupplierCredits').mockResolvedValue({ items: [] } as never);
  const { go, at } = await open('/staff/retail/supplier-credits/new', CreditRoute.options.component, '/staff/retail/supplier-credits/new?bill=RECORD');
  const note = async () => (await screen.findByLabelText(/^Note/)) as HTMLInputElement;
  fireEvent.change(await note(), { target: { value: 'For the first invoice' } });
  await go(at('b'));
  expect((await note()).value).toBe('');
  await go(at('a'));
  expect((await note()).value).toBe('For the first invoice');
});

describe('Record payment from a customer', () => {
  const path = '/staff/retail/credit-sales/pay/$customerId';
  /** Two sales of each customer, as RS-a1 of 90,000 and RS-a2 of 60,000 of customer a. */
  const owedBy = (id: string) => [1, 2].map((n) => ({
    id: `${id}${n}`, sale_no: `RS-${id}${n}`, branch_id: branch, customer_id: id, buyer_name: `Test Buyer ${id}`, payment_method: 'credit', status: 'completed', sale_date: `2026-01-0${n}`,
    created_at: `2026-01-0${n}T08:00:00Z`, total_minor: 120_000 - n * 30_000, paid_minor: 0, balance_minor: 120_000 - n * 30_000, lines: [],
  }));
  const amount = async () => (await screen.findByLabelText('Amount received')) as HTMLInputElement;
  const pay = async (label: string) => fireEvent.submit(await screen.findByRole('form', { name: label }));

  beforeEach(() => {
    vi.spyOn(retail, 'customerBalance').mockImplementation(async (id) => ({ customer_id: id, currency: 'UGX', balance_minor: 150_000, open_sales: owedBy(id).map((s) => ({ ...s, sale_id: s.id })) }) as never);
    vi.spyOn(retail, 'customerAccount').mockImplementation(async (id) => ({ customer_id: id, name: `Test Buyer ${id}`, currency: 'UGX', balance_minor: 150_000, version: 1 }) as never);
    vi.spyOn(retail, 'listSales').mockImplementation(async (query) => ({ items: owedBy((query as { customerId?: string }).customerId ?? '') }) as never);
  });

  it('a payment on its way for one customer leaves nothing on the form of another: no amount, no chosen sale, and another key', async () => {
    const sent = vi.spyOn(retail, 'payOnAccount').mockImplementation(() => new Promise(() => undefined));
    const accounts = { ...me, module_capabilities: { retail: ['customer_accounts'] } } as Me;
    const { go, at } = await open(path, CustomerPaymentRoute.options.component, '/staff/retail/credit-sales/pay/RECORD', { me: accounts, browser: true });
    const chosen = () => screen.getByRole('checkbox', { name: 'Choose which sales it pays' }) as HTMLInputElement;
    fireEvent.change(await amount(), { target: { value: '45000' } });
    fireEvent.click(chosen());
    fireEvent.change(await screen.findByLabelText(/^RS-a2/), { target: { value: '45000' } });
    await pay('Record a payment');
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));

    await go(at('b'));
    expect(await screen.findByText('Test Buyer b owes')).toBeTruthy();
    expect((await amount()).value).toBe('');
    expect(chosen().checked).toBe(false);
    fireEvent.change(await amount(), { target: { value: '7000' } });
    await pay('Record a payment');
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));

    // Back on the first, what was sent is still there, and goes again under its own key.
    await go(at('a'));
    await waitFor(async () => expect((await amount()).value).toBe('45,000'));
    expect(chosen().checked).toBe(true);
    await pay('Record a payment');
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(3));
    const [first, second, third] = sent.mock.calls;
    expect([first?.[0], second?.[0], third?.[0]]).toEqual(['a', 'b', 'a']);
    expect(second?.[1]).toMatchObject({ amount_minor: 7000 });
    expect(JSON.stringify(second?.[1])).not.toContain('a2');
    expect(second?.[2]).not.toBe(first?.[2]);
    expect(third?.[2]).toBe(first?.[2]);
  });

  it('a payment on its way for one sale leaves nothing on the form of another sale of the same customer', async () => {
    const sent = vi.spyOn(retail, 'paySale').mockImplementation(() => new Promise(() => undefined));
    const seller = { ...me, module_capabilities: { retail: [] as string[] } } as Me;
    const one = '/staff/retail/credit-sales/pay/a';
    const { go } = await open(path, CustomerPaymentRoute.options.component, `${one}?sale=a1`, { me: seller, browser: true, straight: true });
    // As a tap in the list and Back do.
    const show = (id: string) => act(() => writeParams({ sale: id }, true));
    expect((await screen.findByTestId('paying-sale')).textContent).toContain('RS-a1');
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await pay('Record a payment');
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));

    show('a2');
    await waitFor(() => expect(screen.getByTestId('paying-sale').textContent).toContain('RS-a2'));
    // It opens on what this sale owes, not on what was typed for the other.
    expect((await amount()).value).toBe('60,000');
    fireEvent.change(await amount(), { target: { value: '7000' } });
    await pay('Record a payment');
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));

    show('a1');
    await waitFor(async () => expect((await amount()).value).toBe('45,000'));
    const [first, second] = sent.mock.calls;
    expect([first?.[0], second?.[0]]).toEqual(['a1', 'a2']);
    expect(second?.[1]).toMatchObject({ amount_minor: 7000 });
    expect(second?.[2]).not.toBe(first?.[2]);
    // By a link that changes only the sale.
    await go(`${one}?sale=a2`);
    await waitFor(() => expect(screen.getByTestId('paying-sale').textContent).toContain('RS-a2'));
    expect((await amount()).value).toBe('7,000');
    // A sale of this customer is not opened over the next one.
    await go('/staff/retail/credit-sales/pay/b?sale=a1');
    expect(await screen.findByText('Which sale is it for?')).toBeTruthy();
    expect(screen.queryByText(/RS-a1/)).toBeNull();
  });
});

/** Names a route reads that say no record a form could stay open over, each with why. */
const NO_RECORD: Record<string, Record<string, string>> = {
  '/staff/feedback': { ask: 'the question to start with; the form has it as its own key' },
  '/staff/retail/banking/new': { earlier: 'the day up to which cash is not banked; the shop has the one form and its draft, the amount comes from the cash book' },
  '/staff/retail/cash-summary': { day: 'a day to look at' },
  '/staff/retail/cash-summary/why': { branch: 'a shop to look at', day: 'a day to look at' },
  '/staff/retail/catalogue/products': { category: 'a filter', unit: 'a filter', price: 'moved at once to ?item=, below', packs: 'a line of help over the list' },
  '/staff/retail/credit-sales': { sale: 'opened in place over the list, under its own key, below' },
  '/staff/retail/expenses': { branch: 'a filter', day: 'a filter' },
  '/staff/retail/expenses/new': { branch: 'where to look the expense up', day: 'where to look the expense up' },
  '/staff/retail/items/$productId': { branch: 'the shop whose stock is shown' },
  '/staff/retail/prices-to-check': { delivery: 'a filter; the list has the items and their versions as its key' },
  '/staff/retail/quick-add': { name: 'the name to start a new item with' },
  '/staff/retail/returns/new/$saleId': { line: 'the line of the sale in the path to tick first' },
  '/staff/retail/sale': { item: 'an item to put in the cart, which stays', branch: 'the shop to sell from' },
  '/staff/retail/sales': { sale: 'taken to the page of the sale' },
  '/staff/retail/stock': { item: 'the item to show in the list', branch: 'the shop to show' },
  '/staff/retail/stocktake': { item: 'an item to put in the count, one count for each shop', from: 'where to go back to', finish: 'a kept count to take up again' },
  '/staff/retail/usage-history': { branch: 'a filter', from: 'a filter', to: 'a filter', kind: 'a filter' },
};

/** Names a page reads from its address itself, each with what keeps a form off another record, or why it is no record. */
const READ_BY_THE_PAGE: Record<string, Record<string, string>> = {
  'app/ui/EmptyChoice.tsx': { back: 'where to go back to' },
  'app/ui/ExportButton.tsx': { export: 'a file being made' },
  'areas/onboarding/forms.ts': { ref: 'who sent the person' },
  'areas/onboarding/link-not-found.tsx': { name: 'the name in the link' },
  'areas/staff/feedback/page.tsx': { ask: 'the key of the form' },
  'areas/staff/imports/page.tsx': { run: 'a record: in RECORD_IN_QUERY' },
  'areas/staff/insights/page.tsx': { grain: 'a filter', officer: 'a filter', product: 'a filter', range: 'a filter', rows: 'rows to read, no form', tab: 'a tab' },
  'areas/staff/page-menu.tsx': { item: 'which menu to show' },
  'areas/staff/retail/advances.tsx': { advance: 'a record: AdvanceDetail has it as its key, Repay an advance is in RECORD_IN_QUERY', show: 'an old link', tab: 'which list to show', who: 'the person whose advances are listed, no form' },
  'areas/staff/retail/banking.tsx': { day: 'a day to look at', earlier: 'the day up to which cash is not banked, no record' },
  'areas/staff/retail/cash-records.tsx': { by: 'how the list is grouped', day: 'a day to look at', on: 'a day to look at', paid: 'a filter: the cash of the drawer alone', record: 'a record: CashRecordView has it as its key' },
  'areas/staff/retail/cash-steps.tsx': { record: 'a record: CashRecordView has it as its key' },
  'areas/staff/retail/cash-summary.tsx': { by: 'how the list is grouped', day: 'a day to look at', days: 'a filter' },
  'areas/staff/retail/cash-ui.tsx': { branch: 'the shop a link names, no form' },
  'areas/staff/retail/cash-why.tsx': { branch: 'a shop to look at', day: 'a day to look at' },
  'areas/staff/retail/catalogue-import.tsx': { shop: 'the shop to start with' },
  'areas/staff/retail/catalogue-products.tsx': { category: 'a filter', item: 'a record: both its forms have the item as their key', packs: 'a line of help', price: 'moved at once to ?item=', unit: 'a filter' },
  'areas/staff/retail/controls.tsx': { sale: 'a record: OpenSale has it as its key' },
  'areas/staff/retail/customer-payment.tsx': { sale: 'a record: PayPanel has it as its key and in its draft; the customer is in the path' },
  'areas/staff/retail/evaluation.tsx': { profit: 'a filter', shop: 'a filter' },
  'areas/staff/retail/expenses.tsx': { branch: 'where to look the expense up', day: 'a filter', edit: 'a record: in RECORD_IN_QUERY', view: 'a tab' },
  'areas/staff/retail/landed-cost-new.tsx': { receipt: 'a delivery added to the one draft, which can hold several' },
  'areas/staff/retail/orders.tsx': { source: 'a filter', step: 'a filter' },
  'areas/staff/retail/price-lists.tsx': { list: 'a record: Items has it in its key' },
  'areas/staff/retail/prices-to-check.tsx': { delivery: 'a filter' },
  'areas/staff/retail/quick-add.tsx': { name: 'the name to start a new item with' },
  'areas/staff/retail/remembered.ts': { days: 'a filter' },
  'areas/staff/retail/reports-open.ts': { as: 'the flat list for the visit, no record' },
  'areas/staff/retail/restock.tsx': { again: 'a record: in RECORD_IN_QUERY', edit: 'a record: in RECORD_IN_QUERY' },
  'areas/staff/retail/restocks.tsx': { by: 'how the list is grouped', show: 'a filter' },
  'areas/staff/retail/sale-pictures.tsx': { pick: 'how items are shown' },
  'areas/staff/retail/sale.tsx': { branch: 'the shop to sell from', item: 'an item to put in the cart' },
  'areas/staff/retail/sales.tsx': {
    amounts: 'a filter', by: 'a filter', day: 'a filter', days: 'a filter', due: 'a filter', paid: 'a filter', product: 'a filter', sale: 'a record: OpenSale has it as its key',
    seller: 'a filter', shop: 'a filter', show: 'a filter', sold: 'a filter', sort: 'a filter', view: 'a filter', who: 'the buyer whose row is open',
  },
  'areas/staff/retail/screen-link.tsx': { '*': 'hands the query on to the pages above and below' },
  'areas/staff/retail/stock.tsx': { branch: 'the shop to show', item: 'the item to show in the list' },
  'areas/staff/retail/stocktake-waiting.tsx': { review: 'a record: WaitingReview has it as its key' },
  'areas/staff/retail/stocktake.tsx': { finish: 'a kept count to take up again', from: 'where to go back to', item: 'an item to put in the count' },
  'areas/staff/retail/supplier-credit-new.tsx': { bill: 'a record: in RECORD_IN_QUERY' },
  'areas/staff/retail/supplier-payment-new.tsx': { supplier: 'a record: in RECORD_IN_QUERY' },
  'areas/staff/retail/supplier-payables.tsx': { who: 'the supplier whose debt is shown, no form' },
  'areas/staff/retail/transfer.tsx': { '*': 'goods to start a new stock move with' },
  'areas/staff/retail/transfers.tsx': { move: 'a record: TransferDetail has it as its key' },
  'areas/staff/retail/usage-history.tsx': { branch: 'a filter', by: 'how the list is grouped', days: 'a filter', from: 'a filter', kind: 'a filter', to: 'a filter' },
};

const SRC = join(__dirname, '..');
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.|^test-utils/.test(f)).map((f) => join(SRC, f));

/** The names a page's source reads from its address itself, not through its route's validateSearch. */
function namesInSource(text: string): string[] {
  const names = new Set<string>();
  const add = (re: RegExp) => { for (const m of text.matchAll(re)) names.add(m[1]!); };
  add(/\buseAddress(?:Record|Open|Json|Text|Value)(?:<(?:[^<>]|<[^<>]*>)*>)?\('(\w+)'/g);
  // The query as useAddress hands it over, whatever the page calls it.
  for (const [, taken, whole] of text.matchAll(/const (?:\{ search(?:: (\w+))?[^}]*\}|(\w+)) = useAddress\(\)/g)) {
    add(new RegExp(`(?<![.\\w])${whole ? `${whole}\\.search` : (taken ?? 'search')}\\.(\\w+)`, 'g'));
  }
  add(/new URLSearchParams\([^;\n]*?\)\.get\('(\w+)'\)/g);
  add(/location\.search as (?:Record<string, unknown>|\{[^}]*\})\)\.(\w+)/g);
  for (const m of text.matchAll(/(?:useSearch\(\{ strict: false \}\)|location\.search(?: \?\? \{\})?\)?(?: \}\))?) as \{([^}]*)\}/g)) {
    for (const n of m[1]!.matchAll(/(\w+)\?:/g)) names.add(n[1]!);
  }
  for (const [, query] of text.matchAll(/const (\w+) = new URLSearchParams\([^\n]*location/g)) add(new RegExp(`\\b${query}\\.get\\('(\\w+)'\\)`, 'g'));
  // It takes the query whole: what it does with it cannot be read from here, so it is declared as such.
  if (names.size === 0 && /state\.location\.search|useSearch\(\{ strict: false/.test(text)) names.add('*');
  return [...names].sort();
}

/** The names a route's own validateSearch reads. */
function namesRead(id: string): string[] {
  const names = new Set<string>();
  const spy = new Proxy({}, { get: (_, name) => { if (typeof name === 'string') names.add(name); return 'x'; } });
  (app.routesById as unknown as Record<string, { options: { validateSearch?: (s: Record<string, unknown>) => unknown } }>)[id]?.options.validateSearch?.(spy);
  return [...names];
}

describe('the rule of the router', () => {
  const routes = Object.entries(app.routesById as unknown as Record<string, { fullPath: string; options: { remountDeps?: unknown; validateSearch?: (s: Record<string, unknown>) => Record<string, unknown> } }>);

  it('is the one the app uses, on every page: none has a rule of its own', () => {
    expect(app.options.defaultRemountDeps).toBe(recordOf);
    expect(routes.filter(([, r]) => r.options.remountDeps !== undefined).map(([id]) => id)).toEqual([]);
  });

  // The key the app's own router gives a page, from the very option it runs with.
  const key = (routeId: string, params: object, search: object) => JSON.stringify((app.options.defaultRemountDeps as unknown as typeof recordOf)({ routeId, params, search }));

  it('draws every page with an id in its path anew for another id, and not for another query', () => {
    const withId = routes.filter(([, r]) => r.fullPath.includes('$'));
    expect(withId.length).toBeGreaterThan(30);
    for (const [id, r] of withId) {
      const names = [...r.fullPath.matchAll(/\$(\w+)/g)].map((m) => m[1]!);
      const of = (value: string) => Object.fromEntries(names.map((n) => [n, value]));
      expect(key(id, of('a'), {}), id).not.toBe(key(id, of('b'), {}));
      expect(key(id, of('a'), {}), id).toBe(key(id, of('a'), { from: '2026-01-01', branch: 'x' }));
    }
  });

  it('knows each page whose record is in the query, whose route hands that name on', () => {
    for (const [id, names] of Object.entries(RECORD_IN_QUERY)) {
      expect(routes.some(([routeId]) => routeId === id), id).toBe(true);
      for (const name of names) {
        expect(namesRead(id), `${id} ${name}`).toContain(name);
        expect(key(id, {}, { [name]: 'a' }), id).not.toBe(key(id, {}, { [name]: 'b' }));
      }
    }
  });

  it('has every name a route reads from the query declared: a record, or not one and why', () => {
    const read = Object.fromEntries(routes.map(([id]) => [id, namesRead(id).sort()] as const).filter(([, names]) => names.length > 0));
    const ids = new Set([...Object.keys(RECORD_IN_QUERY), ...Object.keys(NO_RECORD)]);
    const declared = Object.fromEntries([...ids].map((id) => [id, [...(RECORD_IN_QUERY[id] ?? []), ...Object.keys(NO_RECORD[id] ?? {})].sort()]));
    expect(read, 'A route reads a name from the query that is not declared. Is it a record? Add it to RECORD_IN_QUERY; if not, to NO_RECORD with why.').toEqual(declared);
    for (const [id, names] of Object.entries(NO_RECORD)) {
      for (const name of Object.keys(names)) expect(key(id, {}, { [name]: 'a' }), `${id} ${name}`).toBe(key(id, {}, { [name]: 'b' }));
    }
  });

  it('has every other name a page reads from its address declared too, with what keeps a form off another record', () => {
    const found: Record<string, string[]> = {};
    for (const file of sources) {
      const names = namesInSource(readFileSync(file, 'utf8'));
      if (names.length > 0) found[relative(SRC, file)] = names;
    }
    const declared = Object.fromEntries(Object.entries(READ_BY_THE_PAGE).map(([file, names]) => [file, Object.keys(names).sort()]));
    expect(found).toEqual(declared);
  });

  it('draws a record opened in place under a key of its own wherever it is opened', () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const [, opened] of text.matchAll(/const \[(\w+),[^\]]*\] = use(?:AddressRecord|OpenSale)\(/g)) {
        for (const [tag] of text.matchAll(new RegExp(`<[A-Z]\\w+ [^>]*\\bid=\\{${opened}\\}`, 'g'))) {
          seen += 1;
          if (!tag.includes(`key={${opened}}`)) missing.push(`${relative(SRC, file)}: ${tag}`);
        }
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });

  it('leaves the lists, Sell and the shell as they are whatever the query', () => {
    for (const id of ['/staff', '/staff/retail', '/staff/lending', '/staff/lending/', '/staff/retail/sales', '/staff/retail/sale', '/staff/retail/stock', '/staff/lending/members']) {
      expect(routes.some(([routeId]) => routeId === id), id).toBe(true);
      expect(key(id, {}, { q: 'a', item: 'x', shop: '1' }), id).toBe(key(id, {}, {}));
    }
  });
});
