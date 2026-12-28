// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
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
const { lineNow, loadLine } = await import('../../whats-new/load');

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

const line = () => screen.queryByTestId('whats-new-line');
const settled = () => act(() => new Promise((done) => setTimeout(done, 50)));

// First: the file is not here yet in this test's page.
it('never comes in over a Home that is already drawn: it waits for the next opening', async () => {
  localStorage.setItem(`bms.firstSale.${me.user_id}`, '1');
  expect(lineNow()).toBeNull();
  home();
  await waitFor(() => expect(lineNow()).not.toBeNull());
  await settled();
  expect(line()).toBeNull();
  cleanup();
  home();
  // In the first drawing, before anything else is awaited.
  expect(line()?.textContent).toContain('New: Test change.');
});

it('while it is not known whether the shop has a first step, there is no line, nor when it is known later', async () => {
  await loadLine();
  home();
  expect(line()).toBeNull();
  await waitFor(() => expect(localStorage.getItem(`bms.firstSale.${me.user_id}`)).toBe('1'));
  await settled();
  expect(line()).toBeNull();
});

it.each([['no item', () => { items = []; }, 'Add your first item'], ['no sale', () => { sales = []; }, 'Record your first sale']])('a shop with %s yet sees its first step and no news', async (_, set, step) => {
  set();
  home();
  await screen.findByRole('heading', { name: step });
  await settled();
  expect(screen.queryByTestId('whats-new-line')).toBeNull();
});

it('holds Home for a moment at most', async () => {
  // A page of its own, where the line's file never comes.
  vi.resetModules();
  vi.doMock('../../whats-new/WhatsNewLine', () => new Promise(() => undefined));
  const { withLine, LINE_WAIT_MS } = await import('../../whats-new/load');
  vi.useFakeTimers();
  try {
    let here = false;
    void withLine(Promise.resolve('home')).then(() => { here = true; });
    await vi.advanceTimersByTimeAsync(LINE_WAIT_MS - 1);
    expect(here).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(here).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.doUnmock('../../whats-new/WhatsNewLine');
  }
});
