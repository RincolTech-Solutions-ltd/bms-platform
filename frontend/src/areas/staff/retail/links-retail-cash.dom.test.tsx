// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { DaysList, cashDayLinks } from './cash-summary';
import { SupplierPage, SuppliersPage } from './suppliers';
import { CustomerGroups } from './customer-groups';

// The links of the cash book, supplier and customer group pages (issue #336): a figure opens the rows behind it, a supplier its open
// items, a group its buyers. Fabricated names and amounts; the query cache is filled first so no request leaves the test.

afterEach(cleanup);

const me: Me = { ...mockMe('admin'), module_capabilities: { retail: ['purchasing', 'price_lists'] } };

function show(node: ReactElement, seed: (client: QueryClient) => void = () => undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  seed(client);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const href = (name: string | RegExp) => screen.getByRole('link', { name }).getAttribute('href');

describe('links of the cash summary', () => {
  it('opens the report behind the expenses figure and the page behind the withdrawals figure', () => {
    show(<DaysList rows={[{ branch_id: me.branches?.[0]?.id, business_date: '2026-04-01', expenses_minor: 12000, withdrawals_in_minor: 5000 }]} links={{ expenses: '/staff/retail/expenses-report', withdrawals: '/staff/retail/withdrawals' }} />);
    // Issue #1511: one day of one shop is the day itself, each line that moved a row that opens its records; issue #1870: on that day, in that shop.
    const shop = me.branches?.[0]?.id ?? '';
    expect(href(/^Expenses/)).toBe(`/staff/retail/expenses-report?day=2026-04-01&branch=${shop}&paid=cash`);
    expect(href(/^Withdrawals from the bank/)).toBe(`/staff/retail/withdrawals?day=2026-04-01&branch=${shop}`);
  });

  it.each([['one shop', 1], ['several shops', 2]])('opens each line of a day on that day, in that shop, for %s (issue #1870)', (_, shops) => {
    const ids = (me.branches ?? []).slice(0, shops).map((b) => b.id ?? '');
    const figures = { cash_takings_minor: 9000, expenses_minor: 1000, advances_out_minor: 2000, repayments_in_minor: 500, withdrawals_in_minor: 700, banked_minor: 3000, savings_minor: 400 };
    show(<DaysList rows={ids.map((id) => ({ branch_id: id, business_date: '2026-04-01', ...figures }))} links={{ sales: '/staff/retail/sales', expenses: '/staff/retail/expenses-report', advances: '/staff/retail/advances', withdrawals: '/staff/retail/withdrawals', banked: '/staff/retail/banking', savings: '/staff/retail/savings' }} />);
    const hrefs = (name: RegExp) => screen.getAllByRole('link', { name }).map((l) => l.getAttribute('href'));
    const at = (path: string, more = '') => ids.map((id) => `${path}?day=2026-04-01&branch=${id}${more}`);
    expect(hrefs(/^Cash sales and payments/)).toEqual(at('/staff/retail/sales', '&paid=cash'));
    // The line counts only the expenses paid from the drawer and the repayments in cash: its list is narrowed the same way.
    expect(hrefs(/^Expenses/)).toEqual(at('/staff/retail/expenses-report', '&paid=cash'));
    expect(hrefs(/^Advances paid out/)).toEqual(at('/staff/retail/advances', '&tab=all'));
    expect(hrefs(/^Advance repayments received/)).toEqual(at('/staff/retail/advances', '&tab=repayments&paid=cash'));
    expect(hrefs(/^Withdrawals from the bank/)).toEqual(at('/staff/retail/withdrawals'));
    expect(hrefs(/^Banked/)).toEqual(at('/staff/retail/banking'));
    expect(hrefs(/^Savings set aside/)).toEqual(at('/staff/retail/savings'));
  });

  it('opens the Banking report behind Banked for a person who may read the cash book but not record the banking (issue #1870)', () => {
    const reader = { ...me, permissions: (me.permissions ?? []).filter((p) => p !== 'retail.banking.record') } as Me;
    expect(cashDayLinks(me).banked).toBe('/staff/retail/banking');
    expect(cashDayLinks(reader).banked).toBe('/staff/retail/banking-report');
  });

  it('draws a figure as plain text when no link is given', () => {
    show(<DaysList rows={[{ branch_id: me.branches?.[0]?.id, business_date: '2026-04-01', expenses_minor: 12000 }]} />);
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('a supplier on the Suppliers page', () => {
  it('opens on its own page, where Pay opens its open items', () => {
    show(<SuppliersPage />, (client) =>
      client.setQueryData(['retail', 'catalogue', 'suppliers', ''], [{ id: 's-1', name: 'Test Supplier 01', active: true, version: 1 }]),
    );
    expect(screen.getByRole('link', { name: /^Test Supplier 01/ }).getAttribute('href')).toBe('/staff/retail/catalogue/suppliers/s-1');
    cleanup();
    show(<SupplierPage supplierId="s-1" />, (client) => {
      client.setQueryData(['retail', 'suppliers', 'one', 's-1'], { id: 's-1', name: 'Test Supplier 01', active: true, version: 1 });
      client.setQueryData(['retail', 'suppliers', 'one', 's-1', 'deliveries'], { pages: [{ items: [] }], pageParams: [''] });
      client.setQueryData(['retail', 'supplier-payables'], { totals: { owed_minor: 9000 }, suppliers: [{ supplier_id: 's-1', supplier_name: 'Test Supplier 01', owed_minor: 9000 }] });
    });
    expect(document.querySelector('.key-figure')?.textContent).toMatch(/^You owe them.*UGX 9,000$/);
    expect(href('Pay Test Supplier 01')).toBe('/staff/retail/supplier-payments/new?supplier=s-1');
  });
});

describe('a customer group', () => {
  it('opens the credit buyers and its price list', () => {
    show(<CustomerGroups />, (client) =>
      client.setQueryData(['retail', 'customer-groups'], [{ id: 'g-1', name: 'Test Group 01', price_list: 'Test List 01', price_list_id: 'l-1', customer_count: 2, active: true, version: 1 }]),
    );
    expect(href('See the customers who owe in Test Group 01')).toBe('/staff/retail/catalogue/buyers');
    expect(href('See the price list Test List 01')).toBe('/staff/retail/price-lists');
  });
});
