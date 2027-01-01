import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, type RouteComponent } from '@tanstack/react-router';
import { act, render } from '@testing-library/react';
import type { Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { router as app } from '../app/router';
import { StaffContext } from '../areas/staff/context';
import { OfflineProvider, type Offline } from '../offline/offline-context';
import { PageNotices } from '../offline/one-notice';

// Any page of the retail part and of agent banking, drawn from the app's own route table, so a test over every page has a new route by itself.

const inPart = (p: string, part: string) => p === part || p.startsWith(`${part}/`);
/** The address of every retail and agent banking page, with `$name` for a record. */
export const RETAIL_ROUTES = Object.keys(app.routesByPath).filter((p) => inPart(p, '/staff/retail') || inPart(p, '/staff/agency'));

const CAPABILITIES = ['branch_roles', 'units', 'price_lists', 'customer_accounts', 'documents', 'purchasing', 'returns', 'transfer_receipt', 'evening_report'];
/** A person of a business that has every part of retail switched on; the owner counts and sees all agent banking, a seller counts. */
export function meWithEverything(role: 'admin' | 'sales'): Me {
  const me: Me = mockMe(role);
  const agency = role === 'admin' ? ['core.agency.count', 'core.agency.read_all'] : ['core.agency.count'];
  return { ...me, permissions: [...(me.permissions ?? []), ...agency], module_capabilities: { ...me.module_capabilities, retail: CAPABILITIES } } as Me;
}

type Lazy = { lazyFn?: () => Promise<{ options: { component?: RouteComponent } }>; options: { component?: RouteComponent; validateSearch?: never } };
export const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** Opens the page at `path`; a record in the address is `record`, and `search` follows it ("?branch=..."). */
export async function openRoute(path: string, { me, offline = null, branch = me.branches?.[0]?.id ?? '', client = new QueryClient({ defaultOptions: { queries: { retry: false } } }), record = 'x1', search = '' }: { me: Me; offline?: Offline | null; branch?: string; client?: QueryClient; record?: string; search?: string }) {
  const own = (app.routesByPath as unknown as Record<string, Lazy>)[path]!;
  const component = own.lazyFn ? (await own.lazyFn()).options.component : own.options.component;
  // PageNotices stands around the page as in the staff area (route.tsx).
  const root = createRootRoute({ component: () => <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}><PageNotices><Outlet /></PageNotices></OfflineProvider></StaffContext.Provider> });
  const page = createRoute({ getParentRoute: () => root, path, component, validateSearch: own.options.validateSearch });
  const other = createRoute({ getParentRoute: () => root, path: '$', component: () => null });
  const at = path.replace(/\$\w+/g, record) + search;
  window.history.replaceState(null, '', at);
  const router = createRouter({ routeTree: root.addChildren([page, other]), history: createMemoryHistory({ initialEntries: [at] }) });
  const view = render(<QueryClientProvider client={client}><RouterProvider router={router as never} /></QueryClientProvider>);
  await settle(120);
  return { client, view };
}
