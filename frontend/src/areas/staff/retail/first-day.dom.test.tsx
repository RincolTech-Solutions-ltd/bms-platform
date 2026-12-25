// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Product, QuickAdd } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// The first day of a new shop (issue #1153, ADR-180). A trial owner said she could not start without training; Hillary's rule is
// that nobody ever needs it. So the screen a new owner lands on (Retail, on a phone) has one next step: Add your first item while
// the shop has none, then Record your first sale while it has items and no sale, then nothing extra. Each state has one brand
// button, no form and no explanation paragraph, and the figures wait until there is an item. Quick add's first item leads to its
// sale: Sell it is the primary step there. Fabricated names and figures only.

let catalogue: Product[] = [];
let sales: { id: string }[] = [];
const listSales = vi.fn();

vi.mock('./dashboard', () => ({ RetailDashboard: () => <div data-testid="dashboard-marker" /> }));
vi.mock('./own-sales', () => ({ OwnSales: () => null, useOwnToday: () => ({ day: '', data: undefined }) }));
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCatalogue: () => Promise.resolve({ items: catalogue }),
      listSales: (...a: unknown[]) => {
        listSales(...a);
        return Promise.resolve({ items: sales });
      },
    },
  };
});

const { RetailHome } = await import('./home');
const { StaffHome } = await import('../home');
const { QuickAddedNext } = await import('./next-steps');

const TOURS_OFF: Me['tours'] = { 'tours-off': { status: 'dismissed', version: 1 } };
const owner: Me = { ...mockMe('admin'), tours: TOURS_OFF };
const seller: Me = { ...mockMe('sales'), tours: TOURS_OFF };
const ITEM: Product = { id: 'p1', code: 'TST-0001', description: 'Test brake pad', category_id: 'c1', category: 'Test brakes', unit_id: 'u1', unit: 'Piece', sell_minor: 25000, active: true, version: 1 };

function show(node: ReactElement, me: Me = owner) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const primaries = (root: HTMLElement) => [...root.querySelectorAll('.btn-primary, .rt-primary')].map((b) => b.textContent);

beforeEach(() => {
  catalogue = [];
  sales = [];
  listSales.mockReset();
  localStorage.clear();
});

afterEach(cleanup);

describe('the empty shop (issue #1153)', () => {
  it('opens Retail on Add your first item, its one primary action, before every page and with no figures yet', async () => {
    const { container } = show(<RetailHome />);
    const heading = await screen.findByRole('heading', { name: 'Add your first item' });
    const card = heading.closest('section') as HTMLElement;
    expect(within(card).getByRole('link', { name: 'Add your first item' }).getAttribute('href')).toBe('/staff/retail/quick-add');
    expect(within(card).getByRole('link', { name: 'Add many at once' }).getAttribute('href')).toBe('/staff/retail/catalogue/import');
    expect(primaries(container)).toEqual(['Add your first item']);
    // The step comes before the list of every page, the figures (all nothing yet) are left out, and the page holds no form.
    expect(card.compareDocumentPosition(screen.getByRole('list', { name: 'Sell and sales' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('dashboard-marker')).toBeNull();
    expect(container.querySelector('form')).toBeNull();
    // No paragraph explains the page under its title.
    expect(container.querySelector('.page-title + p')).toBeNull();
    expect(listSales).not.toHaveBeenCalled();
  });

  it('shows the same one step on Home', async () => {
    const { container } = show(<StaffHome />);
    expect(await screen.findByRole('heading', { name: 'Add your first item' })).toBeTruthy();
    expect(primaries(container)).toEqual(['Add your first item']);
  });

  it('tells a seller to ask the owner, with no button to press', async () => {
    const { container } = show(<RetailHome />, seller);
    const card = (await screen.findByRole('heading', { name: 'Add your first item' })).closest('section') as HTMLElement;
    expect(within(card).getByText('Ask the owner to add the items first.')).toBeTruthy();
    expect(within(card).queryByRole('link')).toBeNull();
    expect(primaries(container)).toEqual([]);
  });
});

describe('the shop with items and no sale yet (issue #1153)', () => {
  it('opens Retail on Record your first sale, its one primary action, with the figures back', async () => {
    catalogue = [ITEM];
    const { container } = show(<RetailHome />);
    const card = (await screen.findByRole('heading', { name: 'Record your first sale' })).closest('section') as HTMLElement;
    expect(within(card).getByRole('link', { name: 'Record a sale' }).getAttribute('href')).toBe('/staff/retail/sale');
    expect(primaries(container)).toEqual(['Record a sale']);
    expect(screen.getByTestId('dashboard-marker')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add your first item' })).toBeNull();
    expect(listSales.mock.calls[0]?.[0]).toMatchObject({ status: 'completed' });
  });

  it('shows no step once the shop has sold, and never asks again on this device', async () => {
    catalogue = [ITEM];
    sales = [{ id: 's1' }];
    show(<RetailHome />);
    await waitFor(() => expect(listSales).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem(`bms.firstSale.${owner.user_id ?? ''}`)).toBe('1'));
    expect(screen.queryByRole('heading', { name: 'Record your first sale' })).toBeNull();
    cleanup();
    show(<RetailHome />);
    await screen.findByTestId('dashboard-marker');
    expect(listSales).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('heading', { name: 'Record your first sale' })).toBeNull();
  });
});

describe('the step after Quick add (issue #1153)', () => {
  const added: QuickAdd = { product_id: 'p1', description: 'Test brake pad', branch_id: owner.branches?.[0]?.id, qty: '4', unit: 'Piece', item_made: true };

  it('makes Sell it the one primary step after the shop\'s first item', () => {
    show(<QuickAddedNext added={added} onAnother={() => undefined} onSell={() => undefined} sellFirst />);
    const row = screen.getByRole('navigation', { name: 'Next' });
    const buttons = within(row).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Sell it', 'Add another']);
    expect(buttons.filter((b) => b.className.includes('btn-primary')).map((b) => b.textContent)).toEqual(['Sell it']);
  });

  it('keeps Add another first once the shop already had items', () => {
    show(<QuickAddedNext added={added} onAnother={() => undefined} onSell={() => undefined} />);
    const buttons = within(screen.getByRole('navigation', { name: 'Next' })).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Add another', 'Sell it']);
    expect(buttons.filter((b) => b.className.includes('btn-primary')).map((b) => b.textContent)).toEqual(['Add another']);
  });
});
