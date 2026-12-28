// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { StaffContext } from './context';

// Issue #1623: Home itself shows the line, and a shop whose first step is still to do sees that step only.

let items: { id: string }[] = [];
let sales: { id: string }[] = [];
vi.mock('./home-cards', () => ({ HomeCards: () => <p>Cards</p> }));
vi.mock('../../api/retail', async (original) => {
  const real = await original<typeof import('../../api/retail')>();
  return { ...real, retail: { ...real.retail, listCatalogue: () => Promise.resolve({ items }), listSales: () => Promise.resolve({ items: sales }) } };
});
vi.mock('../../whats-new/entries', async (original) => {
  const real = await original<typeof import('../../whats-new/entries')>();
  const { businessToday } = await import('../../api/business-day');
  const today = businessToday();
  return { ...real, ENTRIES: [{ id: `${today}-test`, date: today, text: 'Test change.', everyone: true }] };
});
const { StaffHome } = await import('./home');

const me = { ...mockMe('admin'), modules: ['retail'], tours: { welcome: { status: 'completed', version: 1 } } } as unknown as Me;
const home = () => render(
  <RouterContextProvider router={createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) })}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>
        <StaffHome />
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);

beforeEach(() => {
  localStorage.clear();
  items = [{ id: 'p1' }];
  sales = [{ id: 's1' }];
});
afterEach(cleanup);

it('shows the newest change on Home', async () => {
  home();
  expect((await screen.findByTestId('whats-new-line')).textContent).toContain('New: Test change.');
});

it.each([['no item', () => { items = []; }, 'Add your first item'], ['no sale', () => { sales = []; }, 'Record your first sale']])('a shop with %s yet sees its first step and no news', async (_, set, step) => {
  set();
  home();
  await screen.findByRole('heading', { name: step });
  // Long enough for the line to come, which it does within one turn once Home is settled.
  await waitFor(() => new Promise((done) => setTimeout(done, 50)));
  expect(screen.queryByTestId('whats-new-line')).toBeNull();
});
