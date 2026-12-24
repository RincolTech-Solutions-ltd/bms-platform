import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { HomeCards, homeSummaryKey } from '../src/areas/staff/home-cards';
import { heldFeesKey } from '../src/areas/staff/lending/held-fees-card';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page home-lists.layout.test.ts lays out in a real browser (issue #1493): Home's cards that list short names with an amount at
// the end of the line, Top items, Each shop today and Renewal fees to hand back. ?font= scales the root font size. Every name and
// figure is invented.

const font = Number(new URLSearchParams(window.location.search).get('font') ?? '1');
document.documentElement.style.fontSize = `${font * 100}%`;

const admin = mockMe('admin');
const me = {
  ...admin,
  modules: ['retail', 'lending'],
  permissions: [...(admin.permissions ?? []), 'lending.loans.read', 'lending.repayments.create'],
  permission_scopes: undefined,
} as unknown as Me;

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(homeSummaryKey(undefined), {
  date: '2026-12-22',
  week_from: '2026-12-21',
  top_items: {
    today: [
      { item_id: '1', label: 'Test Sugar 1kg', qty: '24', unit: 'pack', sales_minor: 125_000 },
      { item_id: '2', label: 'Test Soap', qty: '9', unit: 'bar', sales_minor: 45_000 },
    ],
    week: [],
  },
  branches: [
    { branch_id: 'a', name: 'Main', sales_minor: 125_000, sale_count: 12 },
    { branch_id: 'b', name: 'Kiosk', sales_minor: 450_000, sale_count: 9 },
    { branch_id: 'c', name: 'Depot', sales_minor: 0, sale_count: 0 },
  ],
});
client.setQueryData(heldFeesKey(undefined), {
  items: [
    { loan_id: '1', loan_no: 'LN000101', member_no: 'M0001', taken_on: '2026-12-01', held_minor: 25_000, currency: 'UGX' },
    { loan_id: '2', loan_no: 'LN000102', member_no: 'M0002', held_minor: 5_000, currency: 'UGX' },
  ],
  balanced: true,
  difference_minor: 0,
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <main className="rt">
          <HomeCards />
        </main>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
