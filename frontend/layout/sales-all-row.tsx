import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Sale, SalesSummaryGroup } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { AllDayRow, type ChainView } from '../src/areas/staff/retail/sales-chain';
import { pathKey, shutGroup, toggleGroup, type OpenGroups, type Selection } from '../src/areas/staff/retail/sales-chain-state';
import { SaleLinesTable, type SaleLineRow } from '../src/areas/staff/retail/sales';
import { saleTime } from '../src/areas/staff/retail/sales-grouped-state';
import { Gate, useIsPhone } from '../src/areas/staff/retail/ui';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sales-all-row.layout.test.ts lays out in a real browser (issue #1018): the All row above a day's categories, open,
// with a long item name, a long category name beside it and every extra column (quantity, price, time, paid by) stacked under
// the item name on a phone. Nothing is fetched: AllDayRow and SaleLinesTable take the day's lines as plain props, exactly as
// the real screens pass them. Every name and figure is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id;

const group: SalesSummaryGroup = { key: '2026-11-29', period: '2026-11-29', sales_count: 3, total_minor: 45_000, voided_count: 1 };
const sel: Selection = { from: '2026-11-29', to: '2026-11-29' };
const dayPath = pathKey('', 'day', group.key ?? '');
const allPath = pathKey(dayPath, 'all', '');

const sale = (id: string, createdAt: string, paymentMethod: string, total: number): Sale => ({
  id, sale_no: `S-${id}`, branch_id: branch, sale_date: '2026-11-29', created_at: createdAt, payment_method: paymentMethod, status: 'completed', total_minor: total,
});
const rows: SaleLineRow[] = [
  { sale: sale('a', '2026-11-29T13:05:00Z', 'cash', 30_000), line: { id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Twin and earth cable 2.5mm, 100 metre roll', qty: '2', unit_price_minor: 15_000, line_total_minor: 30_000 } },
  { sale: sale('b', '2026-11-29T09:00:00Z', 'mobile_money', 10_000), line: { id: 'l2', line_no: 1, product_id: 'p2', description: 'Test Charger', qty: '1', unit_price_minor: 10_000, line_total_minor: 10_000 } },
  { sale: sale('c', '2026-11-29T08:00:00Z', 'bank', 5_000), line: { id: 'l3', line_no: 1, product_id: 'p3', description: 'Test Extension cable 3m', qty: '1', unit_price_minor: 5_000, line_total_minor: 5_000 } },
];
const methodLabel = (m: string | undefined) => ({ cash: 'Cash', mobile_money: 'Mobile money', bank: 'Bank', credit: 'Credit' })[m ?? ''] ?? m ?? '';

function Page() {
  const [open, setOpen] = useState<OpenGroups>(() => new Map([[allPath, 'All']]));
  const phone = useIsPhone();
  const view: ChainView = {
    chain: ['category'],
    setChain: () => undefined,
    open,
    toggle: (key, label) => setOpen((o) => toggleGroup(o, key, label)),
    shut: (key) => setOpen((o) => shutGroup(o, key)),
    shutAll: () => setOpen(new Map()),
  };
  return (
    <Gate screen="salesHistory" title="All sales">
      {/* The day's own body, exactly as GroupRow draws it: AllDayRow first, then the categories' own list (sales-chain.tsx). */}
      <div className="rt-group-body">
        <AllDayRow
          group={group} sel={sel} path={dayPath} view={view} credit={false}
          renderLines={() => (
            <>
              <p className="rt-group-note">Day total UGX 45,000</p>
              <SaleLinesTable
                phone={phone}
                rows={rows}
                extra={[
                  { head: 'Time', cell: ({ sale }) => saleTime(sale.created_at) },
                  { head: 'Paid by', cell: ({ sale }) => methodLabel(sale.payment_method) },
                ]}
              />
            </>
          )}
        />
        <ul className="rt-group-list">
          <li className="rt-group">
            <button type="button" className="rt-group-head" aria-expanded="false">
              <span className="rt-group-title">Test cables, wires and a long category name from the market</span>{' '}
              <span className="rt-group-total">UGX 30,000</span>{' '}
              <span className="rt-group-meta">2 sales</span>
            </button>
          </li>
        </ul>
      </div>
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
