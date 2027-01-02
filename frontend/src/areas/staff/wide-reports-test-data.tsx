import type { ReactElement } from 'react';
import { businessToday, daysBefore, retail } from '../../api/retail';
import { retailOrders } from '../../api/retail-orders';
import { ChartTable } from './insights/charts';
import { DrillTable, MembersView, PortfolioView, RevenueView } from './insights/page';
import { ExistingLoanView } from './lending/existing-loans';
import { LevelView } from './lending/performance';
import { StatementView as PaymentStatementView } from './payments/reconciliation';
import { StatementView } from './retail/account';
import { CreditControlView } from './retail/credit-control';
import { CustomerAgeingView } from './retail/customer-ageing';
import { DashboardView } from './retail/dashboard';
import { CategoryDetail } from './retail/evaluation';
import { OrderSummary } from './retail/orders';
import { OrdersReportPage } from './retail/orders-report';
import { ProfitTable, ValuationTable } from './retail/profit';
import { QuotationCard } from './retail/quotations';
import { SalesAnalysisView } from './retail/sales-analysis';
import { StockHealthView } from './retail/stock-health';
import { StocktakeReview } from './retail/stocktake';
import { WaitingReview } from './retail/stocktake-waiting';

// Every report and statement that is a wide table on a computer (issue #1810), each with long names and amounts of nine digits, for
// wide-reports.dom.test.tsx (nothing of the table is lost on a phone) and layout/wide-reports.layout.test.ts (nothing scrolls
// sideways there). Every name and amount is invented.

const today = businessToday();
const back = (n: number) => daysBefore(today, n);
const BIG = 987_654_000;
const ROWS = [0, 1, 2];
const LONG = 'Test extension cable 4 way with switches, heavy duty, 5 metres, white';
const name = (i: number) => (i === 1 ? LONG : `Test item ${i + 1}`);
const ignore = () => undefined;
const range = { from: back(29), to: today };
/** Each figure of a row is another amount, so one that is missing on a phone is never taken for its neighbour. */
const amount = (row: number, column: number) => BIG + row * 100 + column;

/** `shop` and `other` are branches of the person on screen, so their names are links. */
export function wideReports(shop: string, other: string): Record<string, ReactElement> {
  const nameOf = (id: string | undefined) => (id === other ? 'Test Shop Two of the long main road' : 'Test Shop One');
  const at = (i: number) => (i === 2 ? other : shop);
  const item = (i: number) => ({ product_id: `p${i}`, description: name(i), code: `TST-${i}`, unit: 'piece', branch_id: at(i) });
  const sold = (k: number, label = name) => ROWS.map((i) => ({ id: label === name ? `p${i}` : at(i + 1), label: label(i), code: label === name ? `TST-${i}` : undefined, qty: `${10 + i}.000`, unit: 'piece', sales_minor: amount(i, k), gross_profit_minor: amount(i, k + 1), margin_bp: 2800 + i * 100 }));
  const ageing = (i: number) => ({ owed_minor: amount(i, 1), not_due_minor: amount(i, 2), days1_to30_minor: amount(i, 3), days31_to60_minor: amount(i, 4), days61_to90_minor: amount(i, 5), over90_minor: i ? amount(i, 6) : 0 });
  const buyers = ROWS.map((i) => ({ customer_id: `c${i}`, name: i === 1 ? 'Test Buyer of the long main road by the market' : `Test Buyer ${i + 1}`, sale_count: 2 + i, terms_days: 30, credit_limit_minor: amount(i, 7), over_limit: i === 1, oldest_overdue_days: 12 * i, ageing: ageing(i) }));
  const cover = ROWS.map((i) => ({ ...item(i), qty_on_hand: `${i * 7}.000`, sold_last30: '40', days_of_cover: `${i * 2}.0`, suggested_qty: `${24 + i}.000`, capped: false, min_qty: '10', low_words: i ? 'below your minimum of 10' : undefined }));
  const count = { id: 'st1', status: 'waiting', created_at: `${today}T08:00:00Z`, counted_by_name: 'Test Seller One', lines: ROWS.map((i) => ({ ...item(i), line_no: i + 1, expected_qty: ['1200.000', '30.000', '8.000'][i], counted_qty: ['1210.000', '12.000', '8.000'][i], variance_qty: ['10.000', '-18.000', '0.000'][i] })) };
  const column = (key: string, label: string, kind: string) => ({ key, label, kind });
  Object.assign(retail, { getStocktake: () => Promise.resolve(count) });
  Object.assign(retailOrders, {
    fees: () => Promise.resolve({ ...range, orders: 41, items_minor: BIG, fees_minor: BIG, rows: ROWS.map((i) => ({ key: back(i), label: back(i), orders: 4 + i, items_minor: amount(i, 1), fees_minor: amount(i, 2) })) }),
    cancellations: () => Promise.resolve({ ...range, orders: 0, items_minor: 0, items: [], by_source: [] }),
  });
  const q = (data: unknown) => ({ data, error: null }) as never;
  return {
    worth: (
      <ValuationTable nameOf={nameOf} valuation={{ as_of: today, value_at_cost_minor: BIG, expected_sales_minor: BIG, expected_profit_minor: BIG, expected_profit_bp: 2500, categories: [], rows: ROWS.map((i) => ({ ...item(i), category: i ? 'Test category two' : 'Test category one', qty: `${5 + i}.000`, value_at_cost_minor: amount(i, 1), expected_sales_minor: amount(i, 2), expected_profit_minor: amount(i, 3), expected_profit_bp: 2500 + i * 100 })) } as never} />
    ),
    evaluation: (
      <CategoryDetail c={{ category_id: 'k1', category: 'Test category', stock: {}, period: {}, products_total: 3, products: ROWS.map((i) => ({ ...item(i), qty_on_hand: `${5 + i}.000`, period: { profit_minor: amount(i, 1) }, stock: { expected_profit_minor: amount(i, 2), over_cost_bp: 2500 + i * 100 } })) } as never} />
    ),
    profit: (
      <ProfitTable nameOf={nameOf} report={{ ...range, profit_minor: BIG, rows: ROWS.map((i) => ({ date: back(i), branch_id: at(i + 1), sales_minor: amount(i, 1), cost_of_sales_minor: amount(i, 2), usage_cost_minor: amount(i, 3), bad_debt_minor: amount(i, 4), stocktake_difference_minor: -amount(i, 5), profit_minor: i === 1 ? -amount(i, 6) : amount(i, 6) })) } as never} />
    ),
    received: (
      <ProfitTable report={{ ...range, credit_sale_recognition: 'on_payment', profit_minor: BIG, rows: ROWS.map((i) => ({ date: back(i), branch_id: shop, sold_minor: amount(i, 1), received_minor: amount(i, 2), sales_minor: amount(i, 3), cost_of_sales_minor: amount(i, 4), usage_cost_minor: 0, stocktake_difference_minor: 0, profit_minor: amount(i, 5) })) } as never} />
    ),
    statement: (
      <StatementView statement={{ ...range, opening_minor: amount(4, 1), closing_minor: amount(5, 1), lines: [
        { date: back(3), kind: 'sale', reference: 'S-000001', debit_minor: amount(0, 1), balance_minor: amount(0, 2) },
        { date: back(2), kind: 'payment', reference: 'P-000001', method: 'mobile_money', credit_minor: amount(1, 1), balance_minor: amount(1, 2) },
      ] } as never} />
    ),
    credit: (
      <CreditControlView accounts sort="amount" nameOf={nameOf} data={{ ...range, as_of: today, totals: { owed_minor: BIG, not_due_minor: BIG }, buyer_count: 3, overdue_count: 3, buyers, overdue: ROWS.map((i) => ({ sale_id: `s${i}`, sale_no: `S-00000${i}`, customer_id: `c${i}`, buyer_name: `Test Buyer ${i + 1}`, branch_id: at(i), due_date: back(9 + i), days_overdue: 9 + i, outstanding_minor: amount(i, 8) })), payments_minor: BIG, payments_by_method: [{ method: 'cash', count: 3, amount_minor: amount(6, 1) }, { method: 'mobile_money', count: 4, amount_minor: amount(6, 2) }], payments: ROWS.map((i) => ({ date: back(i), method: i ? 'mobile_money' : 'cash', count: 2 + i, amount_minor: amount(i, 9) })) } as never} />
    ),
    ageing: <CustomerAgeingView accounts data={{ as_of: today, totals: { owed_minor: BIG, not_due_minor: BIG }, customer_count: 3, customers: buyers } as never} />,
    reconciliation: (
      <PaymentStatementView canMark detail={{ rows_truncated: false, statement: { id: 'ps1', file_name: 'test-statement-of-the-month.csv', row_count: 3, matched_count: 1, different_count: 1, unmatched_count: 1, fees_posted_minor: BIG, currency: 'UGX', period_from: back(29), period_to: today }, rows: ROWS.map((i) => ({ row_no: i + 1, confirmation_code: `TESTCODE${i}ABCDEFGHJK`, amount_minor: amount(i, 1), fee_minor: amount(i, 2), fee_status: ['posted', 'none', 'none'][i], match_status: ['matched', 'different', 'unmatched'][i], reviewed_outside: i === 1 })) } as never} />
    ),
    'old-loan': (
      <ExistingLoanView loan={{ currency: 'UGX', warnings: [], schedule: ROWS.map((i) => ({ no: i + 1, due_date: back(60 - i * 30), principal_due_minor: amount(i, 1), interest_due_minor: amount(i, 2), paid_minor: amount(i, 3), unpaid_minor: amount(i, 4), status: ['paid', 'partially_paid', 'pending'][i] })) } as never} />
    ),
    analysis: (
      <SalesAnalysisView data={{ ...range, group: 'day', top: 10, slow_days: 30, profit_visible: true, totals: { sales_minor: BIG, sale_count: 321, gross_profit_minor: BIG, margin_bp: 2800 }, series: ROWS.map((i) => ({ period_start: back(i), sale_count: 9 + i, sales_minor: amount(i, 1), gross_profit_minor: amount(i, 2) })), by_product: sold(3), top_by_quantity: sold(5), by_branch: sold(7, (i) => nameOf(at(i + 1))), by_category: sold(9, (i) => `Test category ${i + 1}`), by_seller: sold(11, (i) => `Test Seller ${i + 1}`), slow_movers: ROWS.map((i) => ({ ...item(i), qty_on_hand: `${5 + i}.000`, stock_at_price_minor: amount(i, 13) })), slow_movers_total: 3, no_sales: ROWS.map((i) => ({ ...item(i), qty_on_hand: `${5 + i}.000`, stock_at_price_minor: amount(i, 14) })), no_sales_total: 3 } as never} />
    ),
    'analysis-cash': <SalesAnalysisView view="cash" data={{ ...range, group: 'month', top: 10, totals: { sales_minor: BIG, sale_count: 321 }, series: ROWS.map((i) => ({ period_start: back(i * 31), sale_count: 9 + i, sales_minor: amount(i, 1) })), by_product: sold(3), by_seller: sold(5, (i) => `Test Seller ${i + 1}`) } as never} />,
    health: (
      <StockHealthView nameOf={nameOf} range={range} data={{ lead_days: 14, cover_days: 30, velocity_days: 30, profit_visible: true, reorder: { items: cover, total: 3 }, cover: { items: cover, total: 3 }, slow_movers: { slow_months: 4, total: 3, value_at_cost_minor: BIG, items: ROWS.map((i) => ({ ...item(i), qty_on_hand: `${50 + i}.000`, last_sold_on: back(20 + i), months_of_stock: `${8 + i}`, capped: i === 2, days_counted: i === 1 ? 40 : 90, value_at_cost_minor: amount(i, 1), better_at: i === 1 ? { branch_id: other, sold_last90: '60', suggested_qty: '8.000' } : undefined })) },
        dead_stock: { days: 90, items_total: 3, value_at_price_minor: amount(7, 1), value_at_cost_minor: amount(7, 2), branches: [0, 2].map((i) => ({ branch_id: at(i), item_count: 2 + i, value_at_price_minor: amount(i, 2), value_at_cost_minor: amount(i, 3) })), items: ROWS.map((i) => ({ ...item(i), qty_on_hand: `${5 + i}.000`, value_at_price_minor: amount(i, 4), value_at_cost_minor: amount(i, 5) })) },
        shrinkage: [0, 2].map((i) => ({ branch_id: at(i), used_reports: 2, damaged_reports: 3, short_lines: 4, net_cost_minor: amount(i, 6) })) } as never} />
    ),
    orders: <OrdersReportPage />,
    count: <StocktakeReview stocktake={{ ...count, status: 'draft' } as never} onCommit={ignore} />,
    'count-waiting': <WaitingReview id="st1" onDone={ignore} />,
    dashboard: (
      <DashboardView nameOf={nameOf} data={{ date: today, profit_visible: true, today: { sales_minor: BIG, sale_count: 3 }, range: { period: 'month', ...range, group: 'day', current: { sales_minor: BIG, sale_count: 9 }, previous: { sales_minor: BIG, sale_count: 8 }, series: [] }, shops: [0, 2].map((i) => ({ branch_id: at(i), range_sales_minor: amount(i, 1), previous_sales_minor: amount(i, 2) - 50_000_000, range_gross_profit_minor: amount(i, 3), out_of_stock: 3 + i, low_stock: 7 + i })) } as never} />
    ),
    arrears: (
      <PortfolioView onDrill={ignore} query={q({ currency: 'UGX', grain: 'month', metrics: [], series: [], ageing: [], breakdowns: [], top_arrears: ROWS.map((i) => ({ loan_id: `l${i}`, loan_no: `LN-00${i}`, member_name: i === 1 ? 'Test Borrower of the long main road' : `Test Borrower ${i + 1}`, member_no: `M-00${i}`, days_past_due: 12 + i, arrears_minor: amount(i, 1), principal_outstanding_minor: amount(i, 2), officer_name: 'Test Officer One' })) })} />
    ),
    revenue: (
      <RevenueView onDrill={ignore} query={q({ currency: 'UGX', metrics: [], months: [], by_branch: [], by_product: ROWS.map((i) => ({ key: `k${i}`, label: `Test loan product ${i + 1}`, interest_minor: amount(i, 1), fees_minor: amount(i, 2), penalties_minor: amount(i, 3), recovered_minor: amount(i, 4), write_off_expense_minor: amount(i, 5), contribution_minor: amount(i, 6), effective_yield_bp: 1200 + i * 100 })) })} />
    ),
    members: (
      <MembersView onDrill={ignore} query={q({ grain: 'month', metrics: [], new_members: [], funnel: [], kyc: [], score_bands: [], staff: ROWS.map((i) => ({ user_id: `u${i}`, name: `Test Officer ${i + 1}`, members_registered: 101 + i, applications_submitted: 201 + i, appraisals: 301 + i, disbursements: 401 + i, repayments_recorded: 501 + i })) })} />
    ),
    'rows-behind': (
      <DrillTable table={{ key: 'active_loans', title: 'Active loans', currency: 'UGX', columns: [column('loan_id', 'Loan', 'id'), column('loan_no', 'Loan', 'text'), column('member_id', 'Member', 'id'), column('member_no', 'Member no', 'text'), column('member_name', 'Borrower', 'text'), column('product', 'Product', 'text'), column('disbursed_on', 'Given out', 'date'), column('principal_minor', 'Principal still owed', 'money'), column('arrears_minor', 'Arrears', 'money'), column('days_past_due', 'Days late', 'days')], rows: ROWS.map((i) => [`l${i}`, `LN-00${i}`, `m${i}`, `M-00${i}`, `Test Borrower ${i + 1}`, 'Test loan product', back(60 + i), String(amount(i, 1)), String(amount(i, 2)), String(12 + i)]) } as never} />
    ),
    'chart-table': <ChartTable caption="Interest, fees and profit contribution by month" kind="money" currency="UGX" series={[{ key: 'i', label: 'Interest' }, { key: 'f', label: 'Fees' }, { key: 'c', label: 'Contribution' }] as never} points={ROWS.map((i) => ({ label: `Month ${i + 1}`, values: [amount(i, 1), amount(i, 2), amount(i, 3)] }))} />,
  };
}

/** The records whose figures were one run-on sentence: the lines of a quotation and of a customer order, and a month of a lender. */
export function recordLines(shop: string): Record<string, ReactElement> {
  const lines = ROWS.map((i) => ({ line_no: i + 1, product_id: `p${i}`, description: name(i), qty: `${2 + i}.000`, unit: 'piece', unit_price_minor: amount(i, 1), line_total_minor: amount(i, 2) }));
  const buyer = { branch_id: shop, customer_id: 'c1', lines };
  return {
    quotation: <ul className="list-plain"><QuotationCard q={{ ...buyer, id: 'q1', number: 'Q-000001', buyer_name: 'Test Buyer 1', status: 'open', quote_date: back(3), valid_until: back(-10), total_minor: amount(8, 1) } as never} /></ul>,
    order: <div className="rt-card"><OrderSummary order={{ ...buyer, id: 'o1', order_no: 'O-000001', customer_name: 'Test Buyer 1', status: 'new', source: 'whatsapp', items_total_minor: amount(8, 1), delivery_fee_minor: amount(8, 2), total_minor: amount(8, 3) } as never} /></div>,
    income: <LevelView level="month" currency="UGX" basis="net" onOpen={ignore} rows={ROWS.map((i) => ({ start: `2026-0${i + 1}-01`, end: `2026-0${i + 1}-28`, interest_minor: amount(i, 1), fees_minor: amount(i, 2), gross_minor: amount(i, 3), net_minor: amount(i, 4) })) as never} />,
  };
}
