import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, type SavingsSuggestion } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { SavingsForm } from '../src/areas/staff/retail/savings';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page savings-why.layout.test.ts lays out in a real browser (issue #1001): the Savings form's line under Suggested savings.
// `?case=some` (something to save), `?case=nothing` (expenses at least the profit) or `?case=none` (no sales yet), shown for
// the owner. The answer is in the query cache, so nothing is fetched. Every figure is invented.

const kind = new URLSearchParams(location.search).get('case') ?? 'some';
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const date = businessToday();
const base = { branch_id: branch, business_date: date, suggestion_token: 'tok', may_change_amount: true, savings_rate_bp: 5000 };
const answers: Record<string, SavingsSuggestion> = {
  some: { ...base, total_sold_minor: 487500, daily_profit_minor: 146100, day_expenses_minor: 20000, available_minor: 126100, suggested_minor: 63050 },
  nothing: { ...base, total_sold_minor: 487500, daily_profit_minor: 146100, day_expenses_minor: 435000, available_minor: 0, suggested_minor: 0 },
  none: { ...base, total_sold_minor: 0, daily_profit_minor: 0, day_expenses_minor: 0, available_minor: 0, suggested_minor: 0 },
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'savings-suggestion', branch, date], answers[kind]);

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/savings')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><main>
          <SavingsForm branchId={branch} />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
