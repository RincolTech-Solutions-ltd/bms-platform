import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Sale } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { ReturnGoodsButton, SaleList } from '../src/areas/staff/retail/sales';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page sale-return-button.layout.test.ts lays out in a real browser (issue #1287): Return goods with the sale's actions, as
// the sale page draws it, then two sale cards each with Open and Return goods. Every name and figure is invented.

const admin = mockMe('admin');
const me = { ...admin, module_capabilities: { retail: ['returns'] }, tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = admin.branches?.[0]?.id ?? '';
const sale = (id: string, buyer: string): Sale => ({
  id, sale_no: `RS0000000${id}`, branch_id: branch, sale_date: '2026-12-01', payment_method: 'cash', status: 'completed', total_minor: 125_000, paid_minor: 125_000, balance_minor: 0, buyer_name: buyer,
  lines: [{ id: `l${id}`, line_no: 1, product_id: 'p1', description: 'Test Item 01', qty: '1.000', unit_price_minor: 125_000, line_total_minor: 125_000 }],
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sales')}>
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><main>
          <section className="sale-actions">
            <p className="cluster"><button type="button" className="btn-sm">Record payment</button><button type="button" className="btn-sm">Mark as paid</button></p>
            <p className="cluster"><ReturnGoodsButton sale={sale('1', 'Test Buyer 01')} /></p>
          </section>
          <SaleList items={[sale('2', 'Test Buyer with a rather long name of a business'), sale('3', 'Test Buyer 03')]} today="2026-12-18" onOpen={() => undefined} />
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
