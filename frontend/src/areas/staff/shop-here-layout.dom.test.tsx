// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issues #680, #1505: the real staff layout on the retail mock draws one shop picker, one help button and one title on every page, so no
// page can bring a second one. The mock switch is read as the modules load, so it is set first.

vi.hoisted(() => vi.stubEnv('VITE_RETAIL_MOCK', '1'));
const { router: appRouter } = await import('../../app/router');

let phone = false;
beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
const PAGES = ['/staff', '/staff/retail', '/staff/retail/stock', '/staff/more', '/staff/approvals', '/staff/retail/orders', '/staff/users'];
/** Every picker that changes the shop in use, by its name for a screen reader, wherever it shows (the drawer of a phone is closed). */
const pickers = () => [...document.querySelectorAll('select')].filter((s) => /^(Switch branch|Branch|Shop: .*Switch shop)$/.test(s.getAttribute('aria-label') ?? '') && !s.closest('[hidden]'));

describe('the frame of every staff page (issue #1505)', () => {
  it.each(PAGES)('on a laptop has one shop picker, in the side menu, one help button and one title on %s', async (path) => {
    phone = false;
    await open(path);
    expect(pickers()).toHaveLength(1);
    expect(pickers()[0]?.closest('.side-nav')).not.toBeNull();
    expect(document.querySelectorAll('.help-open')).toHaveLength(1);
    // Nothing else outside the page's own words opens the help: not the menu, not the page, not the account.
    expect([...document.querySelectorAll('.side-nav a[href^="/staff/help"], .side-nav [data-tour="nav-feedback"], .staff-bar a[href^="/staff/help"]')].filter((a) => !a.closest('dialog'))).toEqual([]);
    const titles = document.querySelectorAll('h1');
    expect(titles).toHaveLength(1);
    expect(titles[0]?.closest('.page-title')).not.toBeNull();
  }, 30_000);

  it.each(PAGES)('on a phone has one shop picker, in the bar, and a title that shows on %s', async (path) => {
    phone = true;
    await open(path);
    expect(pickers()).toHaveLength(1);
    expect(pickers()[0]?.closest('.staff-bar')).not.toBeNull();
    const titles = document.querySelectorAll('h1');
    expect(titles).toHaveLength(1);
    expect(titles[0]?.closest('.page-title')).not.toBeNull();
    expect(titles[0]?.classList.contains('visually-hidden')).toBe(false);
  }, 30_000);
});
