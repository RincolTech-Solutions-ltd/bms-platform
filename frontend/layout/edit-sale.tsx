import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Sale } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { EditSaleFormView } from '../src/areas/staff/retail/edit-sale';
import { blankEdit } from '../src/areas/staff/retail/edit-sale-state';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page edit-sale.layout.test.ts lays out in a real browser (issue #1010): the Edit this sale form of a two line sale with long
// item names and a long reason already typed, with a changed price so the review line and the Save button show. Line 2's typed
// price is a nine-figure grouped amount (issue #1021 point 5, review round 8 must-fix 1), the same stress value sale-money.tsx
// uses for the Sell screen, so Edit this sale is proven against the same width, not only the smaller figure #1010 first used.
// Nothing is fetched. Every name and figure is invented.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const sale: Sale = {
  id: 's1',
  sale_no: 'RS00000001',
  branch_id: branch,
  sale_date: '2026-12-03',
  payment_method: 'cash',
  status: 'completed',
  total_minor: 1234500,
  paid_minor: 1234500,
  lines: [
    { id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Item gg2 with a long name that has to wrap on a phone', qty: '1.000', unit_price_minor: 20000, line_total_minor: 20000 },
    { id: 'l2', line_no: 2, product_id: 'p2', description: 'Test Carton of 24 bottles', qty: '48.000', sale_qty: '2.000', sale_unit: 'carton', sale_unit_id: 'u1', sale_unit_price_minor: 1214500, unit_price_minor: 50604, line_total_minor: 2429000 },
  ],
};
const form = { ...blankEdit(sale), reason: 'The price was typed wrong at the till and the buyer paid the real one', lines: [{ lineNo: 1, qty: '1', price: '25000' }, { lineNo: 2, qty: '2', price: '123456700' }] };
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sales')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><main>
          <section aria-label="Sale">
            <EditSaleFormView sale={sale} form={form} today="2026-12-04" onChange={() => undefined} onSubmit={() => undefined} onCancel={() => undefined} />
          </section>
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
