import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { recordLines, wideReports } from '../src/areas/staff/wide-reports-test-data';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page wide-reports.layout.test.ts lays out in a real browser (issue #1810): one report, ?report= names it. Every name and amount
// is invented and nothing is fetched.

const query = new URLSearchParams(window.location.search);
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual choices anyway */ }
const theme = query.get('theme');
if (theme) document.documentElement.dataset.theme = theme;
const base = mockMe('admin');
const me = { ...base, permissions: [...(base.permissions ?? []), 'lending.loans.read', 'lending.members.read', 'lending.insights.read'], modules: ['retail', 'lending'] } as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
const reports = { ...wideReports(shop, me.branches?.[1]?.id ?? ''), ...recordLines(shop) };
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, networkMode: 'always' } } });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: shop }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout"><main className="nav-layout-main">{reports[query.get('report') ?? 'worth']}</main></div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
