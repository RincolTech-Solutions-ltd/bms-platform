import { Outlet, createRootRoute, createRoute, createRouter, redirect, useRouterState } from '@tanstack/react-router';
import { recordOf } from './record-pages';
import { iconToKeep, PLATFORM_BRAND, useShellBrand } from './branding';
import { useKeptIcon } from './business-icon';
import { Landing } from './landing';
import { NotFound } from './not-found';
import { RefreshButton } from './refresh-button';
import { Shell } from './shell';
import { RouteError, screenFile } from './stale-app';
import { WORDS } from './glossary';
import { withLine } from '../whats-new/load';

// Route-level split (ADR-009): /staff and /member are separate lazily loaded route trees, so a
// member never downloads staff code; sign-in and invitation acceptance are small chunks of their
// own. The platform host (BMS_PLATFORM_HOST) serves the public sign-up page and applicant page and
// the operator portal under /platform (ADR-024), each lazily loaded as well.

// The root layout is the shared shell (brand bar, theme colour, Powered-by footer): every route
// below it inherits it, so no area draws its own.
// The header controls show where there is data to refresh: the member and operator areas, not the public pages.
// The operator sign-in and first-run setup sit under /platform but are plain forms with no data, so they get no button.
const DATA_AREA = /^\/(staff|member|platform)(\/|$)/;
const NO_DATA = /^\/platform\/(sign-in|setup)\/?$/;

// The staff area draws its own one top bar, which holds Refresh beside Search (issue #631); the Powered-by footer shows there only
// on More and the settings pages, so a working screen ends at its content.
const STAFF = /^\/staff(\/|$)/;
const STAFF_FOOTER = /^\/staff\/(more|setup|retail\/settings)\/?$/;

/** Whether the shell's brand bar shows the refresh button on `pathname`. */
export const showsRefresh = (pathname: string) => DATA_AREA.test(pathname) && !NO_DATA.test(pathname) && !STAFF.test(pathname);

/** Whether the shell draws the Powered-by footer on `pathname`. */
export const showsFooter = (pathname: string) => !STAFF.test(pathname) || STAFF_FOOTER.test(pathname);

// The public page that explains the app (issue #1107, ADR-164) reads nothing of the host's business, its branding included, so it
// carries the Rincol Tech brand on every host.
const PUBLIC_PAGE = /^\/about\/?$/;

function RootLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (PUBLIC_PAGE.test(pathname)) {
    return (
      <Shell brand={PLATFORM_BRAND}>
        <Outlet />
      </Shell>
    );
  }
  return <BrandedLayout pathname={pathname} />;
}

function BrandedLayout({ pathname }: { pathname: string }) {
  const brand = useShellBrand();
  useKeptIcon(iconToKeep(brand));
  return (
    <Shell
      brand={brand}
      actions={showsRefresh(pathname) ? <RefreshButton key={pathname} /> : undefined}
      bar={!STAFF.test(pathname)}
      footer={showsFooter(pathname)}
    >
      <Outlet />
    </Shell>
  );
}

const rootRoute = createRootRoute({ component: RootLayout });

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Landing });

const signInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-in' }).lazy(() =>
  screenFile(() => import('../areas/auth/sign-in')).then((m) => m.Route),
);

// What is this app? (issue #1107, FR-TEN-14): public, no sign-in, linked from sign-in.
const aboutRoute = createRoute({ getParentRoute: () => rootRoute, path: '/about' }).lazy(() =>
  screenFile(() => import('../areas/public/about-the-app')).then((m) => m.Route),
);

const forgotPasswordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/forgot-password' }).lazy(() =>
  screenFile(() => import('../areas/auth/forgot-password')).then((m) => m.Route),
);

const resetPasswordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/reset-password' }).lazy(() =>
  screenFile(() => import('../areas/auth/reset-password')).then((m) => m.Route),
);

const acceptInvitationRoute = createRoute({ getParentRoute: () => rootRoute, path: '/accept-invitation' }).lazy(() =>
  screenFile(() => import('../areas/auth/accept-invitation')).then((m) => m.Route),
);

const staffRoute = createRoute({ getParentRoute: () => rootRoute, path: '/staff', staticData: { crumb: 'Home' } }).lazy(() =>
  screenFile(() => import('../areas/staff/route')).then((m) => m.Route),
);

const staffHomeRoute = createRoute({ getParentRoute: () => staffRoute, path: '/', staticData: { crumb: 'Home' } }).lazy(() =>
  // The line is started beside Home and not in its import, so that its file is never taken for one that Home needs (#1670).
  withLine(screenFile(() => import('../areas/staff/home'))).then((m) => m.Route),
);

const staffApprovalsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/approvals', staticData: { crumb: 'Approvals' } }).lazy(() =>
  screenFile(() => import('../areas/staff/approvals')).then((m) => m.Route),
);

const staffMyRequestsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/my-requests', staticData: { crumb: 'My requests' } }).lazy(() =>
  screenFile(() => import('../areas/staff/my-requests')).then((m) => m.Route),
);

// Agent banking and mobile money (issue #1878, ADR-260): Today, the lines, the days and one day.
const agencyScreen = <P extends string>(path: P, crumb: string) => createRoute({ getParentRoute: () => staffRoute, path, staticData: { crumb } });
const staffAgencyRoute = agencyScreen('/agency', 'Agent banking').lazy(() => screenFile(() => import('../areas/staff/agency/today')).then((m) => m.Route));
const staffAgencyLinesRoute = agencyScreen('/agency/lines', 'Banks and networks').lazy(() => screenFile(() => import('../areas/staff/agency/lines')).then((m) => m.Route));
const staffAgencyDaysRoute = agencyScreen('/agency/days', 'Agent banking days').lazy(() => screenFile(() => import('../areas/staff/agency/days')).then((m) => m.Route));
const staffAgencyDayRoute = agencyScreen('/agency/days/$dayId', 'Agent banking day').lazy(() => screenFile(() => import('../areas/staff/agency/days')).then((m) => m.DayRoute));

const staffSetupRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup', staticData: { crumb: 'Business set-up' } }).lazy(() =>
  screenFile(() => import('../areas/staff/setup')).then((m) => m.Route),
);

// Branches: close or reopen one, mark a head office as keeping no goods (issue #329). Under Business set-up in the trail.
const staffBranchesRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/branches', staticData: { crumb: 'Branches' } }).lazy(() =>
  screenFile(() => import('../areas/staff/branches/page')).then((m) => m.Route),
);

// Two-step sign-in: the administrator's policy under Business set-up, and a person's own set-up (issue #348, ADR-046).
const staffTwoStepPolicyRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/two-step', staticData: { crumb: 'Two-step sign-in' } }).lazy(() =>
  screenFile(() => import('../areas/staff/two-step/page')).then((m) => m.Route),
);
// Approval rules (issue #343, ADR-091): which actions need an administrator first, and from what amount. Under Business set-up.
const staffApprovalRulesRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/approvals', staticData: { crumb: 'Approval rules' } }).lazy(() =>
  screenFile(() => import('../areas/staff/approval-rules/page')).then((m) => m.Route),
);
// What the business sends by push and when the daily summary goes (issue #412). Under Business set-up in the trail.
const staffBusinessNotificationsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/notifications', staticData: { crumb: 'Notifications for the business' } }).lazy(() =>
  screenFile(() => import('../areas/staff/notifications/business')).then((m) => m.Route),
);
// Plan and billing (issue #480, ADR-075): the plan, what is paid, how to pay and the receipts. Under Business set-up in the trail.
const staffBillingRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/billing', staticData: { crumb: 'Plan and billing' } }).lazy(() =>
  screenFile(() => import('../areas/staff/billing/page')).then((m) => m.Route),
);
// Close the business (issue #571, ADR-090): the Owner's request, its review step and its cancel. Under Business set-up in the trail.
const staffCloseRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/close', staticData: { crumb: 'Close the business' } }).lazy(() =>
  screenFile(() => import('../areas/staff/close/page')).then((m) => m.Route),
);
// Referrals (issue #464, ADR-069): the business's own link to the sign-up and the businesses it referred. Under Business set-up.
const staffReferralsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/referrals', staticData: { crumb: 'Referrals' } }).lazy(() =>
  screenFile(() => import('../areas/staff/referrals/page')).then((m) => m.Route),
);
// Imports to sign off (issue #134): the tenant admin reads the reconciliation of an import and signs it. Under Business set-up;
// ?run= opens one import, as the link Rincol Tech sends does.
const staffImportsSignOffRoute = createRoute({
  getParentRoute: () => staffRoute,
  path: '/setup/imports',
  staticData: { crumb: 'Imports to sign off' },
  validateSearch: (s: Record<string, unknown>): { run?: string } => ({ run: typeof s.run === 'string' ? s.run : undefined }),
}).lazy(() => screenFile(() => import('../areas/staff/imports/page')).then((m) => m.Route));
// Bring in your data (issue #141): the business's imports, one import's steps, and its problems grouped by kind. Under Business
// set-up; run by the holder of core.imports.manage (each page checks IMPORT_ROUTE_PERMISSION).
const staffImportRunsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/imports/runs', staticData: { crumb: 'Bring in your data' } }).lazy(() =>
  screenFile(() => import('../areas/staff/imports/runs')).then((m) => m.Route),
);
const staffImportRunRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/imports/runs/$runId', staticData: { crumb: 'Import' } }).lazy(() =>
  screenFile(() => import('../areas/staff/imports/run')).then((m) => m.Route),
);
const staffImportProblemsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/setup/imports/runs/$runId/problems', staticData: { crumb: 'Problems' } }).lazy(() =>
  screenFile(() => import('../areas/staff/imports/problems')).then((m) => m.Route),
);
// The Money and More pages of the phone's bottom tabs (issue #539).
const staffMoneyRoute = createRoute({ getParentRoute: () => staffRoute, path: '/money', staticData: { crumb: 'Money' } }).lazy(() =>
  screenFile(() => import('../areas/staff/tab-pages')).then((m) => m.MoneyRoute),
);
const staffMoreRoute = createRoute({ getParentRoute: () => staffRoute, path: '/more', staticData: { crumb: 'More' } }).lazy(() =>
  screenFile(() => import('../areas/staff/tab-pages')).then((m) => m.MoreRoute),
);

// The component kit (#520): administrators only, not in the menu.
const staffKitRoute = createRoute({ getParentRoute: () => staffRoute, path: '/kit', staticData: { crumb: 'Component kit' } }).lazy(() =>
  screenFile(() => import('../areas/staff/kit/page')).then((m) => m.Route),
);
const staffOwnTwoStepRoute = createRoute({ getParentRoute: () => staffRoute, path: '/two-step', staticData: { crumb: 'Your two-step sign-in' } }).lazy(() =>
  screenFile(() => import('../areas/staff/two-step/own')).then((m) => m.Route),
);

const staffRetailRoute = createRoute({ getParentRoute: () => staffRoute, path: '/retail', component: Outlet, staticData: { crumb: 'Retail' } });

// `search` reads the address's query for a screen that takes one (Quick add's name and Sell's item, issue #632).
const retailScreen = <P extends string>(path: P, crumb?: string, search?: (s: Record<string, unknown>) => Record<string, string | undefined>) =>
  createRoute({ getParentRoute: () => staffRetailRoute, path, staticData: { crumb }, ...(search ? { validateSearch: search } : {}) });
/**
 * Issue #1889: the old address of a page that is now a view of another leads to that view, its search kept, in place of the step,
 * so a saved link, a notice and Back still land there; the router does it on the phone, so also with no internet.
 */
const movedTo = (path: string, to: string) =>
  createRoute({ getParentRoute: () => staffRetailRoute, path, staticData: { crumb: 'Moved' }, beforeLoad: ({ location }) => { throw redirect({ href: `${to}${location.searchStr}`, replace: true }); } });
/** The text parameters of the address that a screen reads, each one or nothing. */
const textParams = (...names: string[]) => (s: Record<string, unknown>) =>
  Object.fromEntries(names.map((n) => [n, typeof s[n] === 'string' ? s[n] : undefined])) as Record<string, string | undefined>;
const retailHomeRoute = retailScreen('/', 'Retail').lazy(() => screenFile(() => import('../areas/staff/retail/home')).then((m) => m.Route));
// `item` is the item Quick add just made (issue #632, Sell it) and `branch` where its stock was added: the sale starts with it on there.
const retailSaleRoute = retailScreen('/sale', 'Sell', textParams('item', 'branch')).lazy(() => screenFile(() => import('../areas/staff/retail/sale')).then((m) => m.Route));
// Issue #336: `sale` opens one sale, so a sale number elsewhere links to it; `item` and `branch` open the stock of one item or branch.
// Issue #1889: Customers who owe, the one page of who owes; By customer and By sale here, By how late at /late.
const retailCreditSalesRoute = retailScreen('/credit-sales', WORDS.customersWhoOwe, textParams('sale')).lazy(() => screenFile(() => import('../areas/staff/retail/sales')).then((m) => m.CreditRoute));
// Issue #1510 (ADR-232): a payment from one customer, reached from wherever they are shown; under Credit sales, so the same tab is lit.
const retailCustomerPaymentRoute = retailScreen('/credit-sales/pay/$customerId', 'Record payment').lazy(() => screenFile(() => import('../areas/staff/retail/customer-payment')).then((m) => m.Route));
const retailSalesRoute = retailScreen('/sales', 'All sales', textParams('sale')).lazy(() => screenFile(() => import('../areas/staff/retail/sales')).then((m) => m.Route));
// Issue #336: a sale and a branch at their own address, so a sale number or a branch name opens its record.
const retailSalePageRoute = retailScreen('/sales/$saleId', 'Sale').lazy(() => screenFile(() => import('../areas/staff/retail/sale-page')).then((m) => m.Route));
const retailBranchPageRoute = retailScreen('/branches/$branchId', 'Branch').lazy(() => screenFile(() => import('../areas/staff/retail/branch-page')).then((m) => m.Route));
// Customer orders with delivery (issue #385): the list by step, one order with its history, and the fees and cancellations report.
const retailOrdersRoute = retailScreen('/orders', 'Orders').lazy(() => screenFile(() => import('../areas/staff/retail/orders')).then((m) => m.Route));
const retailOrderRoute = retailScreen('/orders/$orderId', 'Order').lazy(() => screenFile(() => import('../areas/staff/retail/order')).then((m) => m.Route));
const retailOrdersReportRoute = retailScreen('/orders-report', 'Delivery fees and cancellations').lazy(() => screenFile(() => import('../areas/staff/retail/orders-report')).then((m) => m.Route));
const retailRestockRoute = retailScreen('/restock', WORDS.buyStock, textParams('again', 'edit')).lazy(() => screenFile(() => import('../areas/staff/retail/restock')).then((m) => m.Route));
const retailRestocksRoute = retailScreen('/restocks', WORDS.pastPurchases).lazy(() => screenFile(() => import('../areas/staff/retail/restocks')).then((m) => m.Route));
// One purchase, opened from a supplier's deliveries (issue #820).
const retailPurchaseRoute = retailScreen('/restocks/$purchaseId', 'Purchase').lazy(() => screenFile(() => import('../areas/staff/retail/restocks')).then((m) => m.PurchaseRoute));
const retailUsageRoute = retailScreen('/usage', 'Usage and damage').lazy(() => screenFile(() => import('../areas/staff/retail/usage')).then((m) => m.Route));
// Issue #798: `branch`, `from`, `to` and `kind` (used or damaged) open the records behind a count on Stock health.
const retailUsageHistoryRoute = retailScreen('/usage-history', 'Past usage and damage', textParams('branch', 'from', 'to', 'kind')).lazy(() => screenFile(() => import('../areas/staff/retail/usage-history')).then((m) => m.Route));
const retailStockRoute = retailScreen('/stock', 'My stock', textParams('item', 'branch')).lazy(() => screenFile(() => import('../areas/staff/retail/stock')).then((m) => m.Route));
// Issue #1384: quantity, buying price and selling price of every item, and a search over them.
const retailPricesAndStockRoute = retailScreen('/prices-and-stock', 'Prices and stock').lazy(() => screenFile(() => import('../areas/staff/retail/prices-and-stock')).then((m) => m.Route));
// The item page (issue #813): one item's stock in each shop and every movement of it with the balance after each.
const retailItemPageRoute = retailScreen('/items/$productId', 'Item', textParams('branch')).lazy(() => screenFile(() => import('../areas/staff/retail/item-page')).then((m) => m.Route));
// Quick add (issue #632): `name` is what Sell's search typed before it found nothing, so the form starts with it.
const retailQuickAddRoute = retailScreen('/quick-add', 'Quick add', textParams('name')).lazy(() => screenFile(() => import('../areas/staff/retail/quick-add')).then((m) => m.Route));
// Count it now (issue #700): `item` is the item just added, put on the sheet ready to type, and `from` the screen it came from.
const retailStocktakeRoute = retailScreen('/stocktake', WORDS.countStock, textParams('item', 'from', 'finish')).lazy(() => screenFile(() => import('../areas/staff/retail/stocktake')).then((m) => m.Route));
// Prices to check (issue #1145, ADR-171): `delivery` is the purchase or goods receipt whose note opened it, keeping the list to what that delivery made too low.
const retailPricesToCheckRoute = retailScreen('/prices-to-check', 'Prices to check', textParams('delivery')).lazy(() => screenFile(() => import('../areas/staff/retail/prices-to-check')).then((m) => m.Route));
const retailTransferRoute = retailScreen('/transfer', 'Move stock').lazy(() => screenFile(() => import('../areas/staff/retail/transfer')).then((m) => m.Route));
const retailTransfersRoute = retailScreen('/transfers', 'Stock moves').lazy(() => screenFile(() => import('../areas/staff/retail/transfers')).then((m) => m.Route));
const retailStockByLocationRoute = retailScreen('/stock-by-location', 'Stores and shops').lazy(() => screenFile(() => import('../areas/staff/retail/stock-by-location')).then((m) => m.Route));
const retailInTransitRoute = retailScreen('/in-transit', 'On the way').lazy(() => screenFile(() => import('../areas/staff/retail/in-transit')).then((m) => m.Route));
// Issue #1889: Stock value is the By item view of What my stock is worth; its old address leads there with its search.
const retailValuationRoute = movedTo('/valuation', '/staff/retail/evaluation/items');
const retailEvaluationItemsRoute = retailScreen('/evaluation/items', 'What my stock is worth').lazy(() => screenFile(() => import('../areas/staff/retail/profit')).then((m) => m.ValuationRoute));
const retailProfitRoute = retailScreen('/profit', 'Daily profit').lazy(() => screenFile(() => import('../areas/staff/retail/profit')).then((m) => m.Route));
const retailEveningReportRoute = retailScreen('/evening-report', 'Evening report').lazy(() => screenFile(() => import('../areas/staff/retail/evening-report')).then((m) => m.Route));
const retailSalesAnalysisRoute = retailScreen('/sales-analysis', 'Sales analysis').lazy(() => screenFile(() => import('../areas/staff/retail/sales-analysis')).then((m) => m.Route));
const retailMarginsRoute = retailScreen('/margins', 'Margins').lazy(() => screenFile(() => import('../areas/staff/retail/margins')).then((m) => m.Route));
const retailStockHealthRoute = retailScreen('/stock-health', 'Stock health').lazy(() => screenFile(() => import('../areas/staff/retail/stock-health')).then((m) => m.Route));
// Issue #1889: Credit control is the By how late view of Customers who owe; its old address leads there with its search.
const retailCreditControlRoute = movedTo('/credit-control', '/staff/retail/credit-sales/late');
const retailCreditLateRoute = retailScreen('/credit-sales/late', WORDS.customersWhoOwe).lazy(() => screenFile(() => import('../areas/staff/retail/credit-control')).then((m) => m.Route));
// Issue #1151 (ADR-179): who to chase for credit; no menu row, reached from Credit control and from search.
const retailCreditCollectorRoute = retailScreen('/credit-collector', 'Collect credit').lazy(() => screenFile(() => import('../areas/staff/retail/credit-collector')).then((m) => m.Route));
const retailEvaluationRoute = retailScreen('/evaluation', 'What my stock is worth').lazy(() => screenFile(() => import('../areas/staff/retail/evaluation')).then((m) => m.Route));
const retailControlsRoute = retailScreen('/controls', 'Controls').lazy(() => screenFile(() => import('../areas/staff/retail/controls')).then((m) => m.Route));
const retailCatalogueRoute = retailScreen('/catalogue', 'Items and categories').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue')).then((m) => m.Route));
// Issue #798: `category` opens the items of one category, so a category name elsewhere links to them; `unit` (issue #863) the
// items of one unit, from a unit row on Units.
// Issue #1080: `packs=yes` is the menu's Cartons and boxes, whose list says how a pack is added.
const retailProductsRoute = retailScreen('/catalogue/products', 'Items', textParams('category', 'unit', 'price', 'packs')).lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-products')).then((m) => m.ProductsRoute));
// Items with sizes and colours (issue #384): under Items, so the trail reads Catalogue, Items, then the item.
const retailSizesNewRoute = retailScreen('/catalogue/products/sizes/new', 'Add an item with sizes and colours').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-variants')).then((m) => m.NewFamilyRoute));
const retailSizesJoinRoute = retailScreen('/catalogue/products/sizes/join', 'Put items together as sizes of one item').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-variants')).then((m) => m.JoinRoute));
const retailSizesRoute = retailScreen('/catalogue/products/sizes/$familyId', 'Sizes and colours').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-family')).then((m) => m.FamilyRoute));
const retailCategoriesRoute = retailScreen('/catalogue/categories', 'Categories').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-lists')).then((m) => m.CategoriesRoute));
// One category with its items and Add an item there (issue #493): under Categories, so the trail reads Catalogue, Categories, then the category.
const retailTidyNamesRoute = retailScreen('/catalogue/tidy-names', 'Tidy my names').lazy(() => screenFile(() => import('../areas/staff/retail/tidy-names')).then((m) => m.Route));
const retailCategoryRoute = retailScreen('/catalogue/categories/$categoryId', 'Category').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-category')).then((m) => m.CategoryRoute));
const retailUnitsRoute = retailScreen('/catalogue/units', 'Units').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-lists')).then((m) => m.UnitsRoute));
const retailSuppliersRoute = retailScreen('/catalogue/suppliers', 'Suppliers').lazy(() => screenFile(() => import('../areas/staff/retail/suppliers')).then((m) => m.SuppliersRoute));
// One supplier with its details and deliveries (issue #820): under Suppliers, so the trail reads Catalogue, Suppliers, then the name.
const retailSupplierRoute = retailScreen('/catalogue/suppliers/$supplierId', 'Supplier').lazy(() => screenFile(() => import('../areas/staff/retail/suppliers')).then((m) => m.SupplierRoute));
// Set up your shop (issue #625): the starting categories, units and packs of a kind of shop, under Catalogue.
const retailShopSetupRoute = retailScreen('/catalogue/set-up', 'Set up your shop').lazy(() => screenFile(() => import('../areas/staff/retail/shop-setup')).then((m) => m.ShopSetupRoute));
const retailImportRoute = retailScreen('/catalogue/import', 'Import items').lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-import')).then((m) => m.ImportRoute));
// Barcode labels (issue #345): an A4 sheet of labels with the name, the price and the barcode.
const retailLabelsRoute = retailScreen('/catalogue/labels', 'Barcode labels').lazy(() => screenFile(() => import('../areas/staff/retail/labels')).then((m) => m.LabelsRoute));
const retailBuyersRoute = createRoute({ getParentRoute: () => staffRetailRoute, path: '/catalogue/buyers', staticData: { crumb: 'All customers', under: '/staff/retail' } }).lazy(() => screenFile(() => import('../areas/staff/retail/catalogue-people')).then((m) => m.BuyersRoute));
const retailBankingRoute = retailScreen('/banking', 'Banking').lazy(() => screenFile(() => import('../areas/staff/retail/banking')).then((m) => m.Route));
const retailBankingReportRoute = retailScreen('/banking-report', 'Banking report').lazy(() => screenFile(() => import('../areas/staff/retail/banking')).then((m) => m.ReportRoute));
const retailExpensesRoute = retailScreen('/expenses', 'Expenses', textParams('day', 'branch')).lazy(() => screenFile(() => import('../areas/staff/retail/expenses')).then((m) => m.Route));
// Issue #1142 (ADR-169): each cash book entry form on its own page under its list in the trail, reached by the list's floating +;
// for an expense `edit`, `branch` and `day` open it on one expense to change (Edit on a record card).
// `earlier`: the last day whose cash is not all banked, from Close the day, so the form starts from that cash (issue #1511).
const retailAddBankingRoute = retailScreen('/banking/new', 'Add banking', textParams('earlier')).lazy(() => screenFile(() => import('../areas/staff/retail/banking')).then((m) => m.AddRoute));
const retailAddSavingsRoute = retailScreen('/savings/new', 'Add savings').lazy(() => screenFile(() => import('../areas/staff/retail/savings')).then((m) => m.AddRoute));
const retailAddWithdrawalRoute = retailScreen('/withdrawals/new', 'Add withdrawal').lazy(() => screenFile(() => import('../areas/staff/retail/withdrawals')).then((m) => m.AddRoute));
const retailRecordExpenseRoute = retailScreen('/expenses/new', 'Add expense', textParams('edit', 'branch', 'day')).lazy(() => screenFile(() => import('../areas/staff/retail/expenses')).then((m) => m.RecordRoute));
const retailExpensesReportRoute = retailScreen('/expenses-report', 'Expenses report').lazy(() => screenFile(() => import('../areas/staff/retail/expenses')).then((m) => m.ReportRoute));
const retailExpenseListsRoute = retailScreen('/expense-lists', 'Expense lists').lazy(() => screenFile(() => import('../areas/staff/retail/expense-lists')).then((m) => m.Route));
const retailWithdrawalsRoute = retailScreen('/withdrawals', 'Cash withdrawals').lazy(() => screenFile(() => import('../areas/staff/retail/withdrawals')).then((m) => m.Route));
// Review of #1143: New advance and Repay an advance on their own pages under Advances; `advance` starts Repay on one advance.
const retailAddAdvanceRoute = retailScreen('/advances/new', 'New advance').lazy(() => screenFile(() => import('../areas/staff/retail/advances')).then((m) => m.AddRoute));
const retailRepayAdvanceRoute = retailScreen('/advances/repay', 'Repay an advance', textParams('advance')).lazy(() => screenFile(() => import('../areas/staff/retail/advances')).then((m) => m.RepayRoute));
const retailAdvancesRoute = retailScreen('/advances', 'Advances').lazy(() => screenFile(() => import('../areas/staff/retail/advances')).then((m) => m.Route));
// `day` opens the summary on that one day, from Savings and Expenses (issue #1007).
const retailCashSummaryRoute = retailScreen('/cash-summary', 'Cash book', textParams('day')).lazy(() => screenFile(() => import('../areas/staff/retail/cash-summary')).then((m) => m.Route));
// Issue #1511 (ADR-236): what is left to do before the shop closes.
const retailCloseDayRoute = retailScreen('/close-day', 'Close the day').lazy(() => screenFile(() => import('../areas/staff/retail/close-day')).then((m) => m.Route));
// Issue #1147 (ADR-175): a pasted mobile money statement matched to the shop's sales.
const retailMomoMatchRoute = retailScreen('/cash-summary/momo', 'Check mobile money').lazy(() => screenFile(() => import('../areas/staff/retail/momo-match')).then((m) => m.Route));
// Issue #1146 (ADR-172): why a day's cash looks wrong, opened by the small Why? of a cash summary day or a banking.
const retailCashWhyRoute = retailScreen('/cash-summary/why', 'Why the cash looks wrong', textParams('branch', 'day')).lazy(() => screenFile(() => import('../areas/staff/retail/cash-why')).then((m) => m.Route));
const retailSavingsRoute = retailScreen('/savings', 'Shop savings').lazy(() => screenFile(() => import('../areas/staff/retail/savings')).then((m) => m.Route));
const retailSettingsRoute = retailScreen('/settings', 'Retail settings').lazy(() => screenFile(() => import('../areas/staff/retail/settings')).then((m) => m.Route));
const retailBranchRolesRoute = retailScreen('/branch-roles', 'Branch roles').lazy(() => screenFile(() => import('../areas/staff/retail/branch-roles')).then((m) => m.Route));
const retailPriceListsRoute = retailScreen('/price-lists', 'Price lists').lazy(() => screenFile(() => import('../areas/staff/retail/price-lists')).then((m) => m.Route));
const retailCustomerGroupsRoute = retailScreen('/customer-groups', 'Customer groups').lazy(() => screenFile(() => import('../areas/staff/retail/customer-groups')).then((m) => m.Route));
const retailAccountsRoute = retailScreen('/accounts', 'Customer accounts').lazy(() => screenFile(() => import('../areas/staff/retail/accounts')).then((m) => m.Route));
const retailCustomerAgeingRoute = retailScreen('/customer-ageing', 'Customer ageing').lazy(() => screenFile(() => import('../areas/staff/retail/customer-ageing')).then((m) => m.Route));
const retailDocumentsRoute = retailScreen('/documents', 'Invoices and delivery notes').lazy(() => screenFile(() => import('../areas/staff/retail/documents')).then((m) => m.Route));
const retailQuotationsRoute = retailScreen('/quotations', 'Quotations').lazy(() => screenFile(() => import('../areas/staff/retail/quotations')).then((m) => m.Route));
const retailReturnsRoute = retailScreen('/returns', 'Customer returns').lazy(() => screenFile(() => import('../areas/staff/retail/returns')).then((m) => m.Route));
// Issue #1287: `line` is the sale line a Return goods button on a line was pressed for; the form opens with it first.
const retailReturnNewRoute = retailScreen('/returns/new/$saleId', 'Take goods back', textParams('line')).lazy(() => screenFile(() => import('../areas/staff/retail/return-new')).then((m) => m.Route));
const retailReturnRoute = retailScreen('/returns/$returnId', 'Credit note').lazy(() => screenFile(() => import('../areas/staff/retail/credit-note')).then((m) => m.Route));
const retailAccountRoute = retailScreen('/accounts/$customerId', 'Customer account').lazy(() => screenFile(() => import('../areas/staff/retail/account')).then((m) => m.Route));
// Optional purchasing (ADR-033, issue #198): each route is lazy-loaded and shown only while the purchasing capability is on.
const retailPurchaseOrdersRoute = retailScreen('/purchase-orders', 'Purchase orders').lazy(() => screenFile(() => import('../areas/staff/retail/purchase-orders')).then((m) => m.Route));
const retailReorderRoute = retailScreen('/reorder', 'Running out').lazy(() => screenFile(() => import('../areas/staff/retail/reorder')).then((m) => m.Route));
// Issue #1150: a supplier's delivery days on their own small page, under Running out, so the report holds no form.
// The review of #1173: every supplier's delivery days, reached from the top of Running out.
const retailReorderLeadDaysListRoute = retailScreen('/reorder/suppliers', 'Delivery days of your suppliers').lazy(() => screenFile(() => import('../areas/staff/retail/reorder')).then((m) => m.LeadDaysListRoute));
const retailReorderLeadDaysRoute = retailScreen('/reorder/suppliers/$supplierId', 'Delivery days').lazy(() => screenFile(() => import('../areas/staff/retail/reorder')).then((m) => m.LeadDaysRoute));
const retailPurchaseOrderNewRoute = retailScreen('/purchase-orders/new', 'New purchase order').lazy(() => screenFile(() => import('../areas/staff/retail/purchase-order-form')).then((m) => m.NewRoute));
const retailPurchaseOrderRoute = retailScreen('/purchase-orders/$orderId', 'Purchase order').lazy(() => screenFile(() => import('../areas/staff/retail/purchase-order')).then((m) => m.Route));
const retailPurchaseOrderEditRoute = retailScreen('/purchase-orders/$orderId/edit', 'Change purchase order').lazy(() => screenFile(() => import('../areas/staff/retail/purchase-order-form')).then((m) => m.EditRoute));
const retailPurchaseOrderReceiveRoute = retailScreen('/purchase-orders/$orderId/receive', 'Receive goods').lazy(() => screenFile(() => import('../areas/staff/retail/goods-receive')).then((m) => m.OrderReceiveRoute));
const retailGoodsReceivedRoute = retailScreen('/goods-received', 'Goods received').lazy(() => screenFile(() => import('../areas/staff/retail/goods-received')).then((m) => m.Route));
const retailGoodsReceivedNewRoute = retailScreen('/goods-received/new', 'Receive goods without an order').lazy(() => screenFile(() => import('../areas/staff/retail/goods-receive')).then((m) => m.BlindRoute));
const retailGoodsReceiptRoute = retailScreen('/goods-received/$receiptId', 'Delivery').lazy(() => screenFile(() => import('../areas/staff/retail/goods-received')).then((m) => m.DetailRoute));
const retailSupplierBillsRoute = retailScreen('/supplier-bills', 'Supplier invoices').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-bills')).then((m) => m.Route));
const retailSupplierBillNewRoute = retailScreen('/supplier-bills/new', 'New supplier invoice').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-bill-new')).then((m) => m.Route));
const retailSupplierBillRoute = retailScreen('/supplier-bills/$billId', 'Supplier invoice').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-bills')).then((m) => m.DetailRoute));
const retailSupplierPaymentsRoute = retailScreen('/supplier-payments', 'Supplier payments').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-payments')).then((m) => m.Route));
const retailSupplierPaymentNewRoute = retailScreen('/supplier-payments/new', WORDS.payASupplier, textParams('supplier')).lazy(() => screenFile(() => import('../areas/staff/retail/supplier-payment-new')).then((m) => m.Route));
const retailSupplierPaymentRoute = retailScreen('/supplier-payments/$paymentId', 'Supplier payment').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-payments')).then((m) => m.DetailRoute));
const retailSupplierPayablesRoute = retailScreen('/supplier-payables', WORDS.whatIOweSuppliers).lazy(() => screenFile(() => import('../areas/staff/retail/supplier-payables')).then((m) => m.Route));
const retailSupplierStatementRoute = retailScreen('/suppliers/$supplierId/statement', WORDS.supplierStatement).lazy(() => screenFile(() => import('../areas/staff/retail/supplier-statement')).then((m) => m.Route));
// Landed costs and supplier credit notes (issue #199), also shown only while the purchasing capability is on.
const retailLandedCostsRoute = retailScreen('/landed-costs', 'Landed costs').lazy(() => screenFile(() => import('../areas/staff/retail/landed-costs')).then((m) => m.Route));
const retailLandedCostNewRoute = retailScreen('/landed-costs/new', 'New landed cost').lazy(() => screenFile(() => import('../areas/staff/retail/landed-cost-new')).then((m) => m.Route));
const retailLandedCostRoute = retailScreen('/landed-costs/$landedCostId', 'Landed cost').lazy(() => screenFile(() => import('../areas/staff/retail/landed-costs')).then((m) => m.DetailRoute));
const retailSupplierCreditsRoute = retailScreen('/supplier-credits', 'Supplier credit notes').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-credits')).then((m) => m.Route));
const retailSupplierCreditNewRoute = retailScreen('/supplier-credits/new', 'New supplier credit note', textParams('bill')).lazy(() => screenFile(() => import('../areas/staff/retail/supplier-credit-new')).then((m) => m.Route));
const retailSupplierCreditRoute = retailScreen('/supplier-credits/$creditId', 'Supplier credit note').lazy(() => screenFile(() => import('../areas/staff/retail/supplier-credits')).then((m) => m.DetailRoute));

// The living style page (#106): every component and illustration, for development builds and the
// platform host only (the page itself checks); a chunk of its own, so no tenant downloads it.
const styleRoute = createRoute({ getParentRoute: () => rootRoute, path: '/style' }).lazy(() =>
  screenFile(() => import('../areas/style/route')).then((m) => m.Route),
);

const staffLendingRoute = createRoute({ getParentRoute: () => staffRoute, path: '/lending', component: Outlet, staticData: { crumb: 'Lending' } });
const lendingLoansRoute = createRoute({ getParentRoute: () => staffLendingRoute, path: '/', staticData: { crumb: 'Loans' } }).lazy(() =>
  screenFile(() => import('../areas/staff/lending/loans')).then((m) => m.Route),
);
const staffInsightsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/insights', staticData: { crumb: 'Insights' } }).lazy(() =>
  screenFile(() => import('../areas/staff/insights/page')).then((m) => m.Route),
);
// The AI assistant's settings (extras slice C3, issue #226).
const staffAssistantRoute = createRoute({ getParentRoute: () => staffRoute, path: '/assistant', staticData: { crumb: 'AI assistant' } }).lazy(() =>
  screenFile(() => import('../areas/staff/assistant/page')).then((m) => m.Route),
);
// Receive payments: the business's own Pesapal account (extras slice A7, issue #233).
const staffPaymentsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/payments', staticData: { crumb: 'Receive payments' } }).lazy(() =>
  screenFile(() => import('../areas/staff/payments/page')).then((m) => m.Route),
);
// Unallocated payments: money the provider confirmed that a loan or account would not take (extras slice A5, issue #224).
const staffUnallocatedRoute = createRoute({ getParentRoute: () => staffRoute, path: '/payments/unallocated', staticData: { crumb: 'Unallocated payments' } }).lazy(() =>
  screenFile(() => import('../areas/staff/payments/unallocated')).then((m) => m.Route),
);
// Payment reconciliation and the statement upload (extras slice A5 part 2, issue #224, task #317).
const staffReconciliationRoute = createRoute({ getParentRoute: () => staffRoute, path: '/payments/reconciliation', staticData: { crumb: 'Payment reconciliation' } }).lazy(() =>
  screenFile(() => import('../areas/staff/payments/reconciliation')).then((m) => m.Route),
);

// Notifications and app: install BMS and turn notifications on for this device (ADR-050).
const staffNotificationsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/notifications', staticData: { crumb: 'Notifications' } }).lazy(() =>
  screenFile(() => import('../areas/staff/notifications/page')).then((m) => m.Route),
);
// Feedback (issue #447, ADR-065): any member of staff sends an idea, a problem or a question to the BMS team.
// `ask` is what a person searched for on How do I...? before tapping Ask us (issue #598): the form starts as a question with it typed.
const staffFeedbackRoute = createRoute({
  getParentRoute: () => staffRoute,
  path: '/feedback',
  staticData: { crumb: 'Feedback' },
  validateSearch: (s: Record<string, unknown>): { ask?: string } => ({ ask: typeof s.ask === 'string' ? s.ask : undefined }),
}).lazy(() => screenFile(() => import('../areas/staff/feedback/page')).then((m) => m.Route));
// What changed for this person in the last weeks (issue #1623, ADR-244).
const staffWhatsNewRoute = createRoute({ getParentRoute: () => staffRoute, path: '/whats-new', staticData: { crumb: 'What is new' } }).lazy(() =>
  screenFile(() => import('../areas/staff/whats-new')).then((m) => m.Route),
);
// How do I...? (issue #598, ADR-095): the help articles, grouped by job and searchable, and one article with its pictures.
const staffHelpRoute = createRoute({ getParentRoute: () => staffRoute, path: '/help', staticData: { crumb: 'How do I...?' } }).lazy(() =>
  screenFile(() => import('../areas/staff/help/page')).then((m) => m.Route),
);
const staffHelpArticleRoute = createRoute({ getParentRoute: () => staffRoute, path: '/help/$articleId', staticData: { crumb: 'Answer' } }).lazy(() =>
  screenFile(() => import('../areas/staff/help/page')).then((m) => m.ArticleRoute),
);

// Staff users: who works in the business, invite and roles (issue #319).
const staffUsersRoute = createRoute({ getParentRoute: () => staffRoute, path: '/users', staticData: { crumb: 'Staff' } }).lazy(() =>
  screenFile(() => import('../areas/staff/users/page')).then((m) => m.Route),
);
const staffUserInviteRoute = createRoute({ getParentRoute: () => staffRoute, path: '/users/new', staticData: { crumb: 'Invite someone' } }).lazy(() =>
  screenFile(() => import('../areas/staff/users/invite')).then((m) => m.Route),
);
const staffReportsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/reports', staticData: { crumb: 'Reports' } }).lazy(() =>
  screenFile(() => import('../areas/staff/reports/page')).then((m) => m.Route),
);
// Tenant SMS settings, wording and opt-outs (extras slice B3, issue #218): one heading, a small menu, three pages.
const staffSmsRoute = createRoute({ getParentRoute: () => staffRoute, path: '/sms', staticData: { crumb: 'Text messages' } }).lazy(() =>
  screenFile(() => import('../areas/staff/sms/layout')).then((m) => m.Route),
);
const smsSettingsRoute = createRoute({ getParentRoute: () => staffSmsRoute, path: '/', staticData: { crumb: 'Text messages' } }).lazy(() =>
  screenFile(() => import('../areas/staff/sms/settings')).then((m) => m.Route),
);
const smsWordingRoute = createRoute({ getParentRoute: () => staffSmsRoute, path: '/wording', staticData: { crumb: 'Wording' } }).lazy(() =>
  screenFile(() => import('../areas/staff/sms/wording')).then((m) => m.Route),
);
const smsOptOutsRoute = createRoute({ getParentRoute: () => staffSmsRoute, path: '/opt-outs', staticData: { crumb: 'No texts to' } }).lazy(() =>
  screenFile(() => import('../areas/staff/sms/opt-outs')).then((m) => m.Route),
);
const lendingLoanRoute = createRoute({ getParentRoute: () => staffLendingRoute, path: '/loans/$loanId', staticData: { crumb: 'Loan' } }).lazy(() =>
  screenFile(() => import('../areas/staff/lending/loan')).then((m) => m.Route),
);
const lendingScreen = <P extends string>(path: P, crumb: string) => createRoute({ getParentRoute: () => staffLendingRoute, path, staticData: { crumb } });
const applicationNewRoute = createRoute({
  getParentRoute: () => staffLendingRoute,
  path: '/applications/new',
  staticData: { crumb: 'New loan application' },
  // The member to start from and the customer's request it answers (issue #1823), as ids (never a phone or an ID number).
  validateSearch: (s: Record<string, unknown>): { memberId?: string; requestId?: string } => ({
    memberId: typeof s.memberId === 'string' ? s.memberId : undefined,
    requestId: typeof s.requestId === 'string' ? s.requestId : undefined,
  }),
}).lazy(() => screenFile(() => import('../areas/staff/lending/application-form')).then((m) => m.NewRoute));
const applicationEditRoute = lendingScreen('/loans/$loanId/edit', 'Change the application').lazy(() => screenFile(() => import('../areas/staff/lending/application-form')).then((m) => m.EditRoute));
const appraiseRoute = lendingScreen('/loans/$loanId/appraise', 'Appraise').lazy(() => screenFile(() => import('../areas/staff/lending/appraise')).then((m) => m.Route));
const decideRoute = lendingScreen('/loans/$loanId/decide', 'Decision').lazy(() => screenFile(() => import('../areas/staff/lending/decide')).then((m) => m.Route));
const savingsRoute = lendingScreen('/savings', 'Savings').lazy(() => screenFile(() => import('../areas/staff/lending/savings')).then((m) => m.Route));
const savingsProductsRoute = lendingScreen('/savings/products', 'Savings products').lazy(() => screenFile(() => import('../areas/staff/lending/savings-products')).then((m) => m.Route));
const savingsAccountRoute = lendingScreen('/savings/accounts/$accountId', 'Savings account').lazy(() => screenFile(() => import('../areas/staff/lending/savings-account')).then((m) => m.Route));
const savingsStatementRoute = lendingScreen('/savings/accounts/$accountId/statement', 'Statement').lazy(() =>
  screenFile(() => import('../areas/staff/lending/savings-statement')).then((m) => m.Route),
);
const memberSavingsRoute = lendingScreen('/members/$memberId/savings', 'Member savings').lazy(() => screenFile(() => import('../areas/staff/lending/member-savings')).then((m) => m.Route));
// Members, next of kin, KYC documents and the collateral register (issue #280).
// How my lending is doing (issue #1256, ADR-199): the portfolio cards, the income drill, the statement and Explain this.
const lendingPerformanceRoute = lendingScreen('/performance', 'How my lending is doing').lazy(() =>
  screenFile(() => import('../areas/staff/lending/performance')).then((m) => m.Route),
);
// Issue #1355 (ADR-175): a pasted mobile money statement matched to the lender's loan repayments and savings deposits.
const lendingMomoMatchRoute = lendingScreen('/momo', 'Check mobile money').lazy(() => screenFile(() => import('../areas/staff/lending/momo-match')).then((m) => m.Route));
const existingLoansRoute = lendingScreen('/existing-loans', 'Existing loans').lazy(() => screenFile(() => import('../areas/staff/lending/existing-loans')).then((m) => m.Route));
const existingLoansImportRoute = lendingScreen('/existing-loans/import', 'Import existing loans').lazy(() =>
  screenFile(() => import('../areas/staff/lending/existing-loans-import')).then((m) => m.Route),
);
// What customers asked for on the page the business shares (issue #1823, ADR-256).
const loanRequestsRoute = lendingScreen('/requests', 'Loan requests').lazy(() => screenFile(() => import('../areas/staff/lending/loan-requests')).then((m) => m.Route));
const loanRequestRoute = lendingScreen('/requests/$requestId', 'Loan request').lazy(() => screenFile(() => import('../areas/staff/lending/loan-request')).then((m) => m.Route));
const membersRoute = lendingScreen('/members', 'Members').lazy(() => screenFile(() => import('../areas/staff/lending/members')).then((m) => m.Route));
const memberNewRoute = createRoute({
  getParentRoute: () => staffLendingRoute,
  path: '/members/new',
  staticData: { crumb: 'Add a member' },
  // The customer's request the person comes from, as an id (issue #1823).
  validateSearch: (s: Record<string, unknown>): { requestId?: string } => ({ requestId: typeof s.requestId === 'string' ? s.requestId : undefined }),
}).lazy(() => screenFile(() => import('../areas/staff/lending/member-form')).then((m) => m.NewRoute));
const lendingMemberRoute = lendingScreen('/members/$memberId', 'Member').lazy(() => screenFile(() => import('../areas/staff/lending/member-page')).then((m) => m.Route));
const memberEditRoute = lendingScreen('/members/$memberId/edit', 'Change member details').lazy(() => screenFile(() => import('../areas/staff/lending/member-form')).then((m) => m.EditRoute));
const collateralRoute = lendingScreen('/collateral', 'Collateral').lazy(() => screenFile(() => import('../areas/staff/lending/collateral')).then((m) => m.Route));
const collateralNewRoute = createRoute({
  getParentRoute: () => staffLendingRoute,
  path: '/collateral/new',
  staticData: { crumb: 'Register collateral' },
  // The member to start from, as an id (never a phone or an ID number).
  validateSearch: (s: Record<string, unknown>): { memberId?: string } => ({ memberId: typeof s.memberId === 'string' ? s.memberId : undefined }),
}).lazy(() => screenFile(() => import('../areas/staff/lending/collateral-form')).then((m) => m.NewRoute));
const collateralItemRoute = lendingScreen('/collateral/$collateralId', 'Item').lazy(() => screenFile(() => import('../areas/staff/lending/collateral-page')).then((m) => m.Route));
const collateralEditRoute = lendingScreen('/collateral/$collateralId/edit', 'Change collateral').lazy(() => screenFile(() => import('../areas/staff/lending/collateral-form')).then((m) => m.EditRoute));
const investmentsRoute = lendingScreen('/investments', 'Investments').lazy(() => screenFile(() => import('../areas/staff/lending/investments')).then((m) => m.Route));
const investmentNewRoute = lendingScreen('/investments/new', 'New investment').lazy(() => screenFile(() => import('../areas/staff/lending/investment-new')).then((m) => m.Route));
const investmentMaturitiesRoute = lendingScreen('/investments/maturities', 'Maturities').lazy(() => screenFile(() => import('../areas/staff/lending/maturities')).then((m) => m.Route));
const investmentProductsRoute = lendingScreen('/investments/products', 'Investment products').lazy(() => screenFile(() => import('../areas/staff/lending/investment-products')).then((m) => m.Route));
const memberInvestmentsRoute = lendingScreen('/investments/member/$memberId', 'Member investments').lazy(() => screenFile(() => import('../areas/staff/lending/investments')).then((m) => m.MemberRoute));
const memberInvestmentNewRoute = lendingScreen('/investments/member/$memberId/new', 'New investment').lazy(() => screenFile(() => import('../areas/staff/lending/investment-new')).then((m) => m.MemberRoute));
const investmentRoute = lendingScreen('/investments/$investmentId', 'Investment').lazy(() => screenFile(() => import('../areas/staff/lending/investment')).then((m) => m.Route));
const investmentCertificateRoute = lendingScreen('/investments/$investmentId/certificate', 'Certificate').lazy(() =>
  screenFile(() => import('../areas/staff/lending/investment-certificate')).then((m) => m.Route),
);

const signUpRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-up' }).lazy(() =>
  screenFile(() => import('../areas/onboarding/sign-up')).then((m) => m.Route),
);
// Staff of a business find their own sign-in page from the platform home (issue #383).
const findSignInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/find-sign-in' }).lazy(() =>
  screenFile(() => import('../areas/onboarding/find-sign-in')).then((m) => m.Route),
);
// A customer of a lender asks for a loan from the link the business shares (issue #1823, ADR-256).
const askForALoanRoute = createRoute({ getParentRoute: () => rootRoute, path: '/ask-for-a-loan' }).lazy(() =>
  screenFile(() => import('../areas/public/ask-for-a-loan')).then((m) => m.Route),
);
// Where a short link lands when no shop uses it (issue #708, ADR-108).
const linkNotFoundRoute = createRoute({ getParentRoute: () => rootRoute, path: '/link-not-found' }).lazy(() =>
  screenFile(() => import('../areas/onboarding/link-not-found')).then((m) => m.Route),
);
const signUpVerifyRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-up/verify' }).lazy(() =>
  screenFile(() => import('../areas/onboarding/applicant')).then((m) => m.VerifyRoute),
);
const applicationStatusRoute = createRoute({ getParentRoute: () => rootRoute, path: '/application' }).lazy(() =>
  screenFile(() => import('../areas/onboarding/applicant')).then((m) => m.StatusRoute),
);

const operatorSignInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/platform/sign-in' }).lazy(() =>
  screenFile(() => import('../areas/platform/sign-in')).then((m) => m.Route),
);
const operatorSetupRoute = createRoute({ getParentRoute: () => rootRoute, path: '/platform/setup' }).lazy(() =>
  screenFile(() => import('../areas/platform/sign-in')).then((m) => m.SetupRoute),
);
const platformRoute = createRoute({ getParentRoute: () => rootRoute, path: '/platform' }).lazy(() =>
  screenFile(() => import('../areas/platform/route')).then((m) => m.Route),
);
const platformApplicationsRoute = createRoute({ getParentRoute: () => platformRoute, path: '/' }).lazy(() =>
  screenFile(() => import('../areas/platform/applications')).then((m) => m.Route),
);
const platformApplicationRoute = createRoute({
  getParentRoute: () => platformRoute,
  path: '/applications/$applicationId',
}).lazy(() => screenFile(() => import('../areas/platform/application')).then((m) => m.Route));
const platformOutboxRoute = createRoute({ getParentRoute: () => platformRoute, path: '/outbox' }).lazy(() =>
  screenFile(() => import('../areas/platform/outbox')).then((m) => m.Route),
);
// The operator screens of issue #407: every business, one business's page, and the price book.
const platformBusinessesRoute = createRoute({ getParentRoute: () => platformRoute, path: '/businesses' }).lazy(() =>
  screenFile(() => import('../areas/platform/businesses')).then((m) => m.Route),
);
const platformBusinessRoute = createRoute({ getParentRoute: () => platformRoute, path: '/businesses/$tenantId' }).lazy(() =>
  screenFile(() => import('../areas/platform/business')).then((m) => m.Route),
);
const platformPlansRoute = createRoute({ getParentRoute: () => platformRoute, path: '/plans' }).lazy(() =>
  screenFile(() => import('../areas/platform/plans')).then((m) => m.Route),
);
// Businesses due for suspension and the grace period (issue #480, ADR-075).
const platformBillingRoute = createRoute({ getParentRoute: () => platformRoute, path: '/billing' }).lazy(() =>
  screenFile(() => import('../areas/platform/billing')).then((m) => m.Route),
);
// Businesses closing (issue #571, ADR-090): the Owners' requests and the removal after the cooling-off.
const platformClosuresRoute = createRoute({ getParentRoute: () => platformRoute, path: '/closures' }).lazy(() =>
  screenFile(() => import('../areas/platform/closures')).then((m) => m.Route),
);
// Businesses with no owner (issue #571, ADR-062): Set the owner.
const platformNoOwnerRoute = createRoute({ getParentRoute: () => platformRoute, path: '/no-owner' }).lazy(() =>
  screenFile(() => import('../areas/platform/no-owner')).then((m) => m.Route),
);
// Feedback from every business (issue #447, ADR-065).
const platformFeedbackRoute = createRoute({ getParentRoute: () => platformRoute, path: '/feedback' }).lazy(() =>
  screenFile(() => import('../areas/platform/feedback')).then((m) => m.Route),
);
// The questions Ask BMS could not answer from an article, every business together (issue #1242, ADR-189).
const platformHelpGapsRoute = createRoute({ getParentRoute: () => platformRoute, path: '/help-gaps' }).lazy(() =>
  screenFile(() => import('../areas/platform/help-gaps')).then((m) => m.Route),
);
// The import run queue and one run's stop, resume, start, trading override and dump record (issue #141, spec section 11).
const platformImportsRoute = createRoute({ getParentRoute: () => platformRoute, path: '/imports' }).lazy(() =>
  screenFile(() => import('../areas/platform/imports')).then((m) => m.Route),
);
const platformImportRunRoute = createRoute({ getParentRoute: () => platformRoute, path: '/imports/$slug/$runId' }).lazy(() =>
  screenFile(() => import('../areas/platform/import-run')).then((m) => m.Route),
);

const memberRoute = createRoute({ getParentRoute: () => rootRoute, path: '/member' }).lazy(() =>
  screenFile(() => import('../areas/member/route')).then((m) => m.Route),
);

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    signInRoute,
    aboutRoute,
    forgotPasswordRoute,
    resetPasswordRoute,
    acceptInvitationRoute,
    staffRoute.addChildren([staffHomeRoute, staffMoneyRoute, staffMoreRoute, staffKitRoute, staffApprovalsRoute, staffMyRequestsRoute, staffAgencyRoute, staffAgencyLinesRoute, staffAgencyDaysRoute, staffAgencyDayRoute, staffSetupRoute, staffBranchesRoute, staffTwoStepPolicyRoute, staffApprovalRulesRoute, staffBusinessNotificationsRoute, staffBillingRoute, staffCloseRoute, staffReferralsRoute, staffImportsSignOffRoute, staffImportRunsRoute, staffImportRunRoute, staffImportProblemsRoute, staffOwnTwoStepRoute, staffRetailRoute.addChildren([
        retailHomeRoute,
        retailSaleRoute,
        retailCreditSalesRoute,
        retailSalesRoute,
        retailSalePageRoute,
        retailBranchPageRoute,
        retailOrdersRoute,
        retailOrderRoute,
        retailOrdersReportRoute,
        retailRestockRoute,
        retailRestocksRoute,
        retailPurchaseRoute,
        retailUsageRoute,
        retailUsageHistoryRoute,
        retailStockRoute,
        retailPricesAndStockRoute,
        retailItemPageRoute,
        retailStocktakeRoute,
        retailPricesToCheckRoute,
        retailQuickAddRoute,
        retailTransferRoute,
        retailTransfersRoute,
        retailStockByLocationRoute,
        retailInTransitRoute,
        retailValuationRoute,
        retailEvaluationItemsRoute,
        retailProfitRoute,
        retailEveningReportRoute,
        retailSalesAnalysisRoute,
        retailMarginsRoute,
        retailStockHealthRoute,
        retailCreditControlRoute,
        retailCreditLateRoute,
        retailCreditCollectorRoute,
        retailEvaluationRoute,
        retailControlsRoute,
        retailCatalogueRoute,
        retailProductsRoute,
        retailSizesNewRoute,
        retailSizesJoinRoute,
        retailSizesRoute,
        retailCategoriesRoute,
        retailCategoryRoute,
        retailTidyNamesRoute,
        retailUnitsRoute,
        retailSuppliersRoute,
        retailSupplierRoute,
        retailBuyersRoute,
        retailImportRoute,
        retailShopSetupRoute,
        retailLabelsRoute,
        retailSavingsRoute,
        retailCashSummaryRoute,
        retailCloseDayRoute,
        retailCashWhyRoute,
        retailMomoMatchRoute,
        retailAdvancesRoute,
        retailWithdrawalsRoute,
        retailExpensesRoute,
        retailRecordExpenseRoute,
        retailAddBankingRoute,
        retailAddSavingsRoute,
        retailAddWithdrawalRoute,
        retailAddAdvanceRoute,
        retailRepayAdvanceRoute,
        retailExpensesReportRoute,
        retailExpenseListsRoute,
        retailSettingsRoute,
        retailBranchRolesRoute,
        retailPriceListsRoute,
        retailCustomerGroupsRoute,
        retailAccountsRoute,
        retailAccountRoute,
        retailCustomerPaymentRoute,
        retailCustomerAgeingRoute,
        retailDocumentsRoute,
        retailQuotationsRoute,
        retailReturnsRoute,
        retailReturnNewRoute,
        retailReturnRoute,
        retailPurchaseOrdersRoute,
        retailReorderRoute,
        retailReorderLeadDaysListRoute,
        retailReorderLeadDaysRoute,
        retailPurchaseOrderNewRoute,
        retailPurchaseOrderRoute,
        retailPurchaseOrderEditRoute,
        retailPurchaseOrderReceiveRoute,
        retailGoodsReceivedRoute,
        retailGoodsReceivedNewRoute,
        retailGoodsReceiptRoute,
        retailSupplierBillsRoute,
        retailSupplierBillNewRoute,
        retailSupplierBillRoute,
        retailSupplierPaymentsRoute,
        retailSupplierPaymentNewRoute,
        retailSupplierPaymentRoute,
        retailSupplierPayablesRoute,
        retailSupplierStatementRoute,
        retailLandedCostsRoute,
        retailLandedCostNewRoute,
        retailLandedCostRoute,
        retailSupplierCreditsRoute,
        retailSupplierCreditNewRoute,
        retailSupplierCreditRoute,
        retailBankingRoute,
        retailBankingReportRoute,
      ]), staffLendingRoute.addChildren([
        lendingLoansRoute,
        lendingLoanRoute,
        lendingPerformanceRoute,
        lendingMomoMatchRoute,
        applicationNewRoute,
        applicationEditRoute,
        appraiseRoute,
        decideRoute,
        savingsRoute,
        savingsProductsRoute,
        savingsAccountRoute,
        savingsStatementRoute,
        existingLoansRoute,
        existingLoansImportRoute,
        loanRequestsRoute,
        loanRequestRoute,
        membersRoute,
        memberNewRoute,
        lendingMemberRoute,
        memberEditRoute,
        collateralRoute,
        collateralNewRoute,
        collateralItemRoute,
        collateralEditRoute,
        memberSavingsRoute,
        investmentsRoute,
        investmentNewRoute,
        investmentMaturitiesRoute,
        investmentProductsRoute,
        memberInvestmentsRoute,
        memberInvestmentNewRoute,
        investmentRoute,
        investmentCertificateRoute,
      ]), staffInsightsRoute, staffAssistantRoute, staffPaymentsRoute, staffUnallocatedRoute, staffReconciliationRoute, staffUsersRoute, staffUserInviteRoute, staffNotificationsRoute, staffFeedbackRoute, staffWhatsNewRoute, staffHelpRoute, staffHelpArticleRoute, staffReportsRoute, staffSmsRoute.addChildren([smsSettingsRoute, smsWordingRoute, smsOptOutsRoute])]),
    memberRoute,
    styleRoute,
    signUpRoute,
    findSignInRoute,
    askForALoanRoute,
    linkNotFoundRoute,
    signUpVerifyRoute,
    applicationStatusRoute,
    operatorSignInRoute,
    operatorSetupRoute,
    platformRoute.addChildren([
      platformApplicationsRoute,
      platformApplicationRoute,
      platformOutboxRoute,
      platformBusinessesRoute,
      platformBusinessRoute,
      platformPlansRoute,
      platformBillingRoute,
      platformClosuresRoute,
      platformNoOwnerRoute,
      platformFeedbackRoute,
      platformImportsRoute,
      platformHelpGapsRoute,
      platformImportRunRoute,
    ]),
  ]),
  // A phone on the app from before a deploy reloads itself instead of showing the raw error.
  defaultErrorComponent: RouteError,
  // Another record is another page, so no form stays open over it (ADR-239).
  defaultRemountDeps: recordOf,
  // An address with no page (issue #1515): plain words and a way back, inside the staff area under its own bar and menu.
  defaultNotFoundComponent: NotFound,
});

declare module '@tanstack/react-router' {
  // The breadcrumb label of a staff screen (components/breadcrumbs.tsx reads it; no label, no crumb).
  interface StaticDataRouteOption {
    crumb?: string;
    /** The page's home when that is not its parent address: the pages between are left out of the trail (issue #1412). */
    under?: string;
  }
  interface Register {
    router: typeof router;
  }
}
