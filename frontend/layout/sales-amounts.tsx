import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Sale } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { SaleList } from '../src/areas/staff/retail/sales';
import { AmountGroups, AmountSwitch } from '../src/areas/staff/retail/sales-amount-groups';
import { Gate } from '../src/areas/staff/retail/ui';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sales-amounts.layout.test.ts lays out in a real browser (issue #983): the sales of an opened group of All sales grouped
// by amount, with Expand all and Collapse all, a large amount, a long buyer name and, in the profit view (?view=profit), the
// sales with no profit figure. The Group by amount choice of the screen stands above them. ?many=1 draws 40 distinct amounts, which start closed. Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const shop = me.branches?.[0]?.id;
const sale = (id: string, buyer: string, total: number, profit: number | undefined): Sale => ({
  id, sale_no: `S-${id}`, branch_id: shop, sale_date: '2026-11-29', payment_method: 'cash', status: 'completed', buyer_name: buyer,
  total_minor: total, profit_minor: profit, paid_minor: total, balance_minor: 0, historical: false,
});
const few = [
  sale('a', 'Test Buyer North', 125_000, 25_000),
  sale('b', 'Test Buyer with a very long name from the market by the main road', 10_000, 2_000),
  sale('c', 'Test Buyer East', 10_000, 2_000),
  sale('d', 'Test Buyer West', 987_654_321, undefined),
];
const many = Array.from({ length: 40 }, (_, i) => sale(`m${i}`, `Test Buyer ${i}`, (i + 1) * 5_000, (i + 1) * 1_000));

function Page() {
  const [on, setOn] = useState(true);
  const view = query.get('view') === 'profit' ? 'profit' : 'cash';
  return (
    <Gate screen="salesHistory" title="All sales">
      <AmountSwitch on={on} view={view} onChange={setOn} />
      <AmountGroups
        items={query.get('many') ? many : few}
        view={view}
        renderSales={(list) => <SaleList items={list} today="2026-11-30" onOpen={() => {}} />}
      />
    </Gate>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sales')}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <div className="app-shell"><div className="app-content"><main>
          <Page />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
