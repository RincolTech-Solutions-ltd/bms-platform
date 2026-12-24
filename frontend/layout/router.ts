import { createMemoryHistory, createRootRoute, createRoute, createRouter, type RouteComponent } from '@tanstack/react-router';

// The router a layout page gives its links and tabs (issue #717): a root route alone at `path`, so the page never loads the app's
// route tree and every screen behind it. The pages render inside RouterContextProvider, so no route of this router renders.

/** A router that stands at `path`, for the links and the current location of a layout page. */
export function layoutRouter(path: string) {
  return createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
}

/** A router with one matched route `path` (its own pattern, `/x/$id`) that draws `component`, for a page that reads the address. Drawn by RouterProvider. */
export function matchedRouter(path: string, component: RouteComponent, at = path) {
  const root = createRootRoute();
  return createRouter({ routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path, component })]), history: createMemoryHistory({ initialEntries: [at] }) });
}

/** A router that stands on the last of `pages`, each [address, its crumb], so the breadcrumbs have a trail to draw (issue #1505). */
export async function trailRouter(pages: [string, string][]) {
  const root = createRootRoute();
  const routes = pages.map(([path, crumb]) => createRoute({ getParentRoute: () => root, path, staticData: { crumb } }));
  const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory({ initialEntries: [pages[pages.length - 1]![0]] }) });
  await router.load();
  return router;
}
