import type { ReactElement } from 'react';
import type { Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { AddAdvanceScreen, AdvancesScreen, RepayAdvanceScreen } from '../areas/staff/retail/advances';
import { AddBankingScreen, BankingReportScreen, BankingScreen } from '../areas/staff/retail/banking';
import { BranchRoles } from '../areas/staff/retail/branch-roles';
import { businessToday } from '../api/retail';
import { CashSummary } from '../areas/staff/retail/cash-summary';
import { CashWhyScreen } from '../areas/staff/retail/cash-why';
import { CloseDayScreen } from '../areas/staff/retail/close-day';
import { ImportPage } from '../areas/staff/retail/catalogue-import';
import { LabelsPage } from '../areas/staff/retail/labels';
import { CategoriesPage, UnitsPage } from '../areas/staff/retail/catalogue-lists';
import { CategoryPage } from '../areas/staff/retail/catalogue-category';
import { BuyersPage } from '../areas/staff/retail/catalogue-people';
import { SupplierPage, SuppliersPage } from '../areas/staff/retail/suppliers';
import { ProductsPage } from '../areas/staff/retail/catalogue-products';
import { FamilyScreen } from '../areas/staff/retail/catalogue-family';
import { JoinPage, NewFamilyPage } from '../areas/staff/retail/catalogue-variants';
import { CustomerAgeingPage } from '../areas/staff/retail/customer-ageing';
import { CustomerGroups } from '../areas/staff/retail/customer-groups';
import { ExpenseListsScreen } from '../areas/staff/retail/expense-lists';
import { ExpensesReportScreen, ExpensesScreen, RecordExpenseScreen } from '../areas/staff/retail/expenses';
import { MomoMatchScreen } from '../areas/staff/retail/momo-match';
import { AddSavingsScreen, SavingsScreen } from '../areas/staff/retail/savings';
import { ShopSetupPage } from '../areas/staff/retail/shop-setup';
import { TidyNamesPage } from '../areas/staff/retail/tidy-names';
import { AddWithdrawalScreen, WithdrawalsScreen } from '../areas/staff/retail/withdrawals';
import { RETAIL_CASH_TOURS } from './tours-retail-cash';
import { describeTours } from './test-kit';

// One test per tour of the catalogue lists, the cash book and the buyers pages (issue #337): render the screen as the user the
// tour is for and prove every step's data-tour anchor is on it. Fabricated users only.

const ADMIN: Me = { ...mockMe('admin'), module_capabilities: { retail: ['branch_roles', 'price_lists', 'customer_accounts'] } };
// A shop user given the till (ADR-055): records banking, expenses and savings and reads the cash book, but holds none of the
// administrator's permissions.
const SELLER: Me = { ...mockMe('cashier'), full_name: 'Test Seller 02' };
// Takes repayments and reads the cash book, pays out no advances: Repay an advance is a row under the list (re-review of #1143).
const REPAYER: Me = { ...mockMe('admin'), full_name: 'Test Repayer 03', permissions: ['retail.advance.repay', 'retail.cashbook.read'] };

function screen(path: string): ReactElement {
  switch (path) {
    case '/staff/retail/catalogue/products': return <ProductsPage />;
    case '/staff/retail/catalogue/products/sizes/new': return <NewFamilyPage />;
    case '/staff/retail/catalogue/products/sizes/join': return <JoinPage />;
    case '/staff/retail/catalogue/products/sizes/$familyId': return <FamilyScreen familyId="f0000000-0000-4000-8000-000000000001" />;
    case '/staff/retail/catalogue/categories': return <CategoriesPage />;
    case '/staff/retail/catalogue/categories/$categoryId': return <CategoryPage categoryId="00000000-0000-4000-8000-0000000c0001" />;
    case '/staff/retail/catalogue/tidy-names': return <TidyNamesPage />;
    case '/staff/retail/catalogue/units': return <UnitsPage />;
    case '/staff/retail/catalogue/suppliers': return <SuppliersPage />;
    case '/staff/retail/catalogue/suppliers/$supplierId': return <SupplierPage supplierId="s0000000-0000-4000-8000-000000000001" />;
    case '/staff/retail/catalogue/buyers': return <BuyersPage />;
    case '/staff/retail/catalogue/import': return <ImportPage />;
    case '/staff/retail/catalogue/set-up': return <ShopSetupPage />;
    case '/staff/retail/catalogue/labels': return <LabelsPage />;
    case '/staff/retail/banking': return <BankingScreen />;
    case '/staff/retail/banking/new': return <AddBankingScreen />;
    case '/staff/retail/banking-report': return <BankingReportScreen />;
    case '/staff/retail/expenses': return <ExpensesScreen />;
    case '/staff/retail/expenses/new': return <RecordExpenseScreen />;
    case '/staff/retail/expenses-report': return <ExpensesReportScreen />;
    case '/staff/retail/expense-lists': return <ExpenseListsScreen />;
    case '/staff/retail/withdrawals': return <WithdrawalsScreen />;
    case '/staff/retail/withdrawals/new': return <AddWithdrawalScreen />;
    case '/staff/retail/advances': return <AdvancesScreen />;
    case '/staff/retail/advances/new': return <AddAdvanceScreen />;
    case '/staff/retail/advances/repay': return <RepayAdvanceScreen />;
    case '/staff/retail/cash-summary': return <CashSummary />;
    case '/staff/retail/close-day': return <CloseDayScreen />;
    case '/staff/retail/cash-summary/why': return <CashWhyScreen />;
    case '/staff/retail/cash-summary/momo': return <MomoMatchScreen />;
    case '/staff/retail/savings': return <SavingsScreen />;
    case '/staff/retail/savings/new': return <AddSavingsScreen />;
    case '/staff/retail/branch-roles': return <BranchRoles />;
    case '/staff/retail/customer-groups': return <CustomerGroups />;
    case '/staff/retail/customer-ageing': return <CustomerAgeingPage />;
    default: return <></>;
  }
}

describeTours(
  'retail catalogue lists, cash book and buyers',
  RETAIL_CASH_TOURS,
  {
    'page-products': [ADMIN],
    'page-sizes-new': [ADMIN],
    'page-sizes-join': [ADMIN],
    'page-sizes': [ADMIN],
    'page-categories': [ADMIN],
    'page-category': [ADMIN],
    'page-tidy-names': [ADMIN],
    'page-units': [ADMIN],
    'page-suppliers': [ADMIN],
    'page-supplier': [ADMIN],
    'page-buyers': [ADMIN],
    'page-import': [ADMIN],
    'page-shop-setup': [ADMIN],
    'page-labels': [ADMIN],
    'page-banking': [ADMIN, SELLER],
    'page-banking-add': [ADMIN, SELLER],
    'page-banking-report': [ADMIN, SELLER],
    'page-expenses': [ADMIN, SELLER],
    'page-expense-add': [ADMIN, SELLER],
    'page-expenses-report': [ADMIN, SELLER],
    'page-expense-lists': [ADMIN],
    'page-withdrawals': [ADMIN],
    'page-withdrawal-add': [ADMIN],
    'page-advances': [ADMIN, REPAYER],
    'page-advance-add': [ADMIN],
    'page-advance-repay': [ADMIN, REPAYER],
    'page-cash-summary': [ADMIN, SELLER],
    'page-close-day': [ADMIN, SELLER],
    'page-cash-why': [ADMIN],
    'page-momo-match': [ADMIN, SELLER],
    'page-savings': [ADMIN, SELLER],
    'page-savings-add': [ADMIN, SELLER],
    'page-branch-roles': [ADMIN],
    'page-customer-groups': [ADMIN],
    'page-customer-ageing': [ADMIN],
  },
  screen,
  // The setup helper's box shows only while the platform has it on (issue #626); on here, so its tour step has its anchor.
  (client, me) => {
    client.setQueryData(['help', 'setup'], { enabled: true, photos: true });
    // Cash to bank today, so Close the day has its next thing to do (issue #1511).
    client.setQueryData(['retail', 'banking-expected', me.branches?.[0]?.id, businessToday()], { expected_minor: 70_000, banked_so_far_minor: 0 });
  },
);
