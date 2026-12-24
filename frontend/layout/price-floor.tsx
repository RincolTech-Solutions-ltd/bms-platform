import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Product } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { SaleLineCard } from '../src/areas/staff/retail/sale-line';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The minimum profit floor's field error on Record sale (issue #1022) on a phone, at the default and a large font
// size: the red line under the Selling price box fits inside the screen and the quantity and price boxes next to it
// stay 48px even with the extra line of text. ?font= scales the root font size as a phone's large text setting does.
// Nothing is fetched. Every item is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const product: Product = {
  id: 'id-w9', code: 'W9', description: 'Test Energy Saving Bulb With A Long Name 9W Screw', unit: 'piece', category: 'Test Lighting', sell_minor: 6000, active: true,
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const ignore = () => undefined;

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/sell')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main rt">
            <h2>Items</h2>
            <SaleLineCard line={{ product, qty: '1', price: '4000' }} index={0} unitsOn={false} floorBelow
              onQty={ignore} onPrice={ignore} onUnit={ignore} onRemove={ignore} />
          </div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
