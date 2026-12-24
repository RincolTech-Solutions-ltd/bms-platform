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
