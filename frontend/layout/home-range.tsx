import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, retail } from '../src/api/retail';
import { retailAnalytics, type Dashboard } from '../src/api/retail-analytics';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { RetailDashboard } from '../src/areas/staff/retail/dashboard';
import { writeRange } from '../src/areas/staff/retail/range-state';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page home-range.layout.test.ts lays out in a real browser (issue #988): the real shop Home (RetailDashboard) for all
// branches on Last 30 days, as the owner had it on an iPhone, with its RangePicker, whose Choose days opens the one days sheet.
// Nothing is fetched from a server; every figure is invented.

Object.assign(retail, createMockRetail(), { cashDaily: async () => ({ items: [] }) });
const today = businessToday();
const body: Dashboard = {
  date: today, currency: 'UGX', profit_visible: true, shops: [],
  today: { sales_minor: 36000, sale_count: 3, cash_minor: 21000, credit_minor: 15000 },
  last7_sales_minor: 66000, last30_sales_minor: 90000,
  range: {
    period: '30d', from: daysBefore(today, 29), to: today, previous_from: daysBefore(today, 59), previous_to: daysBefore(today, 30), group: 'day',
    current: { sales_minor: 90000, sale_count: 12, average_sale_minor: 7500 },
    previous: { sales_minor: 60000, sale_count: 8, average_sale_minor: 7500 },
    series: [2, 1, 0].map((n, i) => ({ start: daysBefore(today, n), sales_minor: 10000 * (i + 1), previous_sales_minor: 5000 * (i + 1) })),
  },
};
Object.assign(retailAnalytics, { dashboard: async () => body });
const me = { ...mockMe('admin'), module_capabilities: { retail: [] }, tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
writeRange(me.user_id ?? '', { period: '30d' });
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <div className="app-shell"><div className="app-content"><main className="rt"><RetailDashboard /></main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
