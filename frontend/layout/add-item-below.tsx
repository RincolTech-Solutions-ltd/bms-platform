import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, retail } from '../src/api/retail';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { RestockForm } from '../src/areas/staff/retail/restock';
import { SaleForm } from '../src/areas/staff/retail/sale';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page add-item-below.layout.test.ts lays out in a real browser (issue #1048, review of #1050): the real Record a sale
// (?screen=sale) or Buy stock (?screen=restock) form over the fabricated retail adapter, with 22 items that all have stock here,
// so the test can put 20 and more lines on it through the item picker and the Add an item button. window.names lists the items and window.branch the branch in use;
// window.special lists three more whose stock read fails, comes back with no rows, or wraps (a long unit word and a large stock).
// Every item is invented.

Object.assign(retail, createMockRetail());
const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const screen = new URLSearchParams(window.location.search).get('screen') ?? 'sale';
const SPECIAL = { failed: 'Kilo unread lamp', noRow: 'Lima rowless lamp', long: 'Mike long bundle' };
const WORDS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet'];

async function seed(): Promise<string[]> {
  const category = (await retail.listCategories())[0]?.id ?? '';
  const units = await retail.listUnits();
  const unit = (units.find((u) => u.name === 'piece') ?? units[0])?.id ?? '';
  for (const word of WORDS) {
    await retail.createProduct({ description: `Test layout ${word} lamp`, category_id: category, unit_id: unit, cost_minor: 1000, sell_minor: 2000 });
  }
  // The stock hint cases of review of #1050: an item whose stock read fails, one that comes back with no stock rows, and one
  // with a long unit word and a large stock, whose hint wraps to two lines on a phone 360 wide.
  const long = (await retail.createUnit('reinforcement bundle')).id ?? '';
  await retail.createProduct({ description: `Test layout ${SPECIAL.failed}`, category_id: category, unit_id: unit, cost_minor: 1000, sell_minor: 2000 });
  await retail.createProduct({ description: `Test layout ${SPECIAL.noRow}`, category_id: category, unit_id: unit, cost_minor: 1000, sell_minor: 2000 });
  await retail.createProduct({ description: `Test layout ${SPECIAL.long}`, category_id: category, unit_id: long, cost_minor: 1000, sell_minor: 2000 });
  const items = await retail.listProducts({ branchId: branch });
  await retail.createPurchase({
    purchased_on: businessToday(), payment_method: 'cash',
    lines: items.map((p) => ({ product_id: p.id ?? '', cost_minor: 1000, qty_by_branch: [{ branch_id: branch, qty: '50' }] })),
  }, 'k-layout-add-item-below');
  return items.map((p) => p.description ?? '');
}

const read = retail.getProduct.bind(retail);
retail.getProduct = async (id) => {
  const p = await read(id);
  if (p.description?.includes(SPECIAL.failed)) throw new Error('The stock could not be read.');
  if (p.description?.includes(SPECIAL.noRow)) return { ...p, stock_by_branch: undefined };
  if (p.description?.includes(SPECIAL.long)) return { ...p, stock_by_branch: (p.stock_by_branch ?? []).map((b) => ({ ...b, qty: '1234567' })) };
  return p;
};

void seed().then((names) => {
  Object.assign(window, { names: names.filter((n) => !Object.values(SPECIAL).some((w) => n.includes(w))), special: Object.values(SPECIAL).map((w) => `Test layout ${w}`), branch });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root') as HTMLElement).render(
    <RouterContextProvider router={layoutRouter(screen === 'restock' ? '/staff/retail/restock' : '/staff/retail/sell')}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch }}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            <div className="nav-layout-main rt">
              <header className="staff-bar"><div className="staff-bar-top"><strong>Test Shop Ntinda</strong></div></header>
              <h1>{screen === 'restock' ? 'Buy stock' : 'Record a sale'}</h1>
              {screen === 'restock' ? <RestockForm /> : <SaleForm branchId={branch} />}
            </div>
          </div></div></div>
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
});
