import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { PriceToCheck } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { PriceCheckAlert, PricesToCheckPage } from '../src/areas/staff/retail/prices-to-check';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The pages prices-to-check.layout.test.ts lays out in a real browser (issue #1145, ADR-171): Buy stock's done screen note with
// its count and Check prices, then Prices to check with a long item name, a large price and the sticky Update button. The list is
// put in the query cache, so the page asks no server. ?font= scales the root font size as a phone's large text setting does.
// Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const rows: PriceToCheck[] = [
  {
    product_id: '00000000-0000-4000-8000-0000000c0001', code: 'EXT-CABLE-4WAY-10M-HEAVY', description: 'Test extension cable four way ten metre heavy duty with surge guard',
    unit: 'piece', sell_minor: 1_250_000_000, cost_minor: 1_300_000_000, lowest_price_minor: 1_300_000_001, reason: 'below_cost', suggested_sell_minor: 1_560_000_000, currency: 'UGX', version: 4,
  },
  {
    product_id: '00000000-0000-4000-8000-0000000c0002', code: 'TST-0002', description: 'Test soap', unit: 'bar', sell_minor: 6_500, cost_minor: 5_000,
    lowest_price_minor: 7_000, reason: 'below_minimum_profit', suggested_sell_minor: 7_000, currency: 'UGX', version: 1,
  },
];
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'prices-to-check', null], rows);

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/prices-to-check')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout"><div className="nav-layout-main">
          <main className="rt">
            <section aria-label="Purchase saved">
              <PriceCheckAlert count={12} deliveryId="00000000-0000-4000-8000-0000000d0001" />
            </section>
          </main>
          <PricesToCheckPage />
        </div></div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
