// @vitest-environment jsdom
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, useRouterState } from '@tanstack/react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useDrawnPage } from './drawn-page';

// Issue #1792: what comes in together with a page must not come while the page before is still drawn, although the address has changed.

afterEach(cleanup);

it('is the page on the screen, not the address whose page is still on its way', async () => {
  let loaded: () => void = () => undefined;
  /** Each drawing: the page the hook names, and the address. */
  function Shell() {
    const drawn = useDrawnPage();
    const address = useRouterState({ select: (s) => s.location.pathname });
    return (<><p data-testid="drawn">{drawn}</p><p data-testid="address">{address}</p><Outlet /></>);
  }
  const root = createRootRoute();
  const staff = createRoute({ getParentRoute: () => root, path: '/staff', component: Shell });
  const home = createRoute({ getParentRoute: () => staff, path: '/', component: () => <h1>Home</h1> });
  const money = createRoute({ getParentRoute: () => staff, path: '/money', loader: () => new Promise<void>((done) => (loaded = done)), component: () => <h1>Money</h1> });
  const router = createRouter({ routeTree: root.addChildren([staff.addChildren([home, money])]), history: createMemoryHistory({ initialEntries: ['/staff'] }), defaultPendingMs: 60_000 });
  render(<RouterProvider router={router as never} />);
  await screen.findByRole('heading', { name: 'Home' });
  const says = (id: string) => screen.getByTestId(id).textContent;
  expect(says('drawn')).toBe('/staff');

  await act(async () => {
    void router.navigate({ to: '/staff/money' as never });
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(screen.getByRole('heading').textContent).toBe('Home');
  expect(says('address')).toBe('/staff/money');
  expect(says('drawn')).toBe('/staff');

  // In every state of the document from here on the two belong together.
  const pairs = new Set<string>();
  const watch = new MutationObserver(() => pairs.add(`${says('drawn')} ${screen.queryByRole('heading')?.textContent}`));
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  await act(async () => {
    loaded();
    await new Promise((r) => setTimeout(r, 20));
  });
  watch.disconnect();
  expect([...pairs]).toEqual(['/staff/money Money']);
});
