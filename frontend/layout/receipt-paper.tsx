import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { ReceiptPreview, Sale, SaleReceipt } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { receiptKey, ShareReceipt } from '../src/areas/staff/retail/receipt-share';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page receipt-paper.layout.test.ts lays out in a real browser (issue #1203): the sale-complete screen's Send the receipt card
// with View receipt tapped, so the receipt as the PDF prints it shows on a phone 412 wide. The facts and the printed receipt are
// put in the query cache, so nothing is asked of a server. ?font= scales the root font size as a phone's large text setting does,
// ?theme=dark draws the dark theme. Every name, code and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';

const me = { ...mockMe('sales'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const sale: Sale = {
  id: 's1', sale_no: 'RS00000081', branch_id: branch, sale_date: '2026-12-17', payment_method: 'cash', status: 'completed', version: 1,
  buyer_name: 'Walk-in customer', total_minor: 17000000, paid_minor: 17000000, balance_minor: 0, lines: [], created_by: me.user_id,
};
const facts: SaleReceipt = {
  sale_id: 's1', receipt_no: 'RCT-2026-000081', business_name: 'Test Clothes and Bedding Shop', buyer_name: sale.buyer_name, customer_has_contact: false,
  payment_method: 'cash', currency: 'UGX', total_minor: 17000000, paid_minor: 17000000, balance_minor: 0, returned_minor: 0, net_minor: 17000000,
  credit_notes: [], sale_version: 1,
};
const preview: ReceiptPreview = {
  sale_id: 's1', sale_version: 1,
  printed: {
    title: 'RECEIPT', number: 'RCT-2026-000081', date: '17 Dec 2026', business_name: 'Test Clothes and Bedding Shop',
    branch_name: 'Test Shop Main Street', branch_location: 'Plot 12 Test Road, Test Town', buyer_name: 'Walk-in customer',
    sale_no: 'RS00000081', sale_date: '17 Dec 2026', payment: 'Cash', currency: 'UGX',
    lines: [
      { no: 1, code: 'TSH-M-RED-0001', description: 'T-shirt (M, Red)', detail: 'TSH-M-RED-0001', quantity: '1 piece', unit_price: '25,000', amount: '25,000' },
      { no: 2, code: 'BBS-03M-PNK-0002', description: 'Baby bodysuit (0-3m, Pink)', detail: 'BBS-03M-PNK-0002', quantity: '2 pieces', unit_price: '10,000', amount: '20,000' },
      // A code with no hyphen to break at (a long barcode-like code) and a long one-word name (review of #1208).
      { no: 3, code: 'TSHIRTMREDXL00012345', description: 'Superextralongsleevedshirt', detail: 'TSHIRTMREDXL00012345', quantity: '1 piece', unit_price: '125,000', amount: '125,000' },
    ],
    total: '170,000', total_words: 'One hundred seventy thousand Uganda shillings only', status: 'Paid in full by Cash.', returns: [],
    issued_by: 'Test Seller 01', issued_on: '17 Dec 2026', received: 'Received by Walk-in customer', footer: 'Thank you for shopping with us',
  },
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['retail', 'sale-receipt', receiptKey(sale)], facts);
client.setQueryData(['retail', 'sale-receipt-printed', receiptKey(sale)], preview);
const router = layoutRouter('/staff/retail/sell');

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={router}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <div className="app-shell"><div className="app-content"><div className="nav-layout">
          <div className="nav-layout-main">
            <ShareReceipt sale={sale} madeHere />
          </div>
        </div></div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
