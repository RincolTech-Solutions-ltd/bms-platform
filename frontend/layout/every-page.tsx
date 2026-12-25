import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { businessToday, retail } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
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
/** Makes the shop's customer owe for one sale, and gives the address where a payment is taken from them (issue #1510). */
(window as unknown as { payPage: () => Promise<string> }).payPage = async () => {
  const [[customer], [item]] = await Promise.all([retail.listCustomers(), retail.listProducts({})]);
  await retail.createSale({
    branch_id: mockMe('admin').branches?.[0]?.id ?? '', payment_method: 'credit', customer_id: customer?.id, sale_date: businessToday(),
    lines: [{ product_id: item?.id ?? '', qty: '1', unit_price_minor: 50_000 }],
  }, 'layout-owes');
  return `/staff/retail/credit-sales/pay/${customer?.id ?? ''}`;
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
