import type { Me } from '../../../api/client';
import type { BranchRole } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { sellsOffline } from '../../../offline/offline-context';

// Which retail screens a session may use. The API is the authority; this only decides what the
// menu and the routes offer, from the same /me permissions the rest of the app reads. Cost,
// cost snapshot and profit appear only with retail.profit.read, and the server never sends them
// otherwise (docs/sdd/07-api-design.md section 7.11.20, chapter 8 section 8.3.2). The buying prices
// of the items and the stock value at buying price also appear with retail.cost.read (ADR-247).

export const PROFIT = 'retail.profit.read';
/** Issue #1652 (ADR-247): see the buying prices of the items and what the stock cost, without any profit. Given per person, on top of another role. */
export const COST = 'retail.cost.read';
/**
 * See the sales and totals of every seller, not only one's own (issue #399, ADR-055): the owner's. Without it the sales lists and
 * their totals are the person's own sales (the server filters them), and the reports that add up everybody's sales are not offered.
 */
export const ALL_SELLERS = 'retail.sale.all_sellers';
/** See how far from the shop each sale and usage entry was made (issue #826, ADR-122): the owner's; sellers never see it. */
export const ENTRY_LOCATION = 'retail.entry_location.read';
/** Issue #1069 (ADR-157): the app's stock beside each item while counting; without it the count is blind until the review. */
export const SEE_EXPECTED = 'retail.stocktake.see_expected';
/** Issue #1069 (ADR-158): save a count; without COMMIT_COUNT at the branch it waits for the owner. */
export const COUNT_STOCK = 'retail.stocktake.count';
/** Save a count to stock, and approve or send back a count waiting for the owner (issue #1069). */
export const COMMIT_COUNT = 'retail.stocktake.commit';

export type RetailScreen =
  | 'sale' | 'creditSales' | 'salesHistory' | 'orders' | 'ordersReport' | 'restock' | 'usage' | 'stock' | 'pricesAndStock' | 'stocktake' | 'pricesToCheck' | 'reorder' | 'transfer' | 'transfers' | 'valuation' | 'profit' | 'eveningReport' | 'salesAnalysis' | 'margins' | 'stockHealth' | 'creditControl' | 'evaluation' | 'controls'
  | 'catalogue' | 'quickAdd' | 'products' | 'categories' | 'units' | 'suppliers' | 'buyers' | 'importer' | 'labels' | 'shopSetup'
  // The trade screens of ADR-033: offered only while their capability is on (SCREEN_CAPABILITY below).
  | 'stockByLocation' | 'inTransit' | 'priceLists' | 'customerGroups' | 'customerAccounts' | 'customerAgeing' | 'documents' | 'quotations' | 'returns'
  // Optional purchasing (ADR-033, issue #198): orders and goods received, then supplier invoices, payments and what is owed. Payments
  // and what is owed need no capability since issue #557 (ADR-084): they pay what Buy stock bought on credit.
  | 'purchaseOrders' | 'goodsReceived' | 'supplierBills' | 'supplierPayments' | 'supplierPayables'
  // Landed costs and supplier credit notes (issue #199), also under the purchasing capability.
  | 'landedCosts' | 'supplierCredits'
  // The cash book (ADR-022, FR-RET-31).
  | 'savings' | 'banking' | 'expenses' | 'withdrawals' | 'advances' | 'cashSummary' | 'bankingReport' | 'expensesReport' | 'expenseSetup'
  // Issue #1142 (ADR-169): each cash book entry form on its own page, reached by the small Add button of its list.
  | 'recordSavings' | 'recordBanking' | 'recordExpense' | 'recordWithdrawal' | 'recordAdvance' | 'repayAdvance'
  // Issue #1146 (ADR-172): why a day's cash looks wrong, reached only by the small Why? of a cash summary day or a banking.
  | 'cashWhy'
  // Issue #1511 (ADR-236): what is left to do before the shop closes, one page.
  | 'closeDay'
  // Issue #1147 (ADR-175): a pasted mobile money statement matched to the shop's sales.
  | 'momoMatch'
  // Issue #1151 (ADR-179): who to chase for credit, the reminder written from the records, the buyer's yes and promises to pay.
  | 'creditCollector'
  // Issue #1207 (ADR-186): Tidy my names, the owner's review of the business's category and item names.
  | 'tidyNames'
  // The administrator's retail settings (profile and capabilities) and the screens of a capability (ADR-033).
  | 'settings' | 'branchRoles';

/**
 * The capability a screen belongs to (ADR-033): the screen is offered only while /me lists it, whatever
 * permissions the user holds. A screen that is not listed here belongs to no capability and behaves as
 * it did before capabilities existed. A later slice of the trade build plan adds its screens here.
 */
export const SCREEN_CAPABILITY: Partial<Record<RetailScreen, string>> = {
  branchRoles: 'branch_roles',
  stockByLocation: 'branch_roles',
  inTransit: 'transfer_receipt',
  priceLists: 'price_lists',
  customerGroups: 'price_lists',
  customerAccounts: 'customer_accounts',
  customerAgeing: 'customer_accounts',
  documents: 'documents',
  quotations: 'documents',
  returns: 'returns',
  purchaseOrders: 'purchasing',
  // Issue #1150: Running out makes purchase orders, so it follows their switch.
  reorder: 'purchasing',
  goodsReceived: 'purchasing',
  supplierBills: 'purchasing',
  landedCosts: 'purchasing',
  supplierCredits: 'purchasing',
  // Issue #1144: listed in /me only for a business the operator opened the evening report for (BMS_EVENING_REPORT_TENANTS).
  eveningReport: 'evening_report',
};

/**
 * The capabilities only the platform operator opens (issue #1144, ADR-170): no administrator switch sets them, so
 * they are not in the Retail settings list (capabilities-state KEYS) and have no first-enable tour; the page tour
 * and help follow them instead.
 */
export const OPENED_BY_OPERATOR: readonly string[] = ['evening_report'];

/** The catalogue management screens (#146); the Catalogue tile opens when any of them may be used. */
export const CATALOGUE_SCREENS: RetailScreen[] = ['products', 'categories', 'units', 'suppliers', 'labels'];

export const TRANSFER = 'retail.stock.transfer';
/** Take, pack, send, deliver and cancel customer orders, and read their reports (issue #385). */
export const ORDER_MANAGE = 'retail.order.manage';
export const PRICELIST_MANAGE = 'retail.pricelist.manage';
/** Price a sale from a list other than the customer's own or the group's. */
export const PRICELIST_USE = 'retail.pricelist.use';
/** Charge a price other than the one a price list resolved, with a reason. */
export const PRICE_OVERRIDE = 'retail.price.override';
/** Set a credit buyer's limit and payment terms (administrators; the sales role edits name and contact only). */
export const CREDIT_MANAGE = 'retail.credit.manage';
/** Write off a debt that will never be paid (administrators; a write-off cannot be taken back in this release). */
export const CREDIT_WRITE_OFF = 'retail.credit.write_off';
/** Sell on credit above a buyer's limit, with a reason. */
export const CREDIT_OVERRIDE = 'retail.credit.override';
/** Issue and reprint quotations, invoices and delivery notes, and make the customer statement PDF (administrators; documents capability). */
export const DOCUMENT_ISSUE = 'retail.document.issue';
/** Take goods back against a sale, and void a return (administrators; consulted only while the returns capability is on). */
export const SALE_RETURN = 'retail.sale.return';
/** Reverse a payment on account (the permission that voids a sale). */
export const SALE_VOID = 'retail.sale.void';
/** Purchase orders and goods received (every holder of the restock permission, consulted only while the purchasing capability is on). */
export const PURCHASE_CREATE = 'retail.purchase.create';
/** Decide a large purchase order in the approvals inbox (a second person, never the one who sent it). */
export const PURCHASE_APPROVE = 'retail.purchase.approve';
/** Supplier invoices, payments to suppliers, open items and the payables report (administrators). */
export const PAYABLE_MANAGE = 'retail.payable.manage';
export const SETTINGS_MANAGE = 'core.settings.manage';
/** Prices: manual edit (ADR-020 decision 5); also the minimum profit bands of Retail settings (issue #1022). */
export const PRICE_EDIT = 'retail.price.edit';
/** Issue #1865: the minimum profit is a part of Retail settings; its heading, and where search and the link on Prices and stock lead. */
export const MINIMUM_PROFIT = { to: '/staff/retail/settings', hash: 'minimum-profit', label: 'Minimum profit by cost' } as const;
/** Issue #1866: the business's low stock number, a part of Retail settings; where search leads for low stock, running out, reorder. */
export const LOW_STOCK = { to: '/staff/retail/settings', hash: 'low-stock', label: 'Low stock number' } as const;
/** Issue #1145 (ADR-171): the page's name in its title, on its link row at the foot of Margins and in feature search. */
export const PRICES_TO_CHECK = 'Prices to check';
/** Issue #1384 (FR-RET-142): one name for the screen, its menu row, its link on Stock and search. */
export const PRICES_AND_STOCK = 'Prices and stock';
/** Sales: price a line at or below the minimum profit floor (issue #64, #1022; ADR-020 decision 5). No default role holds it. */
export const PRICE_BELOW_COST = 'retail.price.below_cost';
export const SAVINGS_RECORD = 'retail.savings.record';
/** Record a sale; with the owner's savings switch on, also the day's savings at that branch (issue #799). */
export const SALE_CREATE = 'retail.sale.create';
/** Close the till and do the banking (ADR-055, the owner's decision of 21 October 2026): given per person, the administrators everywhere. */
export const TILL = 'retail.till.close';
export const SAVINGS_OVERWRITE = 'retail.savings.overwrite';
export const CASHBOOK_READ = 'retail.cashbook.read';
export const CASHBOOK_VOID = 'retail.cashbook.void';
/** ADR-120 (issue #811): date an entry earlier than today, with a reason; the owner's. Without it the app dates it today. */
export const BACKDATE = 'retail.entry.backdate';
export const EXPENSE_MANAGE = 'retail.expense.manage';
export const EXPENSE_RECORD = 'retail.expense.record';
/** Record a bank withdrawal; also pays an expense from the bank (issue #1134). */
export const WITHDRAWAL_RECORD = 'retail.withdrawal.record';
/** Report usage or damage; also adds the receipt photo to such an entry (issue #819). */
export const USAGE_REPORT = 'retail.usage.report';

/** Party kinds anyone who records expenses may add on the fly; the others need retail.expense.manage (ADR-022 decision 13). */
const BENEFICIARY_KINDS: readonly string[] = ['supplier', 'other'];

/** Of these party kinds, the ones the session may add: beneficiaries with the record permission, the rest with manage. */
export function addableKinds<K extends string>(me: Pick<Me, 'permissions'>, kinds: readonly K[]): K[] {
  return kinds.filter((k) => BENEFICIARY_KINDS.includes(k) || permissionsOf(me).includes(EXPENSE_MANAGE));
}

const NEEDS: Record<RetailScreen, string[]> = {
  sale: ['retail.sale.create'],
  // The sales lists read sales in the caller's branch scope.
  creditSales: ['retail.sale.read'],
  salesHistory: ['retail.sale.read'],
  // Customer orders with delivery (issue #385): taken, moved and cancelled with retail.order.manage; delivering one also needs
  // retail.sale.create at its shop, checked where Delivered is offered.
  orders: [ORDER_MANAGE],
  // The delivery fees and the value of everybody's orders are the owner's figures (ADR-055).
  ordersReport: [ORDER_MANAGE, ALL_SELLERS],
  restock: ['retail.purchase.create'],
  usage: ['retail.usage.report'],
  stock: ['retail.stock.read'],
  // Issue #1384: the stock list's own read; without a permission that shows prices (see ANY_OF) there would be no price on it.
  pricesAndStock: ['retail.stock.read'],
  // Issue #1069 (ADR-158): whoever may count opens it (see ANY_OF); a count by someone without commit waits for the owner.
  stocktake: ['retail.stock.read'],
  // Moving stock needs the transfer permission; the list of transfers is a stock read.
  transfer: [TRANSFER, 'retail.stock.read'],
  transfers: ['retail.stock.read'],
  // The API needs only a stock read for both, but they are the screens of whoever moves stock between
  // stores and shops; a seller sees the same screens with every capability on as with every one off.
  stockByLocation: [TRANSFER, 'retail.stock.read'],
  inTransit: [TRANSFER, 'retail.stock.read'],
  // Price lists and customer groups are the administrator's (retail.pricelist.manage); the editor finds items by the stock read.
  priceLists: [PRICELIST_MANAGE, 'retail.stock.read'],
  customerGroups: [PRICELIST_MANAGE],
  // The Customer accounts tile is the administrator's (limits and terms are retail.credit.manage); a seller opens one buyer's
  // account from Credit buyers or Credit control, which the account page allows with a sales read (canOpenAccount).
  customerAccounts: [CREDIT_MANAGE, 'retail.sale.read'],
  // Customer ageing is a tile of the administrator's, like Customer accounts, so a seller's menu is the same with the feature on or
  // off; the report itself is a sales read on the server and agrees with Credit control.
  customerAgeing: [CREDIT_MANAGE, 'retail.sale.read'],
  // Documents are an after-step the administrator issues; a quotation is converted with retail.sale.create, checked where it is offered.
  documents: [DOCUMENT_ISSUE],
  quotations: [DOCUMENT_ISSUE],
  // Customer returns and their credit notes are the administrator's (retail.sale.return); the sale to take goods back from is found
  // in the sales lists, which are a sales read.
  returns: [SALE_RETURN, 'retail.sale.read'],
  // Purchase orders and goods received are the restock permission's; the money side (invoices, payments, what is owed) is the administrators'.
  purchaseOrders: [PURCHASE_CREATE],
  reorder: [PURCHASE_CREATE],
  goodsReceived: [PURCHASE_CREATE],
  supplierBills: [PAYABLE_MANAGE],
  supplierPayments: [PAYABLE_MANAGE],
  supplierPayables: [PAYABLE_MANAGE],
  // Landed costs and supplier credit notes are the administrator's too (issue #199): no new permission exists.
  landedCosts: [PAYABLE_MANAGE],
  supplierCredits: [PAYABLE_MANAGE],
  // Stock value at the selling price is the owner's figure (ADR-055); at the buying price it is also for whoever may see buying
  // prices (ADR-247). `canUse` asks canSeeCost on top.
  valuation: ['retail.stock.read'],
  profit: [PROFIT],
  // The evening close report (issue #1144, ADR-170): profit, savings and staff of every shop; the server also wants the profit
  // read over every branch (403 evening_report_owner_only otherwise).
  eveningReport: [PROFIT],
  // The analytics reports (issue #149); profit columns arrive only with retail.profit.read.
  // The sales analysis adds up every seller's sales (ADR-055).
  salesAnalysis: ['retail.sale.read', ALL_SELLERS],
  margins: [PROFIT],
  stockHealth: ['retail.stock.read'],
  // Issue #1145 (ADR-171 decision 3): the items whose price is below cost or the minimum profit lead to a price change, so the
  // price permission; every row shows the cost, so the cost permission too.
  pricesToCheck: [PRICE_EDIT, PROFIT],
  creditControl: ['retail.sale.read'],
  evaluation: [PROFIT],
  // The Controls page (issue #357): voids, returns and changed prices by shop and named person; the administrator's, or a custom role's.
  controls: ['retail.controls.read'],
  // The Catalogue home needs nothing itself: canUse opens it when any screen under it may be used.
  catalogue: [],
  // The lists these screens read are stock, purchase and sale reads; changing them needs the manage permissions.
  // Quick add (issue #632): making the item is a catalogue change; adding its stock also needs retail.stocktake.commit at the
  // branch, without which the form adds the item with no stock and says who to ask.
  // Issue #1161 (ADR-174): adding an item needs the buying prices too.
  quickAdd: ['retail.catalogue.manage', 'retail.stock.read', 'retail.profit.read'],
  products: ['retail.catalogue.manage', 'retail.stock.read'],
  categories: ['retail.catalogue.manage', 'retail.stock.read'],
  units: ['retail.catalogue.manage', 'retail.stock.read'],
  suppliers: ['retail.catalogue.manage', 'retail.purchase.create'],
  buyers: ['retail.customer.manage', 'retail.sale.read'],
  // Importing items needs the catalogue permission; core.settings.manage is the administrator's (#146).
  // Issue #870: Quick add's permissions, so an owner or stock manager adds many items here; administrators only before.
  importer: ['retail.catalogue.manage', 'retail.stock.read', 'retail.profit.read'],
  // Barcode labels (issue #345): making a code for an item is a catalogue change, so the catalogue permission.
  labels: ['retail.catalogue.manage', 'retail.stock.read'],
  // Set up your shop (issue #625) adds categories and units, so it needs what Categories and Units need.
  shopSetup: ['retail.catalogue.manage', 'retail.stock.read'],
  // The cash book screens each need the permission that records on them; the lists and reports on
  // them need retail.cashbook.read, and a void needs retail.cashbook.void (checked where it is offered).
  savings: [SAVINGS_RECORD, TILL],
  banking: ['retail.banking.record', TILL],
  expenses: ['retail.expense.record'],
  // Issue #1142 (ADR-169): the entry form of each list on its own page needs what the list's page did (it was the form there).
  recordSavings: [SAVINGS_RECORD, TILL],
  recordBanking: ['retail.banking.record', TILL],
  recordExpense: ['retail.expense.record'],
  recordWithdrawal: ['retail.withdrawal.record'],
  // Review of #1143: New advance and Repay each on a page of their own, guarded as their tabs on Advances were.
  recordAdvance: ['retail.advance.create'],
  repayAdvance: ['retail.advance.repay'],
  withdrawals: ['retail.withdrawal.record'],
  // Advances open to whoever may record an advance or a repayment (see ANY_OF).
  advances: [],
  cashSummary: [CASHBOOK_READ, TILL],
  // Issue #1511: the page reads the cash book, so its rights are the cash book's; each step is offered by its own form's.
  closeDay: [CASHBOOK_READ, TILL],
  // Issue #1146: the cash summary's own checks (the route's are the daily summary's); every signal rests on profit-only figures, so the page is for those who read them.
  cashWhy: [CASHBOOK_READ, TILL, PROFIT],
  // Issue #1147: the route's own checks, the cash book read and the till (ADR-055).
  momoMatch: [CASHBOOK_READ, TILL],
  // Issue #1151 (ADR-179): every route of the collector is the owner's credit permission.
  creditCollector: [CREDIT_MANAGE],
  // Issue #1207 (ADR-186): the owner's (the server refuses anyone without core.settings.manage, tidy_names_owner_only).
  tidyNames: ['retail.catalogue.manage', 'core.settings.manage'],
  bankingReport: [CASHBOOK_READ],
  expensesReport: [CASHBOOK_READ],
  expenseSetup: ['retail.expense.manage', CASHBOOK_READ],
  // Profile and capabilities are the administrator's (core.settings.manage); roles need their own permission and the capability.
  settings: ['core.settings.manage'],
  branchRoles: ['retail.branch_role.manage', 'retail.stock.read'],
};

/** Screens that open with any one of these permissions, on top of the ones NEEDS lists. */
const ANY_OF: Partial<Record<RetailScreen, string[]>> = {
  advances: ['retail.advance.create', 'retail.advance.repay'],
  stocktake: [COUNT_STOCK, COMMIT_COUNT],
  // The server's own rule for who sees a selling price (RetailCatalogue.maySeePrices, ADR-055): never a storekeeper.
  pricesAndStock: ['retail.sale.create', PRICE_EDIT, ALL_SELLERS, PROFIT],
};

/** The permissions of someone who sees selling prices (RetailCatalogue.maySeePrices): the buying prices are given only on top of one. */
const SELLING_PRICES: readonly string[] = ['retail.sale.create', PRICE_EDIT, ALL_SELLERS];

/** Every permission a screen needs. */
export function needsOf(screen: RetailScreen): string[] {
  return NEEDS[screen];
}

export function permissionsOf(me: Pick<Me, 'permissions'>): string[] {
  return me.permissions ?? [];
}

/**
 * The branches of the session where `permission` is held. `/me` sends each permission's scope
 * (`permission_scopes`); a payload without them offers every branch, and a permission the user does
 * not hold offers none.
 */
export function branchesWhere<B extends { id?: string }>(
  me: Pick<Me, 'permission_scopes'> & { branches?: B[] },
  permission: string,
): B[] {
  const branches = me.branches ?? [];
  if (!me.permission_scopes) return branches;
  const scope = me.permission_scopes[permission];
  if (!scope) return [];
  if (scope.all_branches) return branches;
  const ids = new Set(scope.branch_ids ?? []);
  return branches.filter((b) => b.id && ids.has(b.id));
}

export function canSeeProfit(me: Pick<Me, 'permissions'>): boolean {
  return permissionsOf(me).includes(PROFIT);
}

/**
 * May see the buying prices of the items and the stock value at buying price (issue #1652, ADR-247): with the profit permission, or
 * with retail.cost.read on top of a role that sees selling prices. The server's own rule (RetailCatalogue.maySeeCost), held at any
 * shop; the figures of a shop where it is not held are left out by the server.
 */
export function canSeeCost(me: Pick<Me, 'permissions'>): boolean {
  return canSeeProfit(me) || (holds(me, COST) && SELLING_PRICES.some((p) => holds(me, p)));
}

/**
 * An item as a form that buys stock takes it: without the last price paid for a person who may see buying prices and no profit (issue
 * #1652, ADR-247), so the form fills in and says exactly what it does without that right, which is for reading only.
 */
export const forForm = <T extends { cost_minor?: number }>(item: T, me: Pick<Me, 'permissions'>): T =>
  (item.cost_minor === undefined || canSeeProfit(me) ? item : { ...item, cost_minor: undefined });

/** May set the minimum profit (issue #1865): Retail settings opens, and its part of the minimum profit shows. */
export const maySetMinimumProfit = (me: Me): boolean => canUse(me, 'settings') && holds(me, PRICE_EDIT);

/** The person may record a sale with no network (ADR-067): the one check of the offline banner and the Home line (issue #763). */
export function recordsSalesOffline(me: Pick<Me, 'permissions' | 'module_capabilities' | 'modules'>): boolean {
  return sellsOffline(me) && canUse(me, 'sale');
}

/**
 * Issue #799, ADR-115: a seller without the till records the day's savings through the sales staff routes, offered only while
 * the owner's switch "Salespeople can see and change the savings amount" is on and the session may sell. Whoever has the
 * till's savings permissions keeps the till's routes.
 */
export function savesAsSalesStaff(me: Pick<Me, 'permissions'> & { salespeople_see_savings_amount?: boolean }): boolean {
  const held = permissionsOf(me);
  const till = NEEDS.savings.every((p) => held.includes(p));
  return !till && me.salespeople_see_savings_amount === true && held.includes(SALE_CREATE);
}

/**
 * Profit read over every shop, the owner's and the administrators' view (issue #1144): the evening report shows every
 * shop's profit, so the server refuses anyone else. A payload without scopes counts as every shop, as `branchesWhere` does.
 */
export function profitInEveryShop(me: Pick<Me, 'permissions'> & Partial<Pick<Me, 'permission_scopes'>>): boolean {
  if (!permissionsOf(me).includes(PROFIT)) return false;
  if (!me.permission_scopes) return true;
  return me.permission_scopes[PROFIT]?.all_branches === true;
}

export function canUse(me: Pick<Me, 'permissions' | 'module_capabilities'> & Partial<Pick<Me, 'permission_scopes'>> & { salespeople_see_savings_amount?: boolean }, screen: RetailScreen): boolean {
  if (screen === 'catalogue') return CATALOGUE_SCREENS.some((s) => canUse(me, s));
  if (screen === 'eveningReport' && !profitInEveryShop(me)) return false;
  if (screen === 'valuation' && !canSeeCost(me)) return false;
  if ((screen === 'savings' || screen === 'recordSavings') && savesAsSalesStaff(me)) return true;
  const capability = SCREEN_CAPABILITY[screen];
  if (capability && !capabilityOn(me, 'retail', capability)) return false;
  const held = permissionsOf(me);
  const any = ANY_OF[screen];
  return NEEDS[screen].every((p) => held.includes(p)) && (!any || any.some((p) => held.includes(p)));
}

/** True when the session holds `permission`. */
export function holds(me: Pick<Me, 'permissions'>, permission: string): boolean {
  return permissionsOf(me).includes(permission);
}

/**
 * True when the session holds `permission` at `branchId`: the check the server makes (ADR-017), so a user whose override
 * covers one branch is not offered it at another. Without a branch it is the plain `holds`.
 */
export function holdsAt(me: Pick<Me, 'permissions' | 'permission_scopes' | 'branches'>, permission: string, branchId: string | null | undefined): boolean {
  if (!holds(me, permission)) return false;
  if (!branchId) return true;
  return branchesWhere(me, permission).some((b) => b.id === branchId);
}

/**
 * True where the server's own scope of `permission` reaches: also a shop that is closed and so no longer among the session's shops,
 * which a payment on account still pays (issue #1510). For what is said about the server's sum; `holdsAt` decides what is offered.
 */
export function reachesAt(me: Pick<Me, 'permissions' | 'permission_scopes'>, permission: string, branchId: string | null | undefined): boolean {
  if (!holds(me, permission)) return false;
  const scope = me.permission_scopes?.[permission];
  return !me.permission_scopes || scope?.all_branches === true || (scope?.branch_ids ?? []).includes(branchId ?? '');
}

/**
 * Taking a payment from a customer who owes (issue #1510): the right to record one (the server's, `retail.sale.create`) in at least one
 * shop, and the right to read what is owed.
 */
export function canTakePayments(me: Pick<Me, 'permissions' | 'permission_scopes' | 'branches'>): boolean {
  return holds(me, 'retail.sale.read') && holds(me, SALE_CREATE) && branchesWhere(me, SALE_CREATE).length > 0;
}

/**
 * Whether this person can pay a sale that owes, here: not one brought in from the old records, and in a shop where they may take payments.
 * With customer accounts on a payment also reaches a shop that is closed, as the server shares it.
 */
export function canPay(me: Me, sale: { branch_id?: string | null; balance_minor?: number; historical?: boolean }): boolean {
  return sale.historical !== true && (sale.balance_minor ?? 0) > 0 && (canOpenAccount(me) ? reachesAt : holdsAt)(me, SALE_CREATE, sale.branch_id);
}

/**
 * True when the salesperson level may be offered: profit read covers every branch whose sales are in view (the one chosen,
 * or all the session may read), the rule the server applies to the level and to the seller filter (ADR-017).
 */
export function canRankSellers(me: Pick<Me, 'permissions' | 'permission_scopes' | 'branches'>, branchId: string | null | undefined): boolean {
  const viewed = branchesWhere(me, 'retail.sale.read').filter((b) => !branchId || b.id === branchId);
  return viewed.length > 0 && viewed.every((b) => holdsAt(me, PROFIT, b.id));
}

export function hasAnyRetailPermission(me: Pick<Me, 'permissions'>): boolean {
  return permissionsOf(me).some((p) => p.startsWith('retail.'));
}

/**
 * The Retail menu entry: the tenant has the module and the user holds a retail permission.
 * /me does not list modules yet; when it does (`modules`), it is honoured, and until then the
 * module is implied by retail permissions, which exist only for tenants that switched it on.
 */
export function showRetail(me: Pick<Me, 'permissions'> & { modules?: string[] }): boolean {
  if (me.modules && !me.modules.includes('retail')) return false;
  return hasAnyRetailPermission(me);
}

/** The retail capabilities of ADR-033; a screen of a capability is offered only while /me lists it. */
export const BRANCH_ROLES = 'branch_roles';
export const UNITS = 'units';
export const PRICE_LISTS = 'price_lists';
export const CUSTOMER_ACCOUNTS = 'customer_accounts';
export const RETURNS = 'returns';
export const PURCHASING = 'purchasing';
export const BRANCH_ROLE_MANAGE = 'retail.branch_role.manage';
export const TRANSFER_RECEIPT = 'transfer_receipt';
export const DOCUMENTS = 'documents';

/** The documents capability is on and the session may issue documents somewhere: the buttons and screens of documents are offered. */
export function canIssueDocuments(me: Pick<Me, 'permissions' | 'module_capabilities'>): boolean {
  return capabilityOn(me, 'retail', DOCUMENTS) && permissionsOf(me).includes(DOCUMENT_ISSUE);
}

/** A buyer's account page (customer_accounts): open to whoever reads sales while the feature is on; its forms check their own permissions. */
export function canOpenAccount(me: Pick<Me, 'permissions' | 'module_capabilities'>): boolean {
  return capabilityOn(me, 'retail', CUSTOMER_ACCOUNTS) && permissionsOf(me).includes('retail.sale.read');
}

/** True when /me lists `capability` among the enabled capabilities of `module` (absent means off). */
export function capabilityOn(me: Pick<Me, 'module_capabilities'>, module: string, capability: string): boolean {
  return (me.module_capabilities?.[module] ?? []).includes(capability);
}

/**
 * Whether a sale may be made at the branch. `roles` is undefined while branch_roles is off or not yet
 * read, and then every branch sells, as before roles existed. The server refuses a sale at a store
 * whatever this says (422 branch_does_not_sell; a store is the branch's sells_goods flag, ADR-104).
 */
export function sellsAt(roles: BranchRole[] | undefined, branchId: string | null | undefined): boolean {
  if (!roles || !branchId) return true;
  return roles.find((r) => r.branch_id === branchId)?.can_sell ?? true;
}

/** The branches of `branches` a sale may be made at: stores are left out, by a role (ADR-033) or by the branch's own flag (ADR-048). */
export function sellingBranches<B extends { id?: string; stocks_goods?: boolean; sells_goods?: boolean }>(branches: B[], roles: BranchRole[] | undefined): B[] {
  return branches.filter((b) => b.stocks_goods !== false && b.sells_goods !== false && sellsAt(roles, b.id));
}

/** The name of the list of every customer, a step of Customers who owe (issue #1889). */
export const ALL_CUSTOMERS = 'All customers';

/** The money pages under the phone's Money tab (areas/staff/tabs.tsx): the cash book, then who owes and what is owed. */
export const MONEY_SCREENS: RetailScreen[] = [
  // Issue #1511: closing the day is one page, first.
  'closeDay',
  'cashSummary', 'banking', 'savings', 'expenses', 'withdrawals', 'advances', 'buyers', 'creditSales', 'creditControl', 'supplierPayables',
  // Issue #1147: Check mobile money sits under Money with the Cash book it checks.
  'momoMatch',
  // Issue #1144: the evening report is the close of the day's money, under Money as the issue asks.
  'eveningReport',
];

/**
 * Issue #1080 (ADR-160): Price lists and the cartons and boxes of items sit together under Prices and packs, in the menu and on the
 * Retail page, each with one line that says what it is, so an owner never takes them for two wholesale features. The packs row
 * opens Items with `packs=yes`, whose list then says that a carton or box is added inside its item. Issue #1083: the packs line names
 * pieces, kg and metres, so it reads true for a shop selling by weight, length or the roll as well as by the piece.
 */
export const PRICES_AND_PACKS = {
  label: 'Prices and packs',
  priceLists: { label: 'Price lists', hint: 'Lower prices for wholesale buyers' },
  packs: { label: 'Cartons and boxes', hint: 'Pieces, kg or metres in each pack', path: '/staff/retail/catalogue/products', search: { packs: 'yes' } },
} as const;

/**
 * Review of #1082: Cartons and boxes leads to adding a pack inside an item, so the menu, the Retail page and the Items hint offer it
 * only to someone the item's pack section lets add one (the units capability and retail.catalogue.manage), never a stock clerk.
 */
export function mayAddPacks(me: Pick<Me, 'permissions' | 'module_capabilities'>): boolean {
  return capabilityOn(me, 'retail', UNITS) && holds(me, 'retail.catalogue.manage');
}

export const SCREENS: { screen: RetailScreen; path: string; label: string; hint: string }[] = [
  { screen: 'sale', path: '/staff/retail/sale', label: 'Sell', hint: 'Sell items and take payment' },
  // Issue #1889: a step of Customers who owe (STEP_OF), the customers' own list.
  { screen: 'buyers', path: '/staff/retail/catalogue/buyers', label: ALL_CUSTOMERS, hint: 'Add a customer, change a phone or a price list' },
  // Issue #1889: the one page of who owes, By customer and By sale here, By how late under it.
  { screen: 'creditSales', path: '/staff/retail/credit-sales', label: WORDS.customersWhoOwe, hint: 'Who owes you, how much and how late' },
  { screen: 'salesHistory', path: '/staff/retail/sales', label: 'All sales', hint: 'Every sale, with filters' },
  { screen: 'orders', path: '/staff/retail/orders', label: 'Orders', hint: 'Orders by WhatsApp, Instagram, Facebook or phone, packed, delivered and paid' },
  { screen: 'ordersReport', path: '/staff/retail/orders-report', label: 'Delivery fees and cancellations', hint: 'Delivery fees taken, and orders cancelled and why' },
  { screen: 'restock', path: '/staff/retail/restock', label: WORDS.buyStock, hint: 'Record stock bought from a supplier' },
  { screen: 'usage', path: '/staff/retail/usage', label: 'Usage and damage', hint: 'Items used or damaged' },
  { screen: 'stock', path: '/staff/retail/stock', label: 'My stock', hint: 'What is on the shelf' },
  { screen: 'pricesAndStock', path: '/staff/retail/prices-and-stock', label: PRICES_AND_STOCK, hint: 'How many you have of each item, and its prices' },
  { screen: 'stocktake', path: '/staff/retail/stocktake', label: WORDS.countStock, hint: 'Count and correct stock' },
  { screen: 'quickAdd', path: '/staff/retail/quick-add', label: 'Quick add', hint: 'An item, its prices and how many you have, in one tap' },
  { screen: 'transfer', path: '/staff/retail/transfer', label: 'Move stock', hint: 'Send stock to another branch' },
  { screen: 'stockByLocation', path: '/staff/retail/stock-by-location', label: 'Stores and shops', hint: 'Stock in each store and shop, and on the way' },
  { screen: 'transfers', path: '/staff/retail/transfers', label: 'Stock moves', hint: 'Stock sent between branches' },
  { screen: 'inTransit', path: '/staff/retail/in-transit', label: 'On the way', hint: 'Stock sent and not yet received' },
  // Issue #1889: the By item view of What my stock is worth, never a row of its own (INSIDE_A_PAGE).
  { screen: 'valuation', path: '/staff/retail/evaluation/items', label: 'Stock value', hint: 'Stock at buying price and at selling price' },
  // Issue #1248 (ADR-198): the owner's question in his own words, first under Reports, and since issue #1412 the page's only name.
  { screen: 'evaluation', path: '/staff/retail/evaluation', label: 'What my stock is worth', hint: 'What your stock cost and what it sells for, by shop, kind or item' },
  { screen: 'profit', path: '/staff/retail/profit', label: 'Daily profit', hint: 'Profit per day' },
  { screen: 'eveningReport', path: '/staff/retail/evening-report', label: 'Evening report', hint: 'Every shop\'s day in one look, as sent to WhatsApp' },
  { screen: 'salesAnalysis', path: '/staff/retail/sales-analysis', label: 'Sales analysis', hint: 'Sales by day, shop, item and seller' },
  { screen: 'margins', path: '/staff/retail/margins', label: 'Margins', hint: 'Profit by item, low margins, price changes' },
  { screen: 'stockHealth', path: '/staff/retail/stock-health', label: 'Stock health', hint: 'Days of cover, reorder, dead stock, lost or damaged stock' },
  // Issue #1889: the By how late view of Customers who owe.
  { screen: 'creditControl', path: '/staff/retail/credit-sales/late', label: 'Credit control', hint: 'Who owes, how late, payments received' },
  { screen: 'controls', path: '/staff/retail/controls', label: 'Controls', hint: 'Sales cancelled, goods taken back, credit written off and prices changed, by shop and person' },
  { screen: 'catalogue', path: '/staff/retail/catalogue', label: 'Items and categories', hint: 'Items, categories, units, suppliers and barcode labels' },
  { screen: 'banking', path: '/staff/retail/banking', label: 'Banking', hint: 'Cash banked, and what to expect' },
  { screen: 'savings', path: '/staff/retail/savings', label: 'Shop savings', hint: "The shop's money set aside each day" },
  { screen: 'expenses', path: '/staff/retail/expenses', label: 'Expenses', hint: 'Money spent, by category' },
  { screen: 'withdrawals', path: '/staff/retail/withdrawals', label: 'Cash withdrawals', hint: 'Cash taken out of the bank' },
  { screen: 'advances', path: '/staff/retail/advances', label: 'Advances', hint: 'Money advanced, and repaid' },
  { screen: 'closeDay', path: '/staff/retail/close-day', label: 'Close the day', hint: 'What is left to do today' },
  { screen: 'cashSummary', path: '/staff/retail/cash-summary', label: 'Cash book', hint: 'Each shop, each day' },
  { screen: 'momoMatch', path: '/staff/retail/cash-summary/momo', label: 'Check mobile money', hint: 'Match the MoMo or Airtel statement to sales' },
  { screen: 'bankingReport', path: '/staff/retail/banking-report', label: 'Banking report', hint: 'Expected, banked and unbanked' },
  { screen: 'expensesReport', path: '/staff/retail/expenses-report', label: 'Expenses report', hint: 'Spending by category and item' },
  { screen: 'expenseSetup', path: '/staff/retail/expense-lists', label: 'Expense lists', hint: 'Categories and items' },
  // Issue #1083: feature search and the screen lists keep the full meaning; the shorter line is only the Prices and packs row's.
  { screen: 'priceLists', path: '/staff/retail/price-lists', label: PRICES_AND_PACKS.priceLists.label, hint: 'Different prices for different customers, with quantity discounts' },
  { screen: 'customerGroups', path: '/staff/retail/customer-groups', label: 'Customer groups', hint: 'Group customers that share a price list' },
  { screen: 'customerAccounts', path: '/staff/retail/accounts', label: 'Customer accounts', hint: 'Credit limits, statements and payments from customers' },
  { screen: 'customerAgeing', path: '/staff/retail/customer-ageing', label: 'Customer ageing', hint: 'What each customer who owes has to pay, by how late it is' },
  { screen: 'documents', path: '/staff/retail/documents', label: 'Invoices and delivery notes', hint: 'Invoices, delivery notes and quotations, with their numbers' },
  { screen: 'quotations', path: '/staff/retail/quotations', label: 'Quotations', hint: 'Prices offered to a buyer until a date' },
  { screen: 'returns', path: '/staff/retail/returns', label: 'Customer returns', hint: 'Goods taken back from customers, and their credit notes' },
  { screen: 'purchaseOrders', path: '/staff/retail/purchase-orders', label: 'Purchase orders', hint: 'Order from a supplier, then receive what arrives' },
  { screen: 'goodsReceived', path: '/staff/retail/goods-received', label: 'Goods received', hint: 'Deliveries from suppliers, with or without an order' },
  { screen: 'supplierBills', path: '/staff/retail/supplier-bills', label: 'Supplier invoices', hint: 'What suppliers have billed you for the goods received' },
  { screen: 'supplierPayments', path: '/staff/retail/supplier-payments', label: 'Supplier payments', hint: 'Money paid to suppliers, and what each payment cleared' },
  { screen: 'supplierPayables', path: '/staff/retail/supplier-payables', label: WORDS.whatIOweSuppliers, hint: 'What each supplier is owed for stock bought on credit, with a total' },
  { screen: 'landedCosts', path: '/staff/retail/landed-costs', label: 'Landed costs', hint: 'Freight, duty and clearing, added to what the goods cost' },
  { screen: 'supplierCredits', path: '/staff/retail/supplier-credits', label: 'Supplier credit notes', hint: 'Goods sent back to a supplier, or money taken off an invoice' },
  { screen: 'branchRoles', path: '/staff/retail/branch-roles', label: 'Branch roles', hint: 'Which branches are stores and which are shops' },
  { screen: 'settings', path: '/staff/retail/settings', label: 'Retail settings', hint: 'What kind of business, and the features you use' },
];

/**
 * The wholesale tools' pages (issue #424, ADR-092): price lists and customer prices, credit to shops, quotations, invoices and
 * delivery notes, and purchasing. The Retail page lists them under their own Wholesale heading, as the menu does; each is offered
 * only while its switch is on (SCREEN_CAPABILITY), so a business of shops only has none.
 */
export const WHOLESALE_SCREENS: readonly RetailScreen[] = [
  'priceLists', 'customerGroups', 'customerAccounts', 'customerAgeing', 'quotations', 'documents',
  'purchaseOrders', 'goodsReceived', 'supplierBills', 'landedCosts', 'supplierCredits',
];

/** The screens under Catalogue, in the order the Catalogue home lists them. */
export const CATALOGUE_LINKS: { screen: RetailScreen; path: string; label: string; hint: string }[] = [
  { screen: 'quickAdd', path: '/staff/retail/quick-add', label: 'Quick add', hint: 'An item, its prices and how many you have, in one tap' },
  { screen: 'products', path: '/staff/retail/catalogue/products', label: 'Items', hint: 'Add or change an item, change its price' },
  { screen: 'categories', path: '/staff/retail/catalogue/categories', label: 'Categories', hint: 'Group your items and add new ones inside a category' },
  { screen: 'units', path: '/staff/retail/catalogue/units', label: 'Units', hint: 'Piece, roll, kilogram and so on' },
  { screen: 'suppliers', path: '/staff/retail/catalogue/suppliers', label: 'Suppliers', hint: 'Who you buy from' },
  { screen: 'labels', path: '/staff/retail/catalogue/labels', label: 'Barcode labels', hint: 'Print labels with a barcode for your items' },
];

/**
 * The screens the session may use. With `sells` false (every branch it can sell at is a store) the
 * sales screen is left out, so a user whose branches are stores starts from the stock screens.
 */
export function screensFor(me: Pick<Me, 'permissions' | 'module_capabilities'>, opts: { sells?: boolean } = {}) {
  return SCREENS.filter((s) => !INSIDE_A_PAGE.has(s.screen) && pageOpens(me, s.screen) && (opts.sells !== false || s.screen !== 'sale'));
}

/**
 * Issue #1889: one page for each question, with the pages that answered it in other ways as views inside it (page-views.tsx). The
 * page is a row (menu, Retail page, feature search) when the person may use any of its views; each view keeps its own screen, so its
 * own rights, and a view the person may not use is not offered.
 */
export const VIEWS_OF: Partial<Record<RetailScreen, readonly RetailScreen[]>> = {
  evaluation: ['evaluation', 'valuation'],
  creditSales: ['creditSales', 'creditControl'],
};

/**
 * Pages of who owes whose work could not move into a view without loss (issue #1889): the list of every customer (add one, change a phone
 * or a price list), the accounts with their limits and terms, and the ageing of every customer with its search and file. Each keeps its
 * address and rights and is a link row on a view of Customers who owe, and a feature search entry, never a menu row.
 */
export const STEP_OF: Partial<Record<RetailScreen, RetailScreen>> = {
  buyers: 'creditSales', customerAccounts: 'creditSales', customerAgeing: 'creditSales',
};

/** The screens that are a view or a step of another page, so never a row of their own. */
export const INSIDE_A_PAGE: ReadonlySet<RetailScreen> = new Set<RetailScreen>([
  ...Object.entries(VIEWS_OF).flatMap(([page, views]) => (views ?? []).filter((v) => v !== page)),
  ...(Object.keys(STEP_OF) as RetailScreen[]),
]);

/** The person may open the page of `screen`: one of its views, or the screen itself. */
export function pageOpens(me: Pick<Me, 'permissions' | 'module_capabilities'>, screen: RetailScreen): boolean {
  return (VIEWS_OF[screen] ?? [screen]).some((s) => canUse(me, s));
}

// JUSTIFICATION-A3: issue #1026 needs one new piece of data (which group of the Retail page a screen sits under); no
// existing list carries it, so this is the smallest addition that does.
export type RetailHomeGroupId = 'sell' | 'stock' | 'buying' | 'money' | 'reports' | 'controls';

export const HOME_GROUPS: { id: RetailHomeGroupId; label: string }[] = [
  { id: 'sell', label: 'Sell and sales' },
  { id: 'stock', label: 'Stock' },
  { id: 'buying', label: 'Buying' },
  { id: 'money', label: 'Money' },
  { id: 'reports', label: 'Reports' },
  { id: 'controls', label: 'Controls' },
];

// A screen of WHOLESALE_SCREENS never reaches a HOME_GROUP entry at all (homeGroupOf returns before the lookup), so it
// is tagged 'wholesale' here rather than borrowing one of the six page groups: a review of issue #1026 found that
// borrowing read as a false claim that, say, Price lists sits under Money (it never renders there; WHOLESALE_SCREENS
// decides first and gives it the page's own Wholesale heading instead). 'wholesale' exists only so the Record below can
// be full, not partial, over every RetailScreen: TypeScript refuses to compile once a new RetailScreen is added above
// without a tag picked for it here, so homeGroupOf never falls back silently.
const HOME_GROUP: Record<RetailScreen, RetailHomeGroupId | 'wholesale'> = {
  sale: 'sell', salesHistory: 'sell', orders: 'sell', ordersReport: 'sell', returns: 'sell',
  stock: 'stock', pricesAndStock: 'stock', stocktake: 'stock', usage: 'stock', transfer: 'stock', transfers: 'stock', stockByLocation: 'stock', inTransit: 'stock',
  valuation: 'stock', stockHealth: 'stock', quickAdd: 'stock', catalogue: 'stock',
  products: 'stock', categories: 'stock', units: 'stock', buyers: 'money', importer: 'stock', labels: 'stock', shopSetup: 'stock',
  restock: 'buying', supplierPayments: 'buying', suppliers: 'buying',
  savings: 'money', banking: 'money', expenses: 'money', withdrawals: 'money', advances: 'money', cashSummary: 'money', closeDay: 'money', supplierPayables: 'money', creditSales: 'money', creditControl: 'money',
  profit: 'reports', salesAnalysis: 'reports', margins: 'reports', evaluation: 'reports', bankingReport: 'reports', expensesReport: 'reports', eveningReport: 'money',
  // Issue #1145: never a tile or a menu row (reached from a delivery's note and from search); 'stock' only so the Record stays full.
  pricesToCheck: 'stock',
  // Issue #1150: never a tile (a link row on Purchase orders and search); 'wholesale' only so the Record stays full.
  reorder: 'wholesale',
  // Issue #1142: never a tile (each is its list's Add button); 'money' only so the Record stays full.
  recordSavings: 'money', recordBanking: 'money', recordExpense: 'money', recordWithdrawal: 'money', recordAdvance: 'money', repayAdvance: 'money',
  // Issue #1146: never a tile either (the small Why? of a day opens it).
  cashWhy: 'money',
  momoMatch: 'money',
  // Issue #1151: never a tile; reached from Credit control's link row and from search.
  creditCollector: 'money',
  // Issue #1207: never a tile; reached from the Categories page's link row and from search.
  tidyNames: 'stock',
  controls: 'controls', expenseSetup: 'controls', settings: 'controls', branchRoles: 'controls',
  priceLists: 'wholesale', customerGroups: 'wholesale', customerAccounts: 'wholesale', customerAgeing: 'wholesale', documents: 'wholesale', quotations: 'wholesale',
  purchaseOrders: 'wholesale', goodsReceived: 'wholesale', supplierBills: 'wholesale', landedCosts: 'wholesale', supplierCredits: 'wholesale',
};

/**
 * The group of the Retail page (and the phone's Retail tab) `screen` sits under, grouped like the shop's own menu (issue
 * #1026). A screen of WHOLESALE_SCREENS has none here (it keeps its own Wholesale heading instead); the Money group is
 * exactly the screens of MONEY_SCREENS, so the two can never drift apart; everything else is HOME_GROUP, a full Record
 * so a screen can never go uncategorised without failing to compile.
 */
export function homeGroupOf(screen: RetailScreen): RetailHomeGroupId | undefined {
  if (WHOLESALE_SCREENS.includes(screen)) return undefined;
  if (MONEY_SCREENS.includes(screen)) return 'money';
  const group = HOME_GROUP[screen];
  return group === 'wholesale' ? undefined : group;
}

/** Issue #1161 (ADR-174): every item is added with its buying price, so only someone who may see profit adds items. */
export const ADD_NEEDS_COST = 'Only someone who sees the profit can add items. Ask the owner.';

/** Issue #1161: may make new items: the catalogue permission and the profit permission, as the server checks it. */
export function mayAddItems(me: Pick<Me, 'permissions'>): boolean {
  return holds(me, 'retail.catalogue.manage') && holds(me, 'retail.profit.read');
}
