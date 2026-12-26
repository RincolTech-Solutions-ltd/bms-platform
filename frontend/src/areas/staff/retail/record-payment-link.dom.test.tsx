// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { creditCollector, type Collector } from '../../../api/credit-collector';
import { businessToday, daysBefore, retail, type CreditBuyers } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { BuyersPage } from './catalogue-people';
import { CreditCollectorPage } from './credit-collector';
import { CreditSales } from './sales';

// Record payment stands on the customer, wherever a customer who owes is on screen (issue #1510, ADR-232). Fabricated names and amounts.

vi.setConfig({ testTimeout: 30_000 });

const ID = '5eed0000-0000-4000-8000-000000001510';
const NAME = 'Test Buyer 01';
const PAY = `/staff/retail/credit-sales/pay/${ID}`;
const today = businessToday();
const admin = { ...mockMe('admin'), module_capabilities: { retail: ['customer_accounts'] } } as Me;
/** Sees everything, and takes no payments. */
const reader = {
  ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.sale.create'),
  permission_scopes: Object.fromEntries(Object.entries(admin.permission_scopes ?? {}).filter(([p]) => p !== 'retail.sale.create')),
} as Me;

beforeEach(() => {
  localStorage.clear();
  const total = { buyers: 1, sales: 1, owed_minor: 60_000 };
  const none = { buyers: 0, sales: 0, owed_minor: 0 };
  vi.spyOn(retail, 'creditBuyers').mockResolvedValue({
    as_of: today, currency: 'UGX', soon_days: 7, all: total, late: total, soon: none, later: none, late_minor: 60_000, soon_minor: 0, later_minor: 0, has_more: false,
    items: [{ key: ID, customer_id: ID, name: NAME, sales_count: 1, owed_minor: 60_000, late_minor: 60_000, days_left: -3, due_date: daysBefore(today, 3) }],
  } as CreditBuyers);
  vi.spyOn(retail, 'listSales').mockResolvedValue({ items: [] });
  vi.spyOn(retail, 'listCustomerPage').mockResolvedValue({ items: [{ id: ID, name: NAME, balance_minor: 60_000, version: 1 }, { id: 'b2', name: 'Test Buyer 02', balance_minor: 0, version: 1 }] } as never);
  vi.spyOn(creditCollector, 'list').mockResolvedValue({
    as_of: today, currency: 'UGX', remind_gap_days: 3, buyer_count: 1, promises_due_today: 0, promises_broken: 0,
    buyers: [{ customer_id: ID, name: NAME, contact: '0700000051', owed_minor: 60_000, days_owing: 9, consent: 'not_asked', remind: 'not_agreed' }],
  } as Collector);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(page: ReactNode, path: string, me: Me = admin) {
  window.history.replaceState({}, '', path);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{page}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

/** The table of Customers on a computer shows it on the row itself; the other two after a tap on the customer. */
const SCREENS: [string, () => ReactNode, string, boolean][] = [
  ['Credit sales', () => <CreditSales />, '/staff/retail/credit-sales', true],
  ['Customers', () => <BuyersPage />, '/staff/retail/catalogue/buyers', false],
  ['Collect credit', () => <CreditCollectorPage />, '/staff/retail/credit-collector', true],
];

describe.each(SCREENS)('%s', (_, page, path, tap) => {
  it('opens the payment page of the customer who owes', async () => {
    show(page(), path);
    if (tap) fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${NAME}`) }));
    expect((await screen.findByRole('link', { name: `Record payment from ${NAME}` })).getAttribute('href')).toBe(PAY);
  });

  it('offers nothing to a person who may not take a payment', async () => {
    show(page(), path, reader);
    if (tap) fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${NAME}`) }));
    else await screen.findAllByText(new RegExp(NAME));
    expect(screen.queryByRole('link', { name: /^Record payment/ })).toBeNull();
  });
});
