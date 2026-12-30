import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { StaffContext } from '../src/areas/staff/context';
import { LendingPerformancePage } from '../src/areas/staff/lending/performance';
import { MarginsView } from '../src/areas/staff/retail/margins';
import { Statement } from '../src/areas/staff/retail/profit-drill';
import { layoutRouter } from './router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The pages figure-rows.layout.test.ts measures (issue #1776): the rows of a label with its "?" and an amount. ?page=lending is the whole of
// How my lending is doing, its answers given by the test; ?page=profit the statement of Profit by period; ?page=margins the rows whose
// amount is a link. ?minor= is the amount of the last two, ?theme=dark the dark theme. Invented figures.

const query = new URLSearchParams(window.location.search);
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
const m = Number(query.get('minor') ?? 9_282_809);
const me = {
  user_id: 'u1', kind: 'staff', full_name: 'Test Owner 01', all_branches: true, modules: ['lending', 'retail'],
  permissions: ['lending.reports.portfolio', 'lending.insights.read', 'lending.loans.read', 'retail.sale.read', 'retail.reports.read'],
  branches: [{ id: 'b1', code: 'BR1', name: 'Test Branch One' }, { id: 'b2', code: 'BR2', name: 'Test Branch Two' }],
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;

const profit = {
  statement: {
    figures: { sales_minor: m, cost_minor: m, gross_minor: m, own_use_minor: m, bad_debts_minor: m, expenses_minor: m, net_minor: -m },
    expense_categories: [{ category: 'Transport', amount_minor: m }], other_expenses_minor: m, still_owed_minor: m,
  },
};
const margins = {
  target_bp: 2000, totals: { sales_minor: m, cost_minor: m, profit_minor: m, margin_bp: 900, damage_and_use_minor: m, profit_after_damage_minor: -m },
  below_target: { items: [], total: 0 }, price_changes: { items: [], total: 0 }, by_product: [], by_category: [],
};

const pages: Record<string, [string, () => ReactNode]> = {
  lending: ['/staff/lending/performance', () => <LendingPerformancePage />],
  profit: ['/staff/retail/profit', () => <main className="rt"><h1>Profit</h1><Statement title="December 2026" data={profit as never} /></main>],
  margins: ['/staff/retail/margins', () => <main className="rt"><h1>Margins</h1><MarginsView data={margins as never} /></main>],
};
const [path, screen] = pages[query.get('page') ?? 'lending'] ?? pages.lending!;

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RouterContextProvider router={layoutRouter(path) as never}>
      <StaffContext.Provider value={{ me, branch: null }}>
        <div className="app-shell"><div className="app-content">{screen()}</div></div>
      </StaffContext.Provider>
    </RouterContextProvider>
  </QueryClientProvider>,
);
