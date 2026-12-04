import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, type SavingsSuggestion } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { SavingsForm } from '../src/areas/staff/retail/savings';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page savings-date.layout.test.ts lays out in a real browser (issue #1007): the savings form of a till person, with the date
// of the entry, the day it is for, and the reason picker. Both days' suggestions are in the query cache, so nothing is fetched.
// Every name and figure is invented.

const me = { ...mockMe('cashier'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const today = businessToday();
for (const day of [today, daysBefore(today, 1)]) {
  const suggestion: SavingsSuggestion = {
    branch_id: branch, business_date: day, total_sold_minor: 100000, suggestion_token: `token-${day}`, suggested_minor: 20000,
    daily_profit_minor: 40000, day_expenses_minor: 0, available_minor: 40000, may_change_amount: true,
  } as SavingsSuggestion;
  client.setQueryData(['retail', 'savings-suggestion', branch, day], suggestion);
}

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
