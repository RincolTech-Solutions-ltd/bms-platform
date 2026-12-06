import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { router as appRouter } from '../src/app/router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page offline-start.layout.test.ts opens in a real browser (issue #1032, ADR-146): the app's own route tree
// (src/app/router.tsx), so the real staff shell (`StaffLayout`, areas/staff/route.tsx) restores the session, decides
// the branch, waits behind its real loader with its real patient backstop and opens offline support, and the real
// Sell screen (/staff/retail/sale) and the real All sales screen (/staff/retail/sales) draw under it. The QueryClient
// has main.tsx's own defaults (queries retry once, mutations always run), so the retries the app really makes are the
// ones this page makes too. Only the history differs: a memory history standing at the address the test asks for
// (`?at=`, /staff/retail/sale by default), since the page itself lives at /layout/offline-start.html. The test moves
// between screens through `window.appRouter`, the same router the app's own links use. No service worker runs in
// this harness, so the app's own files load from the layout server; every request to the backend (/api/v1/) is what
// the test answers, rejects or leaves unanswered. Every id, name and amount is invented (api/retail-mock.ts).

const client = new QueryClient({ defaultOptions: { queries: { retry: 1 }, mutations: { networkMode: 'always' } } });
const at = new URLSearchParams(window.location.search).get('at') ?? '/staff/retail/sale';
const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [at] }) });
(window as unknown as { appRouter: typeof router }).appRouter = router;
// A wrong fallback to sign-in is marked for the test to assert it never happens; the real shell sends a person there
// itself (useSessionRestore's navigate), so this only watches where the router lands.
router.subscribe('onResolved', ({ toLocation }) => {
  if (toLocation.pathname.startsWith('/sign-in')) (window as unknown as { wentToSignIn?: boolean }).wentToSignIn = true;
});

// The geolocation-consent prompt a cold start on the real Sell screen would otherwise also show (entry-location.tsx)
// is not what this page tests, so it is answered up front, the same way a returning person's device already has.
try {
  window.localStorage.setItem('bms.entry-location', 'no');
} catch {
  // Private windows may refuse storage; the prompt would show once, not fail the page.
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
