import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Product } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { AddItemBelow } from '../src/app/ui/ItemCombobox';
import { StaffContext } from '../src/areas/staff/context';
import { SaleLineCard } from '../src/areas/staff/retail/sale';
import { ProductPicker, warmProducts } from '../src/areas/staff/retail/ui';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page add-item-below.layout.test.ts lays out in a real browser (issue #1048): Record a sale with its item search at the top,
// 20 sale lines, the Add an item button under the last one, and the payment fieldset after it. The whole item list is put in the
// query cache, so the phone's full screen picker asks nothing of a server; a pick adds a line as Sell does. Every item is invented.

const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const item = (i: number): Product => ({
  id: `id-${i}`, code: `TST-${String(i).padStart(4, '0')}`, description: i % 5 === 0 ? `Test Energy Saving Bulb With A Long Name ${i}W` : `Test item ${i}`,
  unit: 'piece', category: 'Test Lighting', sell_minor: 1000 * i, active: true, qty: '40.000', low_stock_level: '5.000',
});
const items = Array.from({ length: 30 }, (_, i) => item(i + 1));
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'products', 'all-active', branch], warmProducts(items));
const router = layoutRouter('/staff/retail/sell');
const ignore = () => undefined;

function Sale() {
  const [lines, setLines] = useState(() => items.slice(0, 20).map((p) => ({ product: p, qty: '1', price: String(p.sell_minor) })));
  return (
    <>
      <h1>Record a sale</h1>
      <ProductPicker id="sale-search" branchId={branch} showPrice warnStock onAdd={(p) => setLines((ls) => [...ls, { product: p, qty: '1', price: String(p.sell_minor) }])} />
      <h2>Items</h2>
      {lines.map((l, i) => (
        <SaleLineCard key={`${l.product.id}-${i}`} line={l} index={i} unitsOn={false} warnStock onQty={ignore} onPrice={ignore} onUnit={ignore} onRemove={ignore} />
      ))}
      <AddItemBelow picker="sale-search" lines={lines.length} focus={(i) => `qty-${i}`} />
      <fieldset>
        <legend>How is it paid?</legend>
        <label style={{ fontWeight: 400 }}><input type="radio" name="method" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} defaultChecked />Cash</label>
      </fieldset>
    </>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main rt">
            <header className="staff-bar"><div className="staff-bar-top"><strong>Test Shop Ntinda</strong></div></header>
            <Sale />
          </div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
