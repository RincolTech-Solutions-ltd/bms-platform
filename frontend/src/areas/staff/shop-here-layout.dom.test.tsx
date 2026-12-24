// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';

// Issues #680, #1505: the real staff layout on the retail mock draws one shop picker, one help button and one title on every page, so no
// page can bring a second one. The mock switch is read as the modules load, so it is set first.

vi.hoisted(() => vi.stubEnv('VITE_RETAIL_MOCK', '1'));
/** Who is signed in: the administrator of a business of several shops, or that person changed by a test. */
let role: string | undefined;
let changed: (me: Me) => Me = (me) => me;
vi.mock('../../api/retail-mock', async (original) => {
  const real = await original<typeof import('../../api/retail-mock')>();
  return { ...real, mockMe: () => changed(real.mockMe(role)) };
});
const { router: appRouter } = await import('../../app/router');

let phone = false;
beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  role = undefined;
  changed = (me) => me;
});

async function open(path: string) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('.nav-layout-main main h1')).not.toBeNull(), { timeout: 10_000 });
}
const PAGES = ['/staff', '/staff/retail', '/staff/retail/stock', '/staff/more', '/staff/approvals', '/staff/retail/orders', '/staff/users',
  // The pages that record money or stock at the shop in use: Sell, Buy stock and Add expense.
  '/staff/retail/sale', '/staff/retail/restock', '/staff/retail/expenses/new'];
/** Every picker that changes the shop in use, by its name for a screen reader, wherever it shows (the drawer of a phone is closed). */
const pickers = () => [...document.querySelectorAll('select')].filter((s) => /^(Switch branch|Branch|Shop: .*Switch shop)$/.test(s.getAttribute('aria-label') ?? '') && !s.closest('[hidden]'));

/** The one title of the page, in the frame's own row and in sight. */
function expectOneTitle() {
  const titles = document.querySelectorAll('h1');
  expect(titles).toHaveLength(1);
  expect(titles[0]?.closest('.page-title')).not.toBeNull();
  expect(titles[0]?.classList.contains('visually-hidden')).toBe(false);
}
const helpButtons = () => document.querySelectorAll('.help-open');

describe('the frame of every staff page (issue #1505)', () => {
  it.each(PAGES)('on a laptop has one shop picker, in the side menu, one help button and one title on %s', async (path) => {
    phone = false;
    await open(path);
    expect(pickers()).toHaveLength(1);
    expect(pickers()[0]?.closest('.side-nav')).not.toBeNull();
    expect(helpButtons()).toHaveLength(1);
    // Nothing else outside the page's own words opens the help: not the menu, not the page, not the account.
    expect([...document.querySelectorAll('.side-nav a[href^="/staff/help"], .side-nav [data-tour="nav-feedback"], .staff-bar a[href^="/staff/help"]')].filter((a) => !a.closest('dialog'))).toEqual([]);
    expectOneTitle();
  }, 30_000);

  it.each(PAGES)('on a phone has one shop picker, in the bar, and a title that shows on %s', async (path) => {
    phone = true;
    await open(path);
    expect(pickers()).toHaveLength(1);
    expect(pickers()[0]?.closest('.staff-bar')).not.toBeNull();
    expectOneTitle();
  }, 30_000);

  // A person who may do little has the same frame on what they may open, and on a page that is refused.
  it.each([
    [false, '/staff'], [false, '/staff/retail/sale'], [false, '/staff/retail/profit'],
    [true, '/staff'], [true, '/staff/retail/sale'], [true, '/staff/retail/profit'],
  ] as const)('is the same for a seller with few permissions (phone: %s) on %s', async (onPhone, path) => {
    phone = onPhone;
    role = 'sales';
    await open(path);
    expect(pickers()).toHaveLength(1);
    expect(pickers()[0]?.closest(onPhone ? '.staff-bar' : '.side-nav')).not.toBeNull();
    expect(helpButtons()).toHaveLength(onPhone ? 0 : 1);
    expectOneTitle();
  }, 30_000);

  it.each([[false], [true]])('names the shop of a business that has one, with nothing to choose (phone: %s)', async (onPhone) => {
    phone = onPhone;
    changed = (me) => ({ ...me, all_branches: false, branches: (me.branches ?? []).slice(0, 1) });
    await open('/staff/retail/sale');
    expect(pickers()).toHaveLength(0);
    expect(document.querySelector(onPhone ? '.staff-bar .top-title-name' : '.side-nav .menu-shop-branch-name')?.textContent).toMatch(/\S/);
    expect(helpButtons()).toHaveLength(onPhone ? 0 : 1);
    expectOneTitle();
  }, 30_000);
});
