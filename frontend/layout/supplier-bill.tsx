import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { SupplierBill } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { SupplierBillView } from '../src/areas/staff/retail/supplier-bills';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page supplier-bill.layout.test.ts lays out in a real browser (issue #1219): one supplier invoice, its details and its
// lines, as after saving a new one. The long "The invoice compared with the goods" row widened the details table past a phone.
// ?font= scales the root font size as a phone's large text setting does. Nothing is fetched. Every name and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const bill: SupplierBill = {
  id: 'b1', bill_no: 'SB-TEST-000001', status: 'posted', supplier_id: 'sup1', supplier_name: 'Test Valley Foods Distributors',
  supplier_ref: 'TV 7781', branch_id: branch, bill_date: '2026-12-17', due_date: '2027-01-16', total_minor: 2380000, paid_minor: 0,
  credited_minor: 0, open_minor: 2380000, cleared_minor: 2380000, variance_minor: 0, note: 'Delivered with the second truck, checked at the gate',
  lines: [
    { id: 'l1', product_id: 'p1', description: 'Test Sugar 1kg packet', receipt_id: 'r1', receipt_no: 'GR-TEST-000001', qty: '400', unit_qty: '20', unit: 'carton', unit_price_minor: 88000, line_total_minor: 1760000, cleared_minor: 1760000, variance_minor: 0 },
    { id: 'l2', product_id: 'p2', description: 'Test Cooking oil 1 litre', receipt_id: 'r1', receipt_no: 'GR-TEST-000001', qty: '120', unit_qty: '10', unit: 'carton', unit_price_minor: 62000, line_total_minor: 620000, cleared_minor: 620000, variance_minor: 0 },
  ],
} as SupplierBill;
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const router = layoutRouter('/staff/retail/supplier-bills/b1');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main">
            <SupplierBillView bill={bill} nameOf={() => 'Test Branch Main Street'} payable />
          </div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
