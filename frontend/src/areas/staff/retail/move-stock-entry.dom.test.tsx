// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { TourProvider } from '../../../tour/host';
import { StaffContext } from '../context';
import { StaffSideNav } from '../route';
import { RetailHome } from './home';

// Issue #104: a tenant administrator finds Move stock in one tap from the Retail home (its row, under Stock since issue #1026)
// and in two from anywhere (the menu, then its row), both opening /staff/retail/transfer. The figures on the home are not what
// this asks about, so the dashboard is left out. A Seller, a real role without retail.stock.transfer, sees neither, while the
// rest of the Retail home and of the menu still shows. The people are fabricated.

vi.mock('./dashboard', () => ({ RetailDashboard: () => null }));
vi.mock('./own-sales', () => ({ OwnSales: () => null }));

afterEach(cleanup);

const TOURS_OFF: Me['tours'] = { 'tours-off': { status: 'dismissed', version: 1 } };
const admin: Me = { ...mockMe('admin'), tours: TOURS_OFF };
const seller: Me = { ...mockMe('sales'), tours: TOURS_OFF };
const sideNav = (me: Me) => <StaffSideNav me={me} onBranch={() => undefined} busy={false} onSignOut={() => undefined} />;

function show(me: Me, ui: ReactNode) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>
          <TourProvider me={me} saveProgress={false}>
            {ui}
          </TourProvider>
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('Move stock for a tenant administrator (#104)', () => {
  it('has a row on the Retail home, under Stock, that opens the Move stock page', () => {
    show(admin, <RetailHome />);
    const stock = screen.getByRole('list', { name: 'Stock' });
    const row = within(stock).getByRole('link', { name: /Move stock/ });
    expect(row.getAttribute('href')).toBe('/staff/retail/transfer');
  });

  it('has a row in the staff menu that opens the Move stock page', () => {
    show(admin, sideNav(admin));
    const nav = screen.getByRole('navigation', { name: 'Staff areas' });
    const row = within(nav).getByRole('link', { name: /Move stock/ });
    expect(row.getAttribute('href')).toBe('/staff/retail/transfer');
  });

  // A Seller (a real role) and an administrator with only retail.stock.transfer taken away: neither has the permission.
  const stripped: Me = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.stock.transfer') };

  it.each([
    ['a Seller', seller],
    ['an administrator without retail.stock.transfer', stripped],
  ])('shows neither the Retail home row nor the menu row to %s, while the rest still shows', (_who, person) => {
    expect(admin.permissions).toContain('retail.stock.transfer');
    expect(person.permissions).not.toContain('retail.stock.transfer');
    show(person, <RetailHome />);
    const rows = within(screen.getByRole('main')).getAllByRole('link');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.textContent)).not.toContainEqual(expect.stringMatching(/Move stock/));
    cleanup();
    show(person, sideNav(person));
    const menuRows = within(screen.getByRole('navigation', { name: 'Staff areas' })).getAllByRole('link');
    expect(menuRows.length).toBeGreaterThan(0);
    expect(menuRows.map((r) => r.textContent)).not.toContainEqual(expect.stringMatching(/Move stock/));
  });
});
