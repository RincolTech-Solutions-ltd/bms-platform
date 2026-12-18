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
import { staffMenu } from '../menu';
import { HOME_GROUPS, STOCK_WORTH, WHOLESALE_SCREENS, canUse, mayAddPacks, screensFor } from './permissions';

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

  it('puts What my stock is worth first under Reports for a reader of profit, leading to Business evaluation (issue #1248)', () => {
    show(admin);
    const reports = within(screen.getByRole('list', { name: 'Reports' })).getAllByRole('link');
    expect(reports[0]?.textContent).toContain('What my stock is worth');
    expect(reports[0]?.getAttribute('href')).toBe('/staff/retail/evaluation');
    cleanup();
    show(seller);
    expect(canUse(seller, 'evaluation')).toBe(false);
    expect(screen.queryByText('What my stock is worth')).toBeNull();
  });

  it('renders every non-wholesale screen the administrator may use exactly once, under one of the named headings', () => {
    show(admin);
    const rows = HOME_GROUPS.flatMap((group) => {
      const list = screen.queryByRole('list', { name: group.label });
      // What my stock is worth (issue #1248) is a second way into Business evaluation, so it is left out of the count.
      return list ? within(list).getAllByRole('link').filter((a) => !a.textContent?.includes(STOCK_WORTH.label)).map((a) => a.getAttribute('href')) : [];
    });
    const expected = screensFor(admin, { sells: true }).filter((s) => !WHOLESALE_SCREENS.includes(s.screen));
    expect(expected.length).toBeGreaterThan(0);
    for (const s of expected) expect(rows.filter((p) => p === s.path), s.screen).toHaveLength(1);
  });
});

// Issue #1080 (ADR-160): Price lists and Cartons and boxes sit under Prices and packs, each with its one line, as in the menu; the
// other wholesale tools keep the Wholesale heading, so the two are never taken for two wholesale features.
describe('the Prices and packs heading of the Retail page (issue #1080)', () => {
  const tools = (retail: string[]): Me => ({ ...admin, module_capabilities: { retail } });

  it('lists Price lists and Cartons and boxes with their one lines, and Price lists no longer under Wholesale', () => {
    show(tools(['units', 'price_lists', 'customer_accounts']));
    const prices = screen.getByRole('list', { name: 'Prices and packs' });
    const rows = within(prices).getAllByRole('link');
    expect(rows.map((r) => r.querySelector('.list-row-title')?.textContent)).toEqual(['Price lists', 'Cartons and boxes']);
    expect(rows.map((r) => r.querySelector('.list-row-meta')?.textContent)).toEqual(['Lower prices for wholesale buyers', 'Pieces, kg or metres in each pack']);
    expect(rows[1]?.getAttribute('href')).toBe('/staff/retail/catalogue/products?packs=yes');
    const wholesale = screen.getByRole('list', { name: 'Wholesale pages' });
    expect(within(wholesale).queryByText('Price lists')).toBeNull();
  });

  it('shows Cartons and boxes alone for a shop with packs on and no price lists, and nothing with packs off', () => {
    show(tools(['units']));
    expect(within(screen.getByRole('list', { name: 'Prices and packs' })).getAllByRole('link')).toHaveLength(1);
    cleanup();
    show(tools([]));
    expect(screen.queryByRole('list', { name: 'Prices and packs' })).toBeNull();
  });
  // Issue #1083 (review of #1082): the test needs someone who CAN open Items, else Cartons and boxes is missing only because Items
  // is. An administrator with cartons off opens Items but may not add a pack (mayAddPacks), so neither the page nor the menu offers it.
  it('shows someone who opens Items but may not add a pack no Cartons and boxes, on the page or in the menu', () => {
    const noPacks = tools(['price_lists']);
    expect(canUse(noPacks, 'products')).toBe(true);
    expect(mayAddPacks(noPacks)).toBe(false);
    show(noPacks);
    expect(screen.getByRole('link', { name: /^Catalogue/ })).toBeTruthy();
    expect(screen.queryByText('Cartons and boxes')).toBeNull();
    const labels = staffMenu(noPacks, { sells: false }).flatMap((g) => g.links.map((l) => l.label));
    expect(labels).toContain('Items and categories');
    expect(labels).not.toContain('Cartons and boxes');
    expect(staffMenu(tools(['units']), { sells: false }).flatMap((g) => g.links.map((l) => l.label))).toContain('Cartons and boxes');
  });
});

describe('Download all my data from the Reports group (issue #1241)', () => {
  it('links the Your data section of Business set-up for whoever may make the copy, and not for a seller', () => {
    show({ ...admin, permissions: [...new Set([...(admin.permissions ?? []), 'core.data_export.run'])] });
    const reports = screen.getByRole('list', { name: 'Reports' });
    const row = within(reports).getByRole('link', { name: /Download all my data/ });
    expect(row.getAttribute('href')).toBe('/staff/setup#your-data');
    cleanup();
    show(seller);
    expect(screen.queryByRole('link', { name: /Download all my data/ })).toBeNull();
  });
});
