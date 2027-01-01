import { describe, expect, it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { Me } from '../api/client';
import type { StockHealth } from '../api/retail-analytics';
import { defaultRange } from '../areas/staff/retail/analytics-ui';
import { mockMe } from '../api/retail-mock';
import { CreditControlPage } from '../areas/staff/retail/credit-control';
import { EvaluationPage } from '../areas/staff/retail/evaluation';
import { EveningReportPage } from '../areas/staff/retail/evening-report';
import { EVENING_SAMPLE } from '../areas/staff/retail/evening-test-data';
import { businessToday } from '../api/retail';
import { RetailHome } from '../areas/staff/retail/home';
import { MarginsPage } from '../areas/staff/retail/margins';
import { ProfitPage, ValuationPage } from '../areas/staff/retail/profit';
import { RestockPage } from '../areas/staff/retail/restock';
import { SalesAnalysisPage } from '../areas/staff/retail/sales-analysis';
import { StockHealthPage } from '../areas/staff/retail/stock-health';
import { MoveStock } from '../areas/staff/retail/transfer';
import { StockMoves } from '../areas/staff/retail/transfers';
import { UsagePage } from '../areas/staff/retail/usage';
import { UsageHistoryPage } from '../areas/staff/retail/usage-history';
import { ItemPageView } from '../areas/staff/retail/item-page';
import { SalePageView } from '../areas/staff/retail/sale-page';
import { BranchPageView } from '../areas/staff/retail/branch-page';
import { PricesAndStockPage } from '../areas/staff/retail/prices-and-stock';
import { PricesToCheckPage } from '../areas/staff/retail/prices-to-check';
import { CreditCollectorPage } from '../areas/staff/retail/credit-collector';
import { RETAIL_REPORT_TOURS } from './tours-retail-reports';
import { describeTours } from './test-kit';

// Every page tour of the retail reports slice (issue #337): the screen each step points at is rendered as the user the tour
// is for, and the step's data-tour anchor must be in its markup.

const ADMIN = mockMe('admin');
const SELLER = mockMe('sales');
/** An administrator of a business the operator opened the evening report for (issue #1144). */
const OPENED = { ...ADMIN, module_capabilities: { ...ADMIN.module_capabilities, retail: [...(ADMIN.module_capabilities?.retail ?? []), 'evening_report'] } };

function screen(path: string): ReactElement {
  switch (path) {
    case '/staff/retail': return <RetailHome />;
    case '/staff/retail/restock': return <RestockPage />;
    case '/staff/retail/usage': return <UsagePage />;
    case '/staff/retail/usage-history': return <UsageHistoryPage />;
    case '/staff/retail/prices-and-stock': return <PricesAndStockPage />;
    case '/staff/retail/items/$productId': return <ItemPageView item={{ product_id: 'p1', code: 'TST-0001', description: 'Test item', unit: 'pc', total_qty: '5.000', active: true, shops: [] }} productId="p1" />;
    case '/staff/retail/sales/$saleId': return <SalePageView saleId="s1" onClose={() => undefined} />;
    case '/staff/retail/branches/$branchId': return <BranchPageView branchId={ADMIN.branches?.[0]?.id ?? ''} />;
    case '/staff/retail/transfer': return <MoveStock />;
    case '/staff/retail/transfers': return <StockMoves />;
    case '/staff/retail/evaluation/items': return <ValuationPage />;
    case '/staff/retail/profit': return <ProfitPage />;
    case '/staff/retail/sales-analysis': return <SalesAnalysisPage />;
    case '/staff/retail/margins': return <MarginsPage />;
    case '/staff/retail/stock-health': return <StockHealthPage />;
    case '/staff/retail/credit-sales/late': return <CreditControlPage />;
    case '/staff/retail/evaluation': return <EvaluationPage />;
    case '/staff/retail/prices-to-check': return <PricesToCheckPage />;
    case '/staff/retail/credit-collector': return <CreditCollectorPage />;
    case '/staff/retail/evening-report': return <EveningReportPage />;
    default: throw new Error(`no screen for ${path}`);
  }
}

/** Stock health with its report loaded, so the sections drawn from the data (slow movers, issue #414) are on the page. */
function seed(client: QueryClient, me: Me): void {
  const { from, to } = defaultRange();
  const health: StockHealth = {
    from, to, currency: 'UGX', top: 10, velocity_days: 30, lead_days: 14, cover_days: 30, profit_visible: false,
    cover: { items: [], total: 0 }, reorder: { items: [], total: 0 },
    dead_stock: { days: 90, branches: [], items: [], items_total: 0, value_at_price_minor: 0 },
    slow_movers: { days: 90, slow_months: 4, min_sold: 0, items: [], total: 0 },
    shrinkage: [],
  };
  client.setQueryData(['retail', 'stock-health', me.branches?.[0]?.id ?? null, from, to, 10, 14, 30], health);
  // Issue #1145: one item to check, so the list and its Update button are on the page.
  client.setQueryData(['retail', 'prices-to-check', null], [{
    product_id: '00000000-0000-4000-8000-00000000c001', code: 'TST-0001', description: 'Test Item', unit: 'pc', sell_minor: 1_000,
    cost_minor: 1_200, lowest_price_minor: 1_201, reason: 'below_cost', suggested_sell_minor: 1_500, currency: 'UGX', version: 1,
  }]);
  client.setQueryData(['retail', 'evening-report', businessToday()], EVENING_SAMPLE);
  // Issue #1151: one buyer who owes, so the list is on the page.
  client.setQueryData(['retail', 'credit-collector'], {
    as_of: businessToday(), currency: 'UGX', remind_gap_days: 3, buyer_count: 1, promises_due_today: 0, promises_broken: 0,
    buyers: [{ customer_id: '00000000-0000-4000-8000-00000000c101', name: 'Test Buyer 01', contact: '0700000001', owed_minor: 50_000, days_owing: 12, consent: 'not_asked', remind: 'not_agreed' }],
  });
}

describeTours('retail reports', RETAIL_REPORT_TOURS, {
  'page-retail-home': [ADMIN, SELLER],
  'page-restock': [ADMIN],
  'page-usage': [ADMIN],
  'page-usage-history': [ADMIN],
  'page-prices-and-stock': [ADMIN, SELLER],
  'page-item': [ADMIN, SELLER],
  'page-sale-record': [ADMIN],
  'page-branch': [ADMIN, SELLER],
  'page-transfer': [ADMIN],
  'page-transfers': [ADMIN],
  'page-valuation': [ADMIN],
  'page-profit': [ADMIN],
  'page-sales-analysis': [ADMIN],
  'page-margins': [ADMIN],
  'page-stock-health': [ADMIN],
  'page-credit-control': [ADMIN],
  'page-evaluation': [ADMIN],
  'page-prices-to-check': [ADMIN],
  'page-credit-collector': [ADMIN],
  'page-evening-report': [OPENED],
}, screen, seed);

describe('the evening report tour', () => {
  it('is not offered where the operator has not opened the report', () => {
    const tour = RETAIL_REPORT_TOURS.find((t) => t.id === 'page-evening-report');
    expect(tour?.audience(ADMIN)).toBe(false);
    expect(tour?.audience(OPENED)).toBe(true);
  });
});
