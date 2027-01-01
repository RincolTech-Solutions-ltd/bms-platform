import type { Me } from '../api/client';
import type { Tour } from './model';

// Page tours for lending savings and investments, and the remaining staff pages (issue #337): savings, a member's savings,
// the edit screens of members and collateral, investments, and the staff home, approvals, insights, receive payments,
// invite, reports and the SMS screens. Each is a page tour for whoever can open the page; a step that needs more carries its
// own permission. Plain words, short sentences, say what to tap. tours-lending-more.test.tsx renders each page and fails if an
// anchor is missing.

const SAVINGS_READ = 'lending.savings.read';
const SAVINGS_OPEN = 'lending.savings.open';
const SAVINGS_PRODUCTS = 'lending.savings_products.manage';
const SAVINGS_MONEY = ['lending.savings.deposit', 'lending.savings.withdraw'] as const;
const MEMBERS_UPDATE = 'lending.members.update';
const COLLATERAL_MANAGE = 'lending.collateral.manage';
const INVESTMENTS_READ = 'lending.investments.read';
const INVESTMENTS_OPEN = 'lending.investments.open';
const INVESTMENT_PRODUCTS = 'lending.investment_products.manage';
const INVESTMENT_MONEY = ['lending.investments.fund', 'lending.investments.payout'] as const;
const MEMBERS_READ = 'lending.members.read';
const INSIGHTS_READ = 'lending.insights.read';
const APPROVALS_READ = 'core.approvals.read';
const SETTINGS_READ = 'core.settings.read';
const SETTINGS_MANAGE = 'core.settings.manage';
const PAYMENT_ACCOUNT = 'core.payment_account.manage';
const PAYMENTS_READ = 'core.payments.read';
const PAYMENTS_MANAGE = 'core.payments.manage';
const USERS_MANAGE = 'core.users.manage';
const NOTIFICATIONS_READ = 'core.notifications.read';
const TEMPLATES_MANAGE = 'core.notification_templates.manage';
const BRING_IN = 'lending.loans.bring_in';
const PERFORMANCE_READ_REPORTS = 'lending.reports.portfolio';
const REPORT_PERMISSIONS = ['lending.reports.portfolio', 'lending.reports.collections', 'lending.reports.members', 'lending.reports.compliance'];

/** The tenant has the lending module (a /me without a module list counts as having it, as member-permissions.ts reads it). */
const lendingTenant = (me: Me) => { const modules = (me as Me & { modules?: string[] }).modules; return !modules || modules.includes('lending'); };
const held = (me: Me, permission: string) => (me.permissions ?? []).includes(permission);
const heldAny = (me: Me, permissions: readonly string[]) => permissions.some((p) => held(me, p));

export const savingsPage: Tour = {
  id: 'page-lending-savings',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, SAVINGS_READ),
  autoStart: false,
  page: '/staff/lending/savings',
  steps: [
    {
      id: 'search',
      target: 'savings-search',
      module: 'lending',
      title: 'Find an account',
      body: 'Type an account number, a member number, a name or a phone number. The list narrows as you type. Tap an account to open it.',
    },
    {
      id: 'status',
      target: 'savings-status',
      module: 'lending',
      title: 'Active or not',
      body: 'Choose Dormant, Frozen or Closed to see accounts that cannot pay money out right now.',
    },
    {
      id: 'products',
      target: 'savings-nav',
      module: 'lending',
      needs: [SAVINGS_PRODUCTS],
      optional: true,
      title: 'Savings products',
      body: 'Tap Products to set up the kinds of savings account your business offers, and their interest.',
    },
  ],
};

export const savingsProductsPage: Tour = {
  id: 'page-savings-products',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, SAVINGS_READ),
  autoStart: false,
  page: '/staff/lending/savings/products',
  steps: [
    {
      id: 'new',
      target: 'savings-product-new',
      module: 'lending',
      needs: [SAVINGS_PRODUCTS],
      optional: true,
      title: 'Add a product',
      body: 'Tap New product to set the interest, the smallest balance and the fee for taking money out.',
    },
    {
      id: 'list',
      target: 'savings-products-list',
      module: 'lending',
      title: 'Your products',
      body: 'Each product shows its interest and rules. Tap the number of accounts to open the list of all savings accounts.',
    },
  ],
};

export const savingsAccountPage: Tour = {
  id: 'page-savings-account',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, SAVINGS_READ),
  autoStart: false,
  page: '/staff/lending/savings/accounts/$accountId',
  steps: [
    {
      id: 'card',
      target: 'savings-account-card',
      module: 'lending',
      title: 'The account',
      body: 'The balance, what can be paid out now, and the interest earned. Tap the member\'s name to see all their accounts.',
    },
    {
      id: 'actions',
      target: 'savings-account-actions',
      module: 'lending',
      needsAny: [...SAVINGS_MONEY],
      optional: true,
      title: 'Put money in or take it out',
      body: 'Tap Deposit or Withdraw. You see only what your role allows and what the account\'s state allows.',
    },
    {
      id: 'statement',
      target: 'savings-statement-link',
      module: 'lending',
      title: 'Statement',
      body: 'Tap Statement for a printed-style list of every movement between two dates.',
    },
    {
      id: 'transactions',
      target: 'savings-transactions',
      module: 'lending',
      title: 'Every movement',
      body: 'Deposits, withdrawals and interest, newest first, each with the balance after it.',
    },
  ],
};

export const savingsStatementPage: Tour = {
  id: 'page-savings-statement',
  // Version 2: the days are one button beside the title (issue #1507).
  version: 2,
  audience: (me) => lendingTenant(me) && held(me, SAVINGS_READ),
  autoStart: false,
  page: '/staff/lending/savings/accounts/$accountId/statement',
  steps: [
    {
      id: 'range',
      target: 'statement-range',
      module: 'lending',
      title: 'Pick the days',
      body: 'It opens on the last three months. Tap here to choose other days.',
    },
    {
      id: 'back',
      target: 'statement-back',
      module: 'lending',
      title: 'Back to the account',
      body: 'Tap here to return to the account and its actions.',
    },
  ],
};

export const memberSavingsPage: Tour = {
  id: 'page-member-savings',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, SAVINGS_READ),
  autoStart: false,
  page: '/staff/lending/members/$memberId/savings',
  steps: [
    {
      id: 'accounts',
      target: 'member-savings-accounts',
      module: 'lending',
      title: 'Their accounts',
      body: 'Every savings account the member has. Tap one to open it.',
    },
    {
      id: 'open',
      target: 'member-savings-open',
      module: 'lending',
      needs: [SAVINGS_OPEN],
      optional: true,
      title: 'Open another account',
      body: 'Tap here, choose a product and tap Open account. The first deposit is recorded on the new account.',
    },
    {
      id: 'back',
      target: 'member-savings-back',
      module: 'lending',
      title: 'Back to all savings',
      body: 'Tap here to go back to the list of every savings account.',
    },
  ],
};

export const memberEditPage: Tour = {
  id: 'page-member-edit',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, MEMBERS_UPDATE),
  autoStart: false,
  page: '/staff/lending/members/$memberId/edit',
  steps: [
    {
      id: 'who',
      target: 'member-who',
      module: 'lending',
      title: 'Name and phone',
      body: 'Correct the name or the phone number. To move a member to another branch, ask an administrator.',
    },
    {
      id: 'status',
      target: 'member-edit-status',
      module: 'lending',
      title: 'Member status',
      body: 'Choose Not active or Left when a member stops borrowing.',
    },
    {
      id: 'save',
      target: 'member-save',
      module: 'lending',
      title: 'Save',
      body: 'Tap Save changes. Tap Cancel to leave without saving.',
    },
  ],
};

export const collateralEditPage: Tour = {
  id: 'page-collateral-edit',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, COLLATERAL_MANAGE),
  autoStart: false,
  page: '/staff/lending/collateral/$collateralId/edit',
  steps: [
    {
      id: 'item',
      target: 'collateral-item',
      module: 'lending',
      title: 'The item',
      body: 'Correct the description or the title number. The same number cannot be registered twice while the item is held.',
    },
    {
      id: 'owner',
      target: 'collateral-owner',
      module: 'lending',
      title: 'Owner and value',
      body: 'Change who owns it, or your estimate of what it is worth.',
    },
    {
      id: 'save',
      target: 'collateral-save',
      module: 'lending',
      title: 'Save',
      body: 'Tap Save changes. Tap Cancel to go back to the item.',
    },
  ],
};

export const investmentsPage: Tour = {
  id: 'page-investments',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_READ),
  autoStart: false,
  page: '/staff/lending/investments',
  steps: [
    {
      id: 'nav',
      target: 'investments-nav',
      module: 'lending',
      title: 'The investments menu',
      body: 'All investments, what matures soon, a new investment, and the products. The page you are on is underlined.',
    },
    {
      id: 'search',
      target: 'investments-search',
      module: 'lending',
      title: 'Find an investment',
      body: 'Type an account number, a member number, a name or a phone number. Tap an investment to open it.',
    },
    {
      id: 'status',
      target: 'investments-status',
      module: 'lending',
      title: 'Where it stands',
      body: 'Choose Matured to see investments waiting to be paid out, or Paid out for those that are finished.',
    },
  ],
};

export const investmentNewPage: Tour = {
  id: 'page-investment-new',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_OPEN),
  autoStart: false,
  page: '/staff/lending/investments/new',
  steps: [
    {
      id: 'member',
      target: 'investment-member',
      module: 'lending',
      title: 'Who is investing',
      body: 'Type at least two letters of the member\'s name, number or phone, then tap the member.',
    },
    {
      id: 'form',
      module: 'lending',
      title: 'Then the details',
      body: 'Choose the product, type the amount and pick how many months. You see the return before you tap Open the investment.',
    },
  ],
};

export const investmentNewForMemberPage: Tour = {
  id: 'page-investment-new-member',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_OPEN),
  autoStart: false,
  page: '/staff/lending/investments/member/$memberId/new',
  steps: [
    {
      id: 'product',
      target: 'investment-product',
      module: 'lending',
      optional: true,
      title: 'Choose the product',
      body: 'Each product shows its return a year and how often the return is paid.',
    },
    {
      id: 'amount',
      target: 'investment-amount',
      module: 'lending',
      optional: true,
      title: 'Amount and months',
      body: 'Type the amount, then pick the number of months. The return is worked out for you below.',
    },
    {
      id: 'open',
      target: 'investment-open',
      module: 'lending',
      optional: true,
      title: 'Open it',
      body: 'Tap Open the investment. It waits for the money; record the money received on the next screen.',
    },
  ],
};

export const maturitiesPage: Tour = {
  id: 'page-investment-maturities',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_READ),
  autoStart: false,
  page: '/staff/lending/investments/maturities',
  steps: [
    {
      id: 'ladder',
      target: 'maturities-ladder',
      module: 'lending',
      title: 'Cash needed for payouts',
      body: 'What falls due in the next 7, 30 and 90 days, and what has matured and is still waiting. Use it to plan cash. Tap an investment to open it.',
    },
    {
      id: 'metrics',
      target: 'maturities-metrics',
      module: 'lending',
      title: 'This month',
      body: 'The month\'s figures, the largest investors and the shares by product. Tap an investor to see their investments.',
    },
  ],
};

export const investmentProductsPage: Tour = {
  id: 'page-investment-products',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_READ),
  autoStart: false,
  page: '/staff/lending/investments/products',
  steps: [
    {
      id: 'new',
      target: 'investment-product-new',
      module: 'lending',
      needs: [INVESTMENT_PRODUCTS],
      optional: true,
      title: 'Add a product',
      body: 'Tap New product to set the return, the months allowed, the smallest amount and the early withdrawal rule.',
    },
    {
      id: 'list',
      target: 'investment-products-list',
      module: 'lending',
      title: 'Your products',
      body: 'Each product shows its return, its terms and what happens on an early withdrawal.',
    },
  ],
};

export const memberInvestmentsPage: Tour = {
  id: 'page-member-investments',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_READ),
  autoStart: false,
  page: '/staff/lending/investments/member/$memberId',
  steps: [
    {
      id: 'new',
      target: 'member-investments-new',
      module: 'lending',
      needs: [INVESTMENTS_OPEN],
      optional: true,
      title: 'A new investment',
      body: 'Tap here to open an investment for this member. You do not need to look them up again.',
    },
    {
      id: 'list',
      target: 'member-investments-list',
      module: 'lending',
      title: 'Their investments',
      body: 'Every investment the member holds, with what is due. Tap one to open it.',
    },
  ],
};

export const investmentPage: Tour = {
  id: 'page-investment',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_READ),
  autoStart: false,
  page: '/staff/lending/investments/$investmentId',
  steps: [
    {
      id: 'header',
      target: 'investment-header',
      module: 'lending',
      title: 'The investment',
      body: 'Who holds it, the product and the return. Tap the member\'s name to open the member.',
    },
    {
      id: 'actions',
      target: 'investment-actions',
      module: 'lending',
      needsAny: [INVESTMENTS_OPEN, ...INVESTMENT_MONEY],
      optional: true,
      title: 'What you can do',
      body: 'Record the money received, pay the return, pay out, roll over or withdraw early. You see only what your role and the state allow.',
    },
    {
      id: 'balances',
      target: 'investment-balances',
      module: 'lending',
      title: 'Balances',
      body: 'What was invested, the return earned and paid, and the return due now.',
    },
    {
      id: 'certificate',
      target: 'investment-certificate-link',
      module: 'lending',
      optional: true,
      title: 'Certificate',
      body: 'Tap here for the certificate and statement to print for the member.',
    },
    {
      id: 'schedule',
      target: 'investment-schedule',
      module: 'lending',
      title: 'Schedule and statement',
      body: 'Below are the dates the return is earned and paid, then every money movement with the balances after it.',
    },
  ],
};

export const certificatePage: Tour = {
  id: 'page-investment-certificate',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, INVESTMENTS_READ),
  autoStart: false,
  page: '/staff/lending/investments/$investmentId/certificate',
  steps: [
    {
      id: 'print',
      target: 'certificate-print',
      module: 'lending',
      title: 'Print it',
      body: 'Tap Print. The menus are left out of the printout, so it is ready to hand to the member.',
    },
    {
      id: 'card',
      target: 'certificate-card',
      module: 'lending',
      optional: true,
      title: 'The certificate',
      body: 'The amount, the return, the term and the maturity date, as the member agreed them.',
    },
    {
      id: 'back',
      target: 'certificate-back',
      module: 'lending',
      title: 'Back to the investment',
      body: 'Tap here to return to the investment and its actions.',
    },
  ],
};

export const staffHomePage: Tour = {
  id: 'page-staff-home',
  // Version 3 words the menu step for the phone's bottom tabs (issue #539).
  // Version 4 words it for the grouped menu, which a phone opens from the button at the top left (issue #564).
  // Version 5 adds the shop's AI assistant card (issue #422).
  // Version 6 adds a lender's morning brief (issue #1377).
  // Version 7 adds Ask your business, on top (issue #1393).
  // Version 8 says what Home starts with, under the one-row bar of a phone.
  // Version 9: Home opens on today in the shop, with quick buttons and what needs somebody (issue #1511).
  version: 9,
  audience: () => true,
  autoStart: false,
  page: '/staff',
  steps: [
    {
      id: 'header',
      target: 'staff-home-header',
      title: 'Your home page',
      body: 'This is where you land after you sign in. What needs you today comes first.',
    },
    {
      id: 'areas',
      target: 'nav-areas',
      title: 'The menu',
      body: 'Each item in the menu opens one page, grouped under Today, Stock, Money, Lending and Business. You see the pages your role allows. On a phone, tap the menu button at the top left.',
    },
    {
      id: 'sold',
      target: 'home-sold',
      module: 'retail',
      optional: true,
      title: 'Sold today',
      body: 'The first thing you see is what was sold today.',
    },
    {
      id: 'quick',
      target: 'home-quick',
      module: 'retail',
      optional: true,
      title: 'Quick buttons',
      body: 'The jobs you do all day are one tap away: sell, buy stock, write an expense and count stock. You see the ones your role may do.',
    },
    {
      id: 'needs-you',
      target: 'home-needs',
      module: 'retail',
      optional: true,
      title: 'Needs your attention',
      body: 'Late customers, items low on stock, open orders and approvals show here only when there are some. Tap a row to deal with it. Close the day is always the last row for whoever closes the till.',
    },
    {
      // Issue #485: on the Takings card, for whoever sees everybody's money and the cash summary (ADR-076 decision 3).
      id: 'shop-today',
      target: 'home-shop-today',
      module: 'retail',
      needs: ['retail.sale.read', 'retail.sale.all_sellers', 'retail.cashbook.read', 'retail.till.close'],
      optional: true,
      title: 'How the money came in',
      body: 'See the money taken today by cash and by mobile money, the best selling items and what customers owe. Tap the link under a card to open the full page.',
    },
    {
      // Issue #1393: drawn only for a business that is offered it.
      id: 'ask-business',
      target: 'ask-business',
      module: 'lending',
      needs: ['lending.advisor.use', 'lending.insights.read'],
      optional: true,
      title: 'Ask your business',
      body: 'Ask in your own words who is late, what is due or why your income changed. Tap a line of the answer to open the loan or the page it speaks of.',
    },
    {
      // Issue #1377: a lender's morning brief, drawn only while the assistant is on for the business.
      id: 'lending-brief',
      target: 'lending-morning-brief',
      module: 'lending',
      needs: ['lending.advisor.use', 'lending.insights.read'],
      optional: true,
      title: 'Your morning brief',
      body: 'At most three things to look at today, the most important first. Tap the line under each one to open the loan or the list and do it.',
    },
    {
      // Issue #422: the shop's AI assistant card, drawn only while the assistant is on for the business.
      id: 'shop-brief',
      target: 'home-retail-brief',
      module: 'retail',
      needs: ['retail.advisor.use'],
      optional: true,
      title: 'Your morning brief',
      body: 'A short summary of yesterday and the last seven days: sales, best sellers, stock that is low, what buyers owe. It only advises. Tap a figure to open its page.',
    },
    {
      id: 'members',
      target: 'staff-home-search',
      module: 'lending',
      needs: [MEMBERS_READ],
      optional: true,
      title: 'Find a member',
      body: 'Type a name, a member number, a phone number or a national ID number. Tap a name to open the member.',
    },
  ],
};

export const approvalsPage: Tour = {
  id: 'page-approvals',
  version: 1,
  audience: (me) => held(me, APPROVALS_READ),
  autoStart: false,
  page: '/staff/approvals',
  steps: [
    {
      id: 'list',
      target: 'approvals-list',
      title: 'What is waiting',
      body: 'Requests that need a second person to agree, such as a refund or giving collateral back. When nothing is waiting, this stays empty.',
    },
    {
      id: 'who',
      target: 'approvals-who',
      optional: true,
      title: 'Who asked',
      body: 'You cannot approve your own request. Someone else must. You can cancel your own.',
    },
    {
      id: 'decision',
      target: 'approvals-decision',
      optional: true,
      title: 'Approve or reject',
      body: 'Tap Approve and the action happens at once. To reject, type a note first, then tap Reject.',
    },
  ],
};

/** Issue #1850: whoever sends something for approval and may not read the approvals. */
export const myRequestsPage: Tour = {
  id: 'page-my-requests',
  version: 1,
  audience: (me) => me.asks_approval === true && !held(me, APPROVALS_READ),
  autoStart: false,
  page: '/staff/my-requests',
  steps: [
    {
      id: 'list',
      target: 'my-requests-list',
      title: 'What you sent for approval',
      body: 'Each request stays here until somebody approves or refuses it. It is carried out once it is approved. Tap Cancel my request to take it back.',
    },
    {
      id: 'closed',
      title: 'When a request is closed',
      body: 'A request that can no longer be done, because something changed since, is closed. It stays at the bottom of this page for 7 days, with the reason.',
    },
  ],
};

export const insightsPage: Tour = {
  id: 'page-insights',
  // Version 2 adds Ask your business (issue #1393).
  // Version 3: the days are one button beside the title (issue #1507).
  version: 3,
  audience: (me) => lendingTenant(me) && held(me, INSIGHTS_READ),
  autoStart: false,
  page: '/staff/insights',
  steps: [
    {
      id: 'days',
      target: 'insights-range',
      module: 'lending',
      title: 'Choose the days',
      body: 'Tap here to choose the days, such as This month or Last 30 days. We remember your choice.',
    },
    {
      id: 'filters',
      target: 'insights-filters',
      module: 'lending',
      title: 'See less at a time',
      body: 'Choose one product or one officer, or how the days are grouped.',
    },
    {
      id: 'tabs',
      target: 'insights-tabs',
      module: 'lending',
      title: 'The sections',
      body: 'Today, Portfolio, Revenue and Members. Tap one to change what you see.',
    },
    {
      id: 'brief',
      target: 'insights-brief',
      module: 'lending',
      title: 'Today at a glance',
      body: 'Tap any number to see the rows behind it. Tap the small i to read how the number is worked out.',
    },
    {
      id: 'links',
      target: 'insights-links',
      module: 'lending',
      optional: true,
      title: 'Go to the list',
      body: 'Tap here to open the loan list, or to see which investments mature soon.',
    },
    {
      id: 'ask-business',
      target: 'ask-business',
      module: 'lending',
      needs: ['lending.advisor.use'],
      optional: true,
      title: 'Ask your business',
      body: 'Ask in your own words who is late, what is due or why your income changed. The line under the box says which branch the answers are about.',
    },
  ],
};

export const paymentsPage: Tour = {
  id: 'page-payments',
  version: 1,
  audience: (me) => heldAny(me, [SETTINGS_READ, PAYMENT_ACCOUNT]),
  autoStart: false,
  page: '/staff/payments',
  steps: [
    {
      id: 'intro',
      target: 'payments-intro',
      title: 'Your money stays yours',
      body: 'Members pay by mobile money or card straight into your own Pesapal account. This system never holds your money.',
    },
    {
      id: 'status',
      target: 'payments-status',
      title: 'Your payment account',
      body: 'Members pay into your own Pesapal account. This says whether it is connected and working.',
    },
    {
      id: 'credentials',
      target: 'payments-credentials',
      needs: [PAYMENT_ACCOUNT],
      optional: true,
      title: 'The key and secret',
      body: 'Paste the consumer key and secret from your Pesapal account. You also type the 6 digits from your authenticator app. The secret cannot be shown again.',
    },
    {
      id: 'test',
      target: 'payments-test',
      needs: [PAYMENT_ACCOUNT],
      optional: true,
      title: 'Test the connection',
      body: 'Tap Test connection. Nothing is charged. When it works, collecting is on.',
    },
  ],
};

// JUSTIFICATION-A3: ADR-049 asks one page tour per staff route; this is the tour of the new Payment reconciliation route (#317).
export const reconciliationPage: Tour = {
  id: 'page-reconciliation',
  version: 2,
  audience: (me) => held(me, PAYMENTS_READ),
  autoStart: false,
  page: '/staff/payments/reconciliation',
  steps: [
    {
      id: 'intro',
      target: 'reconciliation-intro',
      title: 'What differs',
      body: 'Every night the system compares what your payment provider says with what is recorded here. It changes nothing by itself.',
    },
    {
      id: 'upload',
      target: 'reconciliation-upload',
      needs: [PAYMENTS_MANAGE],
      optional: true,
      title: 'Upload the statement',
      body: 'Download the statement from your payment provider as a CSV file and upload it here. Each line is matched to your own payments.',
    },
    {
      id: 'report',
      target: 'reconciliation-report',
      title: 'The differences',
      body: 'Each kind of difference is a row with how many there are. Tap it to see what to check and each one. A difference goes away on the next run once its cause is put right.',
    },
    {
      id: 'run',
      target: 'reconciliation-run',
      needs: [PAYMENTS_MANAGE],
      optional: true,
      title: 'Run it now',
      body: 'Tap Run it now to compare again without waiting for the night.',
    },
  ],
};

// JUSTIFICATION-A3: ADR-049 asks one page tour per staff route; this is the tour of the new Unallocated payments route (#224).
export const unallocatedPage: Tour = {
  id: 'page-unallocated',
  version: 2,
  audience: (me) => held(me, PAYMENTS_READ),
  autoStart: false,
  page: '/staff/payments/unallocated',
  steps: [
    {
      id: 'intro',
      target: 'unallocated-intro',
      title: 'Money that did not land',
      body: 'A member paid by mobile money or card, but the loan or account would not take it. The money is safe in your own payment account.',
    },
    {
      id: 'filter',
      target: 'unallocated-filter',
      title: 'What to show',
      body: 'Choose to see what is still waiting, or what was put on a loan or account, sent back or reversed.',
    },
    {
      id: 'ask',
      target: 'unallocated-list',
      title: 'Put it where it belongs',
      body: 'Payments sit under the month they came in, with how many and how much, the oldest first; Show more brings the next. Ask to put a payment on a loan or savings account, or record that it was sent back. A second person approves it before anything changes.',
    },
  ],
};

export const inviteUserPage: Tour = {
  id: 'page-invite-user',
  version: 3,
  audience: (me) => held(me, USERS_MANAGE),
  autoStart: false,
  page: '/staff/users/new',
  steps: [
    {
      id: 'who',
      target: 'invite-name',
      title: 'Who to invite',
      body: 'Type the full name, then a phone number such as 0712 345 678. An email is only needed when there is no phone.',
    },
    {
      id: 'role',
      target: 'invite-role',
      title: 'Their role',
      body: 'Pick the role. It decides what the person can see and do. Then tick where they work, or every one: they see and do things only there. An administrator always works everywhere.',
    },
    {
      id: 'roles-card',
      target: 'who-can-do-what',
      title: 'Who can do what',
      body: 'Not sure which role to pick? Open this. Each role has one line on what it may see and do.',
    },
    {
      id: 'send',
      target: 'invite-send',
      title: 'Send the invitation',
      body: 'Tap Invite. You get a link to send them on WhatsApp. They use it once to choose a password.',
    },
  ],
};

export const reportsPage: Tour = {
  id: 'page-reports',
  version: 3,
  audience: (me) => me.reports_enabled === true && heldAny(me, REPORT_PERMISSIONS),
  autoStart: false,
  page: '/staff/reports',
  steps: [
    {
      id: 'performance',
      target: 'reports-lending-performance',
      module: 'lending',
      needs: [PERFORMANCE_READ_REPORTS],
      optional: true,
      title: 'How my lending is doing',
      body: 'Tap it to see the loan book today and what the lending has made, by year, month, week and day.',
    },
    {
      id: 'pack',
      target: 'reports-pack',
      module: 'lending',
      needs: REPORT_PERMISSIONS,
      optional: true,
      title: 'The monthly pack',
      body: 'All the lending reports for one month in one go: one PDF to print and sign, and one Excel workbook. Choose the last day of the month and tap Run the pack.',
    },
    {
      id: 'catalogue',
      target: 'reports-catalogue',
      module: 'lending',
      title: 'Choose a report',
      body: 'The reports are grouped by what they are about. Open one, fill in the date, pick the file type and tap Run report.',
    },
    {
      id: 'runs',
      target: 'reports-runs',
      module: 'lending',
      title: 'Your reports',
      body: 'A report takes a moment. When it says Ready, tap Download. A pack has a PDF and an Excel file. Files are kept for 30 days.',
    },
  ],
};

export const smsSettingsPage: Tour = {
  id: 'page-sms-settings',
  version: 2,
  audience: (me) => held(me, SETTINGS_READ),
  autoStart: false,
  page: '/staff/sms',
  steps: [
    {
      id: 'switch',
      target: 'sms-switch',
      title: 'On or off',
      body: 'Text messages cost money, so they start off. A business administrator reads the notice and switches them on.',
    },
    {
      id: 'sender',
      target: 'sms-sender',
      title: 'Sender name',
      body: 'The name people see on the message. You choose from the names Rincol Tech approved for your business.',
    },
    {
      id: 'window',
      target: 'sms-window',
      title: 'Sending hours',
      body: 'Reminders are sent only between these times. Tap the row to change them. Receipts go at any hour.',
    },
    {
      id: 'limits',
      target: 'sms-limits',
      title: 'Limits',
      body: 'The most messages a day and a month. Tap the row to lower them. A limit of 0 stops every message.',
    },
  ],
};

export const smsWordingPage: Tour = {
  id: 'page-sms-wording',
  version: 2,
  audience: (me) => held(me, NOTIFICATIONS_READ),
  autoStart: false,
  page: '/staff/sms/wording',
  steps: [
    {
      id: 'list',
      target: 'sms-wording',
      title: 'The messages',
      body: 'Each row is one kind of message. Tap it to read it. Without your own words, the usual words are sent.',
    },
    {
      id: 'message',
      target: 'sms-wording-message',
      needs: [TEMPLATES_MANAGE],
      optional: true,
      title: 'Write your own words',
      body: 'Tap the row, then type the message. Tap a detail such as the amount to add it. It is filled in for each person.',
    },
    {
      id: 'save',
      target: 'sms-wording-message',
      needs: [TEMPLATES_MANAGE],
      optional: true,
      title: 'Save',
      body: 'Tap the row. Under your words a preview shows the message with made up figures and how many texts it uses.',
    },
  ],
};

export const smsOptOutsPage: Tour = {
  id: 'page-sms-opt-outs',
  version: 2,
  audience: (me) => held(me, NOTIFICATIONS_READ),
  autoStart: false,
  page: '/staff/sms/opt-outs',
  steps: [
    {
      id: 'search',
      target: 'sms-optouts-search',
      title: 'Find a number',
      body: 'Type the last digits of a number. Choose what is stopped to narrow the list.',
    },
    {
      id: 'add',
      target: 'sms-optouts-add',
      needs: [SETTINGS_MANAGE],
      optional: true,
      title: 'Stop texts to a number',
      body: 'Tap the row, type the number and tap Add to the list. Choose reminders only or every message.',
    },
    {
      id: 'paste',
      target: 'sms-optouts-paste',
      needs: [SETTINGS_MANAGE],
      optional: true,
      title: 'Add many at once',
      body: 'Tap the row, paste numbers, one on each line, and tap Check the list. Nothing is added until you confirm.',
    },
  ],
};

// Your own two-step sign-in (issue #348): every signed-in staff member can open it; the steps show while it is still off.
export const ownTwoStepPage: Tour = {
  id: 'page-own-two-step',
  version: 1,
  audience: () => true,
  autoStart: false,
  page: '/staff/two-step',
  steps: [
    {
      id: 'password',
      target: 'twostep-password',
      title: 'Confirm it is you',
      body: 'Type your password here. This makes sure nobody else can turn it on for you.',
    },
    {
      id: 'turn-on',
      target: 'twostep-turn-on',
      title: 'Turn it on',
      body: 'Tap Turn on two-step sign-in. You scan a code with your phone, type the 6 digits it shows, and save your recovery codes.',
    },
  ],
};

// Existing loans from a paper register (issue #466, ADR-071): the form with its check, and the CSV import.
export const existingLoansPage: Tour = {
  id: 'page-existing-loans',
  // Version 2 follows the page of a phone from top to bottom (issue #1407).
  version: 2,
  audience: (me) => lendingTenant(me) && held(me, BRING_IN),
  autoStart: false,
  page: '/staff/lending/existing-loans',
  steps: [
    {
      id: 'form',
      target: 'existing-form',
      module: 'lending',
      title: 'The loan as the register shows it',
      body: 'Find the member and pick the product. Type the amount lent and the date it was given out. Then add each repayment received.',
    },
    {
      id: 'go-live',
      target: 'existing-go-live',
      module: 'lending',
      title: 'Only loans from before go-live',
      body: 'A loan given out before your go-live date comes in here with its real date. No penalty is charged for the time before.',
    },
    {
      id: 'check',
      target: 'existing-check',
      module: 'lending',
      title: 'Check before you record',
      body: 'Check shows the schedule, what is still owed, the next due date and the days overdue. Nothing is saved until you record it.',
    },
    {
      id: 'import',
      target: 'existing-import-link',
      module: 'lending',
      title: 'Many loans at once',
      body: 'Tap here to bring in a whole register from a CSV file.',
    },
    {
      id: 'waiting',
      target: 'existing-waiting',
      module: 'lending',
      title: 'A second person approves',
      body: 'A recorded loan waits here until someone else approves it in the approvals inbox. Until then it counts nowhere.',
    },
  ],
};

export const existingLoansImportPage: Tour = {
  id: 'page-existing-loans-import',
  // Version 2 shows the setup helper's box (issue #626).
  version: 2,
  audience: (me) => lendingTenant(me) && held(me, BRING_IN),
  autoStart: false,
  page: '/staff/lending/existing-loans/import',
  steps: [
    {
      id: 'template',
      target: 'existing-import-template',
      module: 'lending',
      title: 'Start from the template',
      body: 'Each loan has one row of kind loan, and each repayment a row of kind repayment with the same ref.',
    },
    {
      id: 'helper',
      target: 'existing-import-helper',
      module: 'lending',
      optional: true,
      title: 'Let the app read your register',
      body: 'Type the loans, take a photo of the register or choose a file. The app fills in the loans for you to check. Nothing is recorded until you tap Record.',
    },
    {
      id: 'text',
      target: 'existing-import-text',
      module: 'lending',
      title: 'Choose or paste the file',
      body: 'Choose the CSV file above, or paste its rows here.',
    },
    {
      id: 'check',
      target: 'existing-import-check',
      module: 'lending',
      title: 'Check, then record',
      body: 'The check lists every row with a problem. Nothing is recorded while a row has one, and each loan recorded waits for approval.',
    },
  ],
};

// Issue #1256 (ADR-199): How my lending is doing, for the owner and the readers of the lending reports.
const PERFORMANCE_READ = 'lending.reports.portfolio';

export const lendingPerformancePage: Tour = {
  id: 'page-lending-performance',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, PERFORMANCE_READ),
  autoStart: false,
  page: '/staff/lending/performance',
  steps: [
    {
      id: 'cards',
      target: 'lending-perf-cards',
      module: 'lending',
      title: 'Your loan book today',
      body: 'A card per branch and one for all: money out on loan, still to collect, loans over 30 days late. Tap a card\'s name to see that branch below.',
    },
    {
      id: 'drill',
      target: 'lending-perf-drill',
      module: 'lending',
      title: 'Made so far',
      body: 'What the lending earned, year by year. Tap a year, or its bar, to see its months, then a month for its weeks and a week for its days. Back goes up one level.',
    },
    {
      id: 'basis',
      target: 'lending-perf-basis',
      module: 'lending',
      title: 'Gross or net',
      body: 'Gross is the interest, fees and penalties collected. Net takes off the loans written off and the expenses: what the lending really made.',
    },
    {
      id: 'statement',
      target: 'lending-perf-statement',
      module: 'lending',
      title: 'The statement',
      body: 'For the period you are on: income, less write-offs and expenses, gives net income. Tap a question mark to see what a line means.',
    },
    {
      id: 'explain',
      target: 'lending-perf-explain',
      module: 'lending',
      title: 'Explain this',
      body: 'Tap Explain this for a few plain sentences on what changed against the period before.',
    },
  ],
};

/** Issue #1355 (ADR-175): Check mobile money, a pasted statement matched to the lender's repayments and deposits. */
export const lendingMomoMatchPage: Tour = {
  id: 'page-lending-momo-match',
  version: 1,
  audience: (me) => lendingTenant(me) && held(me, 'lending.loans.read'),
  autoStart: false,
  page: '/staff/lending/momo',
  steps: [
    {
      id: 'branch',
      target: 'lending-momo-branch',
      module: 'lending',
      title: 'Which branch',
      body: 'The statement is checked against the loans and savings of the branch you are in, or of all your branches.',
    },
    {
      id: 'paste',
      target: 'lending-momo-paste',
      module: 'lending',
      title: 'Paste the statement',
      body: 'Paste the MoMo or Airtel Money statement, or copy the payment messages from the phone, then tap Check. Nothing is kept or changed.',
    },
    {
      id: 'result',
      target: 'lending-momo-result',
      module: 'lending',
      title: 'What each payment matched',
      body: 'Maybe saved as cash comes first: a cash repayment or deposit has the same amount. If it came by mobile money, reverse it and record it again. Not found means nothing matches. In the books means it is recorded as mobile money.',
    },
  ],
};

export const LENDING_MORE_TOURS: readonly Tour[] = [
  savingsPage, savingsProductsPage, savingsAccountPage, savingsStatementPage, memberSavingsPage, memberEditPage, collateralEditPage,
  investmentsPage, investmentNewPage, investmentNewForMemberPage, maturitiesPage, investmentProductsPage, memberInvestmentsPage,
  investmentPage, certificatePage, staffHomePage, approvalsPage, myRequestsPage, insightsPage, paymentsPage, unallocatedPage, reconciliationPage, inviteUserPage, reportsPage,
  smsSettingsPage, smsWordingPage, smsOptOutsPage, ownTwoStepPage, existingLoansPage, existingLoansImportPage, lendingPerformancePage,
  lendingMomoMatchPage,
];
