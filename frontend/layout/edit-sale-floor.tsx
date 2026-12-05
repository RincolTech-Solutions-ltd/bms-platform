import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useEffect } from 'react';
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

// The minimum profit floor on Edit this sale (issue #1022) in a real browser: the red field error under the
// Selling price box, and (?confirm=1) the confirm panel that replaces Save the corrected sale and Keep the sale as
// it is while a holder of retail.price.below_cost confirms once more. The panel is the form's own state, reached
// the same way a person reaches it: a click on Save the corrected sale once (never submitted, since onSubmit is a
// no-op here). Nothing is fetched. Every name and figure is invented.

const confirming = new URLSearchParams(window.location.search).get('confirm') === '1';

/** Clicks Save once mounted, with the floor failing and the permission held, to reach the confirm panel. */
function ConfirmOnce() {
  useEffect(() => {
    document.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
  }, []);
  return null;
}

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const sale: Sale = {
  id: 's1',
  sale_no: 'RS00000001',
  branch_id: branch,
  sale_date: '2026-12-03',
  payment_method: 'cash',
  status: 'completed',
  total_minor: 20000,
  paid_minor: 20000,
  lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Item gg2 with a long name that has to wrap on a phone', qty: '1.000', unit_price_minor: 20000, line_total_minor: 20000 }],
};
const form = { ...blankEdit(sale), reason: 'The price was typed wrong at the till and the buyer paid the real one', lines: [{ lineNo: 1, qty: '1', price: '100' }] };
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sales')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><main>
          <section aria-label="Sale">
            <EditSaleFormView
              sale={sale}
              form={form}
              today="2026-12-04"
              floorOk={[false]}
              floorAskable={[true]}
              mayBelowCost={confirming}
              onChange={() => undefined}
              onSubmit={() => undefined}
              onCancel={() => undefined}
            />
            {confirming && <ConfirmOnce />}
          </section>
        </main></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
