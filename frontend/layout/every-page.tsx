import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { router as appRouter } from '../src/app/router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page amounts-whole.layout.test.ts walks (issue #1409): the app's own route tree on the retail mock, which the test's own server
// switches on, so every shop screen draws under the real staff shell with its fabricated shop. Only the history differs, a memory
// history, as in offline-start.tsx; the test moves between screens through `window.appRouter`.

try {
  window.localStorage.setItem('bms.entry-location', 'no');
} catch {
  // Private windows may refuse storage; the prompt would show once, not fail the page.
}
const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/more'] }) });
(window as unknown as { appRouter: typeof router }).appRouter = router;

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
