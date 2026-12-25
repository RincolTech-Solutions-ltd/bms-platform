// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, type RouteComponent } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { investments } from '../api/investments';
import { lending } from '../api/lending';
import { retail } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { savings } from '../api/savings';
import { StaffContext } from '../areas/staff/context';
import { Route as InvestmentRoute } from '../areas/staff/lending/investment';
import { Route as LoanRoute } from '../areas/staff/lending/loan';
import { Route as AccountRoute } from '../areas/staff/lending/savings-account';
import { Route as CreditRoute } from '../areas/staff/retail/supplier-credit-new';
import { Route as PaymentRoute } from '../areas/staff/retail/supplier-payment-new';
import { RECORD_IN_QUERY, recordOf } from './record-pages';
import { router as app } from './router';

// Each record is a page of its own (issues #1563 and #1565, ADR-239): a money form opened on one loan, account, investment or supplier
// is never still open, nor holds its amount, when the page goes to another. The pages are the real ones, with the address and the
// rule of the app's own router. Every name, number and amount is invented.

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
});

/** The page `component` at the app's own address for it, opened on record a, with record b read before so nothing stands between them. */
async function open(path: string, component: RouteComponent | undefined, first: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const root = createRootRoute({
    component: () => <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch }}><Outlet /></StaffContext.Provider></QueryClientProvider>,
  });
  const own = (app.routesById as unknown as Record<string, { options: { validateSearch?: never } }>)[path];
  const page = createRoute({ getParentRoute: () => root, path, component, validateSearch: own?.options.validateSearch });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: [first.replace('RECORD', 'b')] }), defaultRemountDeps: app.options.defaultRemountDeps as never });
  render(<RouterProvider router={router as never} />);
  const go = async (to: string) => {
    act(() => router.history.push(to));
    await waitFor(() => expect(router.state.resolvedLocation?.href).toBe(to));
  };
  await waitFor(() => expect(router.state.status).toBe('idle'));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await go(first.replace('RECORD', 'a'));
  return { go, at: (record: string) => first.replace('RECORD', record) };
}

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

  it('starts empty when another supplier was chosen by hand in the form the address opens', async () => {
    const { go, at } = await open('/staff/retail/supplier-payments/new', PaymentRoute.options.component, '/staff/retail/supplier-payments/new?supplier=RECORD');
    await waitFor(() => expect(chosen()).toBe('a'));
    fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: 'b' } });
    fireEvent.change(await amount(), { target: { value: '45000' } });
    await go(at('b'));
    await go(at('a'));
    await waitFor(() => expect(chosen()).toBe('a'));
    expect((await amount()).value).toBe('');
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

describe('the rule of the router', () => {
  const routes = Object.entries(app.routesById as unknown as Record<string, { fullPath: string; options: { remountDeps?: unknown; validateSearch?: (s: Record<string, unknown>) => Record<string, unknown> } }>);
  const key = (routeId: string, params: object, search: object) => JSON.stringify(recordOf({ routeId, params, search }));

  it('is the one the app uses, on every page: none has a rule of its own', () => {
    expect(app.options.defaultRemountDeps).toBe(recordOf);
    expect(routes.filter(([, r]) => r.options.remountDeps !== undefined).map(([id]) => id)).toEqual([]);
  });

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
      const own = routes.find(([routeId]) => routeId === id)?.[1];
      expect(own, id).toBeDefined();
      for (const name of names) {
        expect(own?.options.validateSearch?.({ [name]: 'a' })?.[name], `${id} ${name}`).toBe('a');
        expect(key(id, {}, { [name]: 'a' }), id).not.toBe(key(id, {}, { [name]: 'b' }));
      }
      expect(key(id, {}, { [names[0]!]: 'a' }), id).toBe(key(id, {}, { [names[0]!]: 'a', branch: 'x', day: '2026-01-01' }));
    }
  });

  it('leaves the lists, Sell and the shell as they are whatever the query', () => {
    for (const id of ['/staff', '/staff/retail', '/staff/lending', '/staff/lending/', '/staff/retail/sales', '/staff/retail/sale', '/staff/retail/stock', '/staff/lending/members']) {
      expect(routes.some(([routeId]) => routeId === id), id).toBe(true);
      expect(key(id, {}, { q: 'a', item: 'x', shop: '1' }), id).toBe(key(id, {}, {}));
    }
  });
});
