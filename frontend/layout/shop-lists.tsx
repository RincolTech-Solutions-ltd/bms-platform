import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { useState, type ComponentType, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import { businessToday, retail, type Customer, type GoodsReceipt, type Product, type PurchaseOrder, type Quotation, type RetailDocument, type Sale, type SupplierBill, type SupplierPayment } from '../src/api/retail';
import { retailOrders, type Order } from '../src/api/retail-orders';
import { mockMe } from '../src/api/retail-mock';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { ArticleView, HowDoIPage } from '../src/areas/staff/help/page';
import { ASK_STATUS_KEY } from '../src/areas/staff/help/ask';
import { FIGURES_STATUS_KEY } from '../src/areas/staff/help/ask-figures';
import { BuyersPage } from '../src/areas/staff/retail/catalogue-people';
import { ProductsPage } from '../src/areas/staff/retail/catalogue-products';
import { CustomerPaymentScreen } from '../src/areas/staff/retail/customer-payment';
import { DocumentsPage } from '../src/areas/staff/retail/documents';
import { BlindRoute } from '../src/areas/staff/retail/goods-receive';
import { MoneyPage, MorePage } from '../src/areas/staff/tab-pages';
import { RetailHome } from '../src/areas/staff/retail/home';
import { CataloguePage } from '../src/areas/staff/retail/catalogue';
import { Setup } from '../src/areas/staff/setup';
import { SHORT_LINK_QUERY } from '../src/areas/staff/short-link';
import { RetailSettings } from '../src/areas/staff/retail/settings';
import { GoodsReceivedPage } from '../src/areas/staff/retail/goods-received';
import { OrdersPage } from '../src/areas/staff/retail/orders';
import { PurchaseOrdersPage } from '../src/areas/staff/retail/purchase-orders';
import { QuotationsPage } from '../src/areas/staff/retail/quotations';
import { SupplierBillsPage } from '../src/areas/staff/retail/supplier-bills';
import { SupplierPaymentsPage } from '../src/areas/staff/retail/supplier-payments';
import { AddAdvanceScreen, RepayAdvanceScreen } from '../src/areas/staff/retail/advances';
import { AddBankingScreen } from '../src/areas/staff/retail/banking';
import { RecordExpenseScreen } from '../src/areas/staff/retail/expenses';
import { Route as QuickAddRoute } from '../src/areas/staff/retail/quick-add';
import { RestockPage } from '../src/areas/staff/retail/restock';
import { RecordSale } from '../src/areas/staff/retail/sale';
import { ReturnNewPage } from '../src/areas/staff/retail/return-new';
import { AddSavingsScreen } from '../src/areas/staff/retail/savings';
import { SupplierCreditNewPage } from '../src/areas/staff/retail/supplier-credit-new';
import { SupplierPaymentNewPage } from '../src/areas/staff/retail/supplier-payment-new';
import { MoveStock } from '../src/areas/staff/retail/transfer';
import { UsagePage } from '../src/areas/staff/retail/usage';
import { AddWithdrawalScreen } from '../src/areas/staff/retail/withdrawals';
import { StocktakePage } from '../src/areas/staff/retail/stocktake';
import { StaffBar, StaffSideNav } from '../src/areas/staff/route';
import { StaffTabBar } from '../src/areas/staff/tabs';
import { OfflineProvider, type Offline } from '../src/offline/offline-context';
import { TourProvider } from '../src/tour/host';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter, matchedRouter } from './router';

// The page shop-lists.layout.test.ts lays out in a real browser (issue #1402): a shop list as the staff layout draws it, under the
// one-row bar and the list header. ?page= names it (PAGES below). ?count= is how many rows its list has, 0
// for an empty one; the entry forms (issue #1407) stand under the same bar, ?offline=1 with no internet; ?shop=all chooses every shop; ?role=sales is a seller. ?lines=1 opens them with items on (issue #1508). ?font= scales the root font size as a phone's large text
// setting does. The reads are stand-ins; nothing else is fetched. Every name, number and amount is invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
try { localStorage.clear(); } catch { /* a blocked storage starts on the usual list anyway */ }
onlineManager.setEventListener(() => undefined);
// ?net=1: the phone has internet, so the question box of Help may ask (issue #1412).
onlineManager.setOnline(query.get('net') === '1');

const base = mockMe(query.get('role') === 'sales' ? 'sales' : 'admin');
const me = {
  ...base,
  // ?access=none: the business has none of these, so their pages say so.
  module_capabilities: { retail: query.get('access') === 'none' ? [] : ['price_lists', 'customer_accounts', 'documents', 'purchasing', 'customer_orders', 'returns'] },
  branches: (base.branches ?? []).map((b, i) => (i === 0 ? { ...b, name: 'Another test shop with a rather long name on the main road', logo_url: null } : b)),
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
const count = Number(query.get('count') ?? '120');
const long = 'Test extension cable 4 way with switches, heavy duty, 5 metres, white';
const products = (n: number): Product[] => Array.from({ length: n }, (_, i) => ({
  id: `p${i}`, code: `TST-${i}`, description: i === 1 ? long : `Test item ${i + 1}`, category: i % 2 ? 'Test Fittings and switches' : 'Test Lighting', category_id: `c${i % 2}`, unit: 'piece',
  qty: i === 2 ? '0.000' : `${1127 - i * 3}.000`, sell_minor: i === 0 ? 1_250_000 : 4500 + i * 100, active: true,
  packs: i === 3 ? [{ id: 'k3', unit_id: 'u2', unit: 'Carton', factor: '24.000', active: true, standard: true }] : [],
}));
const customers: Customer[] = Array.from({ length: count }, (_, i) => ({ id: `b${i}`, name: i === 1 ? 'Test Buyer 02 Hardware and Building Supplies Limited' : `Test Buyer ${String(i + 1).padStart(2, '0')}`, contact: `+2567000000${String(i % 100).padStart(2, '0')}`, balance_minor: i % 3 === 2 ? 0 : 103_500 + i * 1000, version: 1 }));

const rows = <T,>(make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const no = (prefix: string, i: number) => `${prefix}-${String(i + 1).padStart(6, '0')}`;
const day = (i: number) => `2026-12-${String(28 - (i % 28)).padStart(2, '0')}`;
const who = (i: number) => (i === 1 ? 'Test Supplier 02 Hardware and Building Supplies Limited' : `Test Supplier ${String(i + 1).padStart(2, '0')}`);
const total = (i: number) => (i === 0 ? 12_500_000 : 103_500 + i * 1000);
const orders: Order[] = rows((i) => ({ id: `o${i}`, order_no: no('OR', i), branch_id: shop, status: (['ordered', 'packed', 'out_for_delivery'] as const)[i % 3], source: 'whatsapp', customer_name: who(i).replace('Supplier', 'Buyer'), delivery_date: i % 4 ? day(i) : undefined, total_minor: total(i), items_total_minor: total(i), delivery_fee_minor: 0, lines: [] } as unknown as Order));
const payments = rows((i) => ({ id: `y${i}`, payment_no: no('SP', i), supplier_name: who(i), branch_id: shop, paid_on: day(i), amount_minor: total(i), method: i % 2 ? 'mobile_money' : 'cash', status: i === 3 ? 'reversed' : 'posted' } as unknown as SupplierPayment));
const documents = rows((i) => ({ id: `d${i}`, number: no('INV', i), type: (['invoice', 'delivery_note', 'quotation'] as const)[i % 3], buyer_name: who(i).replace('Supplier', 'Buyer'), branch_id: shop, issue_date: day(i), total_minor: i % 3 === 1 ? undefined : total(i), status: 'issued' } as unknown as RetailDocument));
const quotations = rows((i) => ({ id: `q${i}`, number: no('QT', i), status: 'open', expired: i === 3, buyer_name: who(i).replace('Supplier', 'Buyer'), branch_id: shop, quote_date: day(i), valid_until: day(i), total_minor: total(i), lines: [] } as unknown as Quotation));
const purchases = rows((i) => ({ id: `r${i}`, order_no: no('PO', i), status: (['draft', 'sent', 'partly_received'] as const)[i % 3], supplier_name: who(i), ordered_on: day(i), line_count: 2, total_minor: total(i) } as unknown as PurchaseOrder));
const receipts = rows((i) => ({ id: `g${i}`, receipt_no: no('GR', i), status: 'posted', supplier_name: who(i), branch_id: shop, received_on: day(i), order_no: i % 2 ? no('PO', i) : undefined, total_minor: total(i) } as unknown as GoodsReceipt));
const bills = rows((i) => ({ id: `l${i}`, bill_no: no('SB', i), supplier_ref: `T ${i + 1}`, status: 'posted', kind: 'goods', supplier_name: who(i), due_date: day(i), total_minor: i === 0 ? 999_999_999 : total(i), open_minor: i === 0 ? 999_999_999 : i % 2 ? 0 : total(i) } as unknown as SupplierBill));

const listed = (items: unknown[]) => () => Promise.resolve({ items }) as never;
Object.assign(retailOrders, { list: listed(orders), board: () => Promise.resolve({ ordered: 12, packed: 7, out_for_delivery: 3, due_today: 4, overdue: 2, delivered_today: 5 }) });
Object.assign(retail, {
  listSupplierPayments: listed(payments),
  listDocuments: listed(documents),
  documentSeries: () => Promise.resolve([]),
  listQuotations: listed(quotations),
  listPurchaseOrders: listed(purchases),
  listGoodsReceipts: listed(receipts),
  listSupplierBills: listed(bills),
  listCatalogue: ({ categoryId }: { categoryId?: string }) => Promise.resolve({ items: products(categoryId ? Math.min(13, count) : count) }),
  listCustomerPage: () => Promise.resolve({ items: customers }),
});
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
for (const key of ['orders', 'supplier-payments', 'documents', 'document-series', 'quotations', 'purchase-orders', 'goods-receipts', 'supplier-bills']) client.setQueryDefaults(['retail', key], { networkMode: 'always' });
client.setQueryDefaults(['retail', 'catalogue', 'products'], { networkMode: 'always' });
client.setQueryDefaults(['retail', 'catalogue', 'buyers'], { networkMode: 'always' });
client.setQueryData(['retail', 'catalogue', 'categories'], ['Test Lighting', 'Test Fittings and switches', 'Test Cables and wires', 'Test Solar panels'].map((name, i) => ({ id: `c${i}`, name, active: true, product_count: 13 + i * 7, version: 1 })));
client.setQueryData(['retail', 'customer-groups'], []);
client.setQueryData(['retail', 'suppliers'], ['pay', 'receive'].includes(query.get('page') ?? '') ? [{ id: 's1', name: 'Test Supplier 01', active: true }] : []);
client.setQueryData(['retail', 'stock', shop, '', false], products(count).map(({ id, ...p }) => ({ ...p, product_id: id })));
client.setQueryData(['retail', 'stocktakes', 'unfinished', shop], []);
client.setQueryData(['retail', 'price-lists'], []);
client.setQueryData(['retail', 'capabilities'], { capabilities: { profile: 'shops' }, version: 1 });
// ?ask=off: the business has no Ask BMS; ?figures=1: it may ask about its own figures too (issue #1412).
client.setQueryData(ASK_STATUS_KEY, { enabled: query.get('ask') !== 'off', revision: 'layout' });
client.setQueryData(FIGURES_STATUS_KEY, { enabled: query.get('figures') === '1' });
client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.0.0.1', platformHost: 'localhost' });
client.setQueryData(['branding'], { display_name: 'Test Traders', logo_url: null });
client.setQueryData(['retail', 'banking-expected', shop, businessToday()], { branch_id: shop, business_date: businessToday(), cash_expected_minor: 0, expected_minor: 0, savings_minor: 0, banked_so_far_minor: 0 });
client.setQueryData(['retail', 'savings-suggestion', shop, businessToday()], { business_date: businessToday(), total_sold_minor: 0, daily_profit_minor: 0, day_expenses_minor: 0, available_minor: 0, suggested_minor: 0, may_change_amount: true });
client.setQueryData(['retail', 'sale-returns', 's1'], []);
client.setQueryData(['retail', 'sale', 's1'], {
  id: 's1', sale_no: 'SA-BR1-000321', branch_id: shop, sale_date: '2026-12-21', status: 'completed', payment_method: 'credit', customer_id: 'b1', buyer_name: 'Test Buyer 02 Hardware and Building Supplies Limited', total_minor: 12_500_000, paid_minor: 0, balance_minor: 12_500_000,
  lines: ['Test item 1', long].map((description, i) => ({ id: `l${i}`, line_no: i + 1, product_id: `p${i}`, description, qty: '10.000', unit_price_minor: 625_000, line_total_minor: 6_250_000 })),
} as unknown as Sale);
// Three open sales in two shops, one brought in from the old records, and a delivery fee (issue #1510).
const debts = [4_500_000, 7_000_000, 1_000_000].map((owes, i) => ({ id: `d${i}`, sale_no: `SA-BR${i}-000321`, branch_id: me.branches?.[i % 2]?.id, sale_date: `2026-1${i}-21`, created_at: `2026-1${i}-21T08:00:00Z`, status: 'completed', payment_method: 'credit', customer_id: 'b1', buyer_name: 'Test Buyer 02 Hardware and Building Supplies Limited', total_minor: owes, paid_minor: 0, balance_minor: owes, historical: i === 2, lines: [{ id: `l${i}`, description: i ? long : 'Test item 1' }] }) as unknown as Sale);
client.setQueryData(['retail', 'account', 'b1'], { customer_id: 'b1', name: 'Test Buyer 02 Hardware and Building Supplies Limited', balance_minor: 12_500_000, version: 1, as_of: businessToday(), covers: { every: true, count: 2, of: 2, open_only: false, branch_closed: false, people: 'everyone' } });
client.setQueryData(['retail', 'account-balance', 'b1'], { customer_id: 'b1', balance_minor: 12_500_000, delivery_fees_owed_minor: 25_000, delivery_fees: [{ order_id: 'o1', order_no: 'OR-000001', fee_minor: 25_000 }], open_sales: debts.map((s) => ({ sale_id: s.id, sale_no: s.sale_no, branch_id: s.branch_id, sale_date: s.sale_date, balance_minor: s.balance_minor, ...(s.historical ? { historical: true } : {}) })) });
client.setQueryDefaults(['retail', 'sales'], { networkMode: 'always' });
if (query.get('page') === 'customer-pay') Object.assign(retail, { listSales: listed(debts) });
// ?lines=1 (issue #1508): the forms with a list of items open with two on them, one sold in cartons too, and the search finds the items.
if (query.get('lines') === '1') {
  me.module_capabilities = { retail: [...(me.module_capabilities?.retail ?? []), 'units'] };
  const [first, second] = [products(4)[3], products(2)[1]].map((p) => ({ ...p, cost_minor: 3200 })) as [Product, Product];
  const draft = (name: string, value: object) => sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key: `layout-${name}`, draft: value }));
  draft(`restock:${me.user_id ?? ''}`, { supplierId: '', purchasedOn: businessToday(), method: 'cash', lines: [{ product: first, cost: '76800', sell: '4800', unitId: 'u2', packSize: '24', qtyByBranch: { [shop]: '5' } }, { product: second, cost: '1250000', sell: '1500000', qtyByBranch: { [shop]: '12' } }] });
  draft(`transfer:${me.user_id ?? ''}:${shop}`, { toBranchId: me.branches?.[1]?.id ?? '', transferDate: businessToday(), note: '', lines: [{ product: first, qty: '6', packs: '2' }, { product: second, qty: '3' }] });
  draft(`usage:${me.user_id ?? ''}:${shop}`, { kind: 'damaged', reason: '', lines: [{ product: first, qty: '2' }, { product: second, qty: '1' }] });
  const items = products(12);
  Object.assign(retail, { listAllProducts: () => Promise.resolve(items), listProducts: () => Promise.resolve(items), getProduct: (id: string) => Promise.resolve({ ...items.find((p) => p.id === id), stock_by_branch: [{ branch_id: shop, qty: '40.000' }] }) });
  for (const key of ['products', 'product-stock']) client.setQueryDefaults(['retail', key], { networkMode: 'always' });
}
const quiet = { items: [], syncing: false, needsSignIn: false };
const offline = { manager: true, othersWaiting: 0, connectivity: { online: () => query.get('offline') !== '1', subscribe: () => () => undefined }, engine: { subscribe: () => () => undefined, snapshot: () => quiet } } as unknown as Offline;
const ignore = () => undefined;

const QuickAdd = QuickAddRoute.options.component as ComponentType;
const ReceiveBlind = BlindRoute.options.component as ComponentType;
const PAGES: Record<string, { path: string; page: ReactElement }> = {
  items: { path: '/staff/retail/catalogue/products', page: <ProductsPage /> },
  buyers: { path: '/staff/retail/catalogue/buyers', page: <BuyersPage /> },
  // Record payment from a customer (issue #1510): ?access=none is a business without customer accounts, where a sale is tapped first.
  'customer-pay': { path: '/staff/retail/credit-sales', page: <CustomerPaymentScreen customerId="b1" /> },
  orders: { path: '/staff/retail/orders', page: <OrdersPage /> },
  payments: { path: '/staff/retail/supplier-payments', page: <SupplierPaymentsPage /> },
  documents: { path: '/staff/retail/documents', page: <DocumentsPage /> },
  quotations: { path: '/staff/retail/quotations', page: <QuotationsPage /> },
  purchases: { path: '/staff/retail/purchase-orders', page: <PurchaseOrdersPage /> },
  receipts: { path: '/staff/retail/goods-received', page: <GoodsReceivedPage /> },
  buy: { path: '/staff/retail/restock', page: <RestockPage /> },
  count: { path: '/staff/retail/stocktake', page: <StocktakePage /> },
  sell: { path: '/staff/retail/sale', page: <RecordSale /> },
  move: { path: '/staff/retail/transfer', page: <MoveStock /> },
  usage: { path: '/staff/retail/usage', page: <UsagePage /> },
  quick: { path: '/staff/retail/quick-add', page: <QuickAdd /> },
  banking: { path: '/staff/retail/banking/new', page: <AddBankingScreen /> },
  savings: { path: '/staff/retail/savings/new', page: <AddSavingsScreen /> },
  expense: { path: '/staff/retail/expenses/new', page: <RecordExpenseScreen /> },
  withdrawal: { path: '/staff/retail/withdrawals/new', page: <AddWithdrawalScreen /> },
  advance: { path: '/staff/retail/advances/new', page: <AddAdvanceScreen /> },
  repay: { path: '/staff/retail/advances/repay', page: <RepayAdvanceScreen /> },
  receive: { path: '/staff/retail/goods-received/new', page: <ReceiveBlind /> },
  pay: { path: '/staff/retail/supplier-payments/new', page: <SupplierPaymentNewPage /> },
  'supplier-credit': { path: '/staff/retail/supplier-credits/new', page: <SupplierCreditNewPage /> },
  return: { path: '/staff/retail/returns/new/$saleId', page: <ReturnNewPage /> },
  help: { path: '/staff/help', page: <HowDoIPage /> },
  answer: { path: '/staff/help/record-a-sale', page: <ArticleView articleId="record-a-sale" /> },
  bills: { path: '/staff/retail/supplier-bills', page: <SupplierBillsPage /> },
  more: { path: '/staff/more', page: <MorePage /> },
  money: { path: '/staff/money', page: <MoneyPage /> },
  retail: { path: '/staff/retail', page: <RetailHome /> },
  catalogue: { path: '/staff/retail/catalogue', page: <CataloguePage /> },
  settings: { path: '/staff/retail/settings', page: <RetailSettings /> },
  setup: { path: '/staff/setup', page: <Setup /> },
};
// Business set-up: the settings are there, and the cards over Plan and modules come later, as they do on a slow line (issue #1412): when the
// test sends `late-cards`, never by a clock, or a slow runner has them before the first height is taken (issue #1812).
if (query.get('page') === 'setup') {
  Object.assign(me, { is_owner: true, modules: ['retail'], permissions: [...(me.permissions ?? []), 'core.settings.manage'] });
  client.setQueryData(['settings'], { version: 1, display_name: 'Test Traders', setup_dismissed: true });
  addEventListener('late-cards', () => {
    client.setQueryData(['plan'], { plan_name: 'Test plan', modules: ['retail'], modules_available: ['lending'], modules_in_plan: ['retail'], can_change: true, applies_at_once: true, requests: [], changes: [] });
    client.setQueryData(SHORT_LINK_QUERY, { link: 'example.test/traders', url: 'https://example.test/traders' });
    client.setQueryData(['retail', 'shop-locations'], Array.from({ length: 6 }, (_, i) => ({ branch_id: `b${i}`, branch_name: `Test shop ${i + 1}` })));
  }, { once: true });
}
const { path, page } = PAGES[query.get('page') ?? 'items'] as { path: string; page: ReactElement };

// These read what the address asks for (useSearch), which needs a route that is matched.
const READS_SEARCH = ['quick', 'pay', 'supplier-credit'];

function Screen() {
  const [branch, setBranch] = useState(query.get('shop') === 'all' ? ALL_BRANCHES : shop);
  return (
    <StaffContext.Provider value={{ me, branch, chooseBranch: setBranch }}>
      <OfflineProvider value={offline}>
        <TourProvider me={me} saveProgress={false}>
          <div className="app-shell"><div className="app-content"><div className="nav-layout">
            {/* The app always draws the side menu, and beside it the bar of the main button keeps to the window (kit.css). */}
            {query.get('page') === 'customer-pay' && <StaffSideNav me={me} onBranch={setBranch} busy={false} onSignOut={ignore} />}
            <div className="nav-layout-main">
              <StaffBar me={me} branch={branch} onBranch={setBranch} onSignOut={ignore} onSignOutEverywhere={ignore} onMyDetails={ignore} />
              {page}
            </div>
            <StaffTabBar me={me} />
          </div></div></div>
        </TourProvider>
      </OfflineProvider>
    </StaffContext.Provider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    {path.includes('$') ? (
      <RouterProvider router={matchedRouter(path, Screen, path.replace('$saleId', 's1')) as never} />
    ) : READS_SEARCH.includes(query.get('page') ?? '') ? (
      <RouterProvider router={createRouter({ routeTree: createRootRoute({ component: Screen, notFoundComponent: () => null }), history: createMemoryHistory({ initialEntries: [path] }) }) as never} />
    ) : (
      <RouterContextProvider router={layoutRouter(path)}><Screen /></RouterContextProvider>
    )}
  </QueryClientProvider>,
);
