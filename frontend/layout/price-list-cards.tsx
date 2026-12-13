import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { PriceList, PriceListItem } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { PriceLists } from '../src/areas/staff/retail/price-lists';
import { layoutRouter } from './router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page price-list-cards.layout.test.ts lays out in a real browser (issue #1077): the Price lists page with one list open,
// whose prices are cards on a phone, one under the cost reader's lowest allowed price. Every name and amount is invented.

const me = { ...mockMe('admin'), module_capabilities: { retail: ['price_lists'] }, tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const list: PriceList = { id: 'l1', name: 'Test Wholesale', currency: 'UGX', strict: false, active: true, current_items: 3, version: 1 };
const base = { price_list_id: 'l1', valid_from: '2026-12-13', status: 'current', below_cost: false } as const;
const items: PriceListItem[] = [
  { ...base, id: 'i1', product_id: 'p1', code: 'TC-0001', description: 'Test cable, twin and earth, 2.5mm, 100 metre roll', unit_id: 'u-roll', unit: 'Roll', min_qty: '0.000', price_minor: 100_000, below_cost: true, lowest_price_minor: 105_000 },
  { ...base, id: 'i2', product_id: 'p1', code: 'TC-0001', description: 'Test cable, twin and earth, 2.5mm, 100 metre roll', unit_id: 'u-ctn', unit: 'Carton', min_qty: '10.000', price_minor: 1_150_000 },
  { ...base, id: 'i3', product_id: 'p2', code: 'TS-0002', description: 'Test socket, double', unit_id: 'u-pc', unit: 'Piece', min_qty: '0.000', price_minor: 6_500, valid_to: '2026-12-31' },
];
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'price-lists'], [list]);
client.setQueryData(['retail', 'price-list-items', 'l1', '', false], { pages: [{ items, next_cursor: '' }], pageParams: [''] });
const router = layoutRouter('/staff/retail/price-lists');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main"><main className="rt"><PriceLists /></main></div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
