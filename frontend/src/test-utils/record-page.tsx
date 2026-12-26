import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, useRouterState, type RouteComponent } from '@tanstack/react-router';
import { act, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect } from 'vitest';
import type { Me } from '../api/client';
import { router as app } from '../app/router';
import { isLeaving } from '../app/ui/still-here';
import { StaffContext } from '../areas/staff/context';
import { DoneToast, doneToasts } from '../areas/staff/retail/toast';

// A real page at the app's own address for it, under the app's own rule for when a page is drawn anew (ADR-239), so a test can go from one
// record to another as a person does. The page around it follows the address and hands on a new context each time it is drawn, as the staff
// shell does (StaffLayout): the address changes before the page does, so the page going away is drawn once more under the next address.

interface Options {
  me: Me;
  branch: string;
  /** Opens at `address` alone, as a reload does. Otherwise record b is read first, so nothing stands between the two records later. */
  straight?: boolean;
  /** The address of the browser itself, for a page that opens a record in place (back.tsx reads it there). */
  browser?: boolean;
  seed?: (client: QueryClient) => void;
  wrap?: (page: ReactNode) => ReactNode;
  /** With the app's own toast beside the page, as main.tsx draws it: what a save says when it is through. */
  toast?: boolean;
  /** What the page at /slow waits for before it is drawn, as on a weak connection. */
  slow?: Promise<unknown>;
}

/** Opens `component` at `address`, whose word RECORD stands for the record's id: on record a. */
export async function openRecord(path: string, component: RouteComponent | undefined, address: string, { me, branch, straight, browser, seed, wrap = (page) => page, toast, slow }: Options) {
  const at = (record: string) => address.replace('RECORD', record);
  const client = new QueryClient({ ...(toast ? { mutationCache: doneToasts(undefined, () => isLeaving(router as never)) } : {}), defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed?.(client);
  function Shell() {
    useRouterState({ select: (state) => state.location });
    return <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch }}>{wrap(<Outlet />)}{toast && <DoneToast />}</StaffContext.Provider></QueryClientProvider>;
  }
  const root = createRootRoute({ component: Shell });
  const own = (app.routesById as unknown as Record<string, { options: { validateSearch?: never } }>)[path];
  const page = createRoute({ getParentRoute: () => root, path, component, validateSearch: own?.options.validateSearch });
  const other = createRoute({ getParentRoute: () => root, path: '$', loader: async ({ location }) => { if (location.pathname === '/slow') await slow; }, component: () => <p>Another page</p> });
  const first = straight ? at('a') : at('b');
  if (browser) window.history.replaceState(null, '', first);
  const router = createRouter({
    routeTree: root.addChildren([page, other]),
    history: browser ? createBrowserHistory() : createMemoryHistory({ initialEntries: [first] }),
    defaultRemountDeps: app.options.defaultRemountDeps as never,
  });
  render(<RouterProvider router={router as never} />);
  const go = async (to: string) => {
    act(() => router.history.push(to));
    await waitFor(() => expect(router.state.resolvedLocation?.href).toBe(to));
  };
  await waitFor(() => expect(router.state.status).toBe('idle'));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  if (!straight) await go(at('a'));
  return { go, at, client, router };
}
