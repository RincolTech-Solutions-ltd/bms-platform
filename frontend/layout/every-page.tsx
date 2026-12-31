import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserHistory, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { retail } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { router as appRouter } from '../src/app/router';
import { owingCustomer } from './mock-shop';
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
// ?history=browser stands on the browser's own address, as the app does: a view kept there (a drill, Gross or Net) is a step the router hears.
const browser = new URLSearchParams(window.location.search).get('history') === 'browser';
if (browser) window.history.replaceState(null, '', '/staff/more');
const router = createRouter({ routeTree: appRouter.routeTree, history: browser ? createBrowserHistory() : createMemoryHistory({ initialEntries: ['/staff/more'] }) });
const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
Object.assign(window, { appRouter: router, shopApi: retail, queries });
/** Makes the shop's customer owe for one sale, and gives the address where a payment is taken from them (issue #1510). */
(window as unknown as { payPage: () => Promise<string> }).payPage = async () => `/staff/retail/credit-sales/pay/${await owingCustomer(retail, mockMe('admin').branches?.[0]?.id ?? '')}`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={queries}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
