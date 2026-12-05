// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { RetailHome } from './home';
import { HOME_GROUPS, WHOLESALE_SCREENS, screensFor } from './permissions';

// The Retail page's groups (issue #1026, ADR-143): a plain list under headings that match the staff menu, Buy stock
// still the first row a buyer finds, and a session with no purchasing or controls permission sees neither group at
// all, never an empty one. Fabricated names only.

// A marker, not null, so a test can tell the dashboard's place among the groups, not only that it renders.
vi.mock('./dashboard', () => ({ RetailDashboard: () => <div data-testid="dashboard-marker" /> }));
vi.mock('./own-sales', () => ({ OwnSales: () => null }));

afterEach(cleanup);

const TOURS_OFF: Me['tours'] = { 'tours-off': { status: 'dismissed', version: 1 } };
const admin: Me = { ...mockMe('admin'), tours: TOURS_OFF };
const seller: Me = { ...mockMe('sales'), tours: TOURS_OFF };

function show(me: Me) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>
          <RetailHome />
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('the Retail page groups (issue #1026)', () => {
  it('puts Buy stock first in Buying, for an administrator who may buy', () => {
    show(admin);
    const buying = within(screen.getByRole('list', { name: 'Buying' })).getAllByRole('link');
    expect(buying[0]?.textContent).toContain('Buy stock');
    expect(buying[0]?.getAttribute('href')).toBe('/staff/retail/restock');
  });

  it('shows every row with its one-line hint, never a bare title', () => {
    show(admin);
    for (const group of HOME_GROUPS) {
      const list = screen.queryByRole('list', { name: group.label });
      if (!list) continue;
      for (const row of within(list).getAllByRole('link')) {
        expect(row.querySelector('.list-row-meta')?.textContent, row.textContent ?? '').toBeTruthy();
      }
    }
  });

  it('leaves out Buying and Controls for a seller who may neither buy nor review controls', () => {
    show(seller);
    for (const label of ['Buying', 'Controls']) expect(screen.queryByRole('list', { name: label })).toBeNull();
    expect(screen.getByRole('list', { name: 'Sell and sales' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Stock' })).toBeTruthy();
  });

  it('puts the grouped list before the owner\'s dashboard, so a tap on Retail shows the list without scrolling past figures', () => {
    show(admin);
    const sellAndSales = screen.getByRole('list', { name: 'Sell and sales' });
    const dashboard = screen.getByTestId('dashboard-marker');
    expect(sellAndSales.compareDocumentPosition(dashboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders every non-wholesale screen the administrator may use exactly once, under one of the named headings', () => {
    show(admin);
    const rows = HOME_GROUPS.flatMap((group) => {
      const list = screen.queryByRole('list', { name: group.label });
      return list ? within(list).getAllByRole('link').map((a) => a.getAttribute('href')) : [];
    });
    const expected = screensFor(admin, { sells: true }).filter((s) => !WHOLESALE_SCREENS.includes(s.screen));
    expect(expected.length).toBeGreaterThan(0);
    for (const s of expected) expect(rows.filter((p) => p === s.path), s.screen).toHaveLength(1);
  });
});
