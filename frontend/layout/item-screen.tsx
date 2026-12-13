import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Product } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { ProductPicker, warmProducts } from '../src/areas/staff/retail/ui';
import { OfflineProvider } from '../src/offline/offline-context';
import { OfflineProductPicker } from '../src/offline/offline-sale';
import { testOffline } from '../src/offline/test-kit';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page item-screen.layout.test.ts lays out in a real browser (issues #996 and #999): Record a sale with the staff bar, the title, a line
// of help and the item search, which on a phone opens the full screen item picker. The whole list of 5,000 items is put in the query
// cache, so nothing is asked of a server. With ?copy=1 the page is the sale screen's real path instead: an OfflineProvider holds the
// 5,000 items as the branch's offline copy (ADR-067), so the picker sorts and folds them itself when it mounts, and the query cache
// is empty. window.mountMs is the time the whole synchronous mount took. With ?long=1 the first three items are three colours of one roll with long
// names (issue #1068). With ?picker=offline the search is the offline sale's own picker over the offline copy, whose rows are the
// Count stock shape: the name a strong inside .cb-text, the figures under it and a verb beside it (issue #1072). With ?wrap=1 every one
// of the 5,000 names is long and wraps onto two or three lines, so no row is the counted ROW_PX (#1087 review). Every item is invented.

const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const query = new URLSearchParams(window.location.search);
// Issue #1068, ?long=1: three colours of one roll whose names differ only at their end and wrap onto two lines on a phone.
const LONG = ['Black', 'Yellow Green', 'Red'].map((colour) => `Test Brand / Sunbird Flex Coil 1.5mm x 50m - ${colour}`);
const items: Product[] = Array.from({ length: 14 }, (_, i) => ({
  id: `id-${i}`,
  code: `TST-${String(i + 1).padStart(4, '0')}`,
  description: query.has('long') && i < LONG.length ? LONG[i] : i % 4 === 0 ? `Test Energy Saving Bulb With A Long Name ${i}W` : `Test item ${i + 1}`,
  unit: 'piece',
  category: 'Test Lighting',
  sell_minor: 1000 * (i + 1),
  active: true,
  qty: i === 1 ? '0.000' : i === 2 ? '3.000' : '40.000',
  low_stock_level: '5.000',
}));
// Issue #999: the picker holds the whole list, so the page holds 5,000 items: the 14 above, then filler that the word "test" does not match.
for (let i = items.length; i < 5000; i++) {
  const description = query.has('wrap') ? `Test Brand / Sunbird Flex Coil ${i + 1} 1.5mm x 50m${i % 3 === 0 ? ' - Yellow Green With A Matt Finish For Outdoor Runs' : ' - Black'}` : `Filler bulb ${i + 1}`;
  items.push({ id: `id-${i}`, code: `FLR-${String(i + 1).padStart(4, '0')}`, description, unit: 'piece', category: 'Filler stock', sell_minor: 1000 + i, active: true, qty: '40.000', low_stock_level: '5.000' });
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
// As the picker's own read leaves it: the text of every item folded once.
const offlinePicker = query.get('picker') === 'offline';
const copy = query.has('copy') || offlinePicker;
if (!copy) client.setQueryData(['retail', 'products', 'all-active', branch], warmProducts(items));
const offline = copy ? testOffline(me, { online: !query.has('offline') && !offlinePicker, catalogue: { pricesAsOf: new Date().toISOString(), products: { [branch]: items }, customers: [] } }) : null;
(window as unknown as { added: string[] }).added = [];
const router = layoutRouter('/staff/retail/sell');

const started = performance.now();
flushSync(() => createRoot(document.getElementById('root') as HTMLElement).render(
  <OfflineProvider value={offline}>
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main rt">
            <header className="staff-bar"><div className="staff-bar-top"><strong>Test Shop Ntinda</strong></div></header>
            <h1>Record a sale</h1>
            {offlinePicker
              ? <OfflineProductPicker branchId={branch} onAdd={(p) => (window as unknown as { added: string[] }).added.push(p.code ?? '')} />
              : <ProductPicker id="sale-search" branchId={branch} showPrice warnStock onAdd={(p) => (window as unknown as { added: string[] }).added.push(p.code ?? '')} />}
            <p className="hint">Test line of help under the search.</p>
          </div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>
  </OfflineProvider>,
));
(window as unknown as { mountMs: number }).mountMs = performance.now() - started;
