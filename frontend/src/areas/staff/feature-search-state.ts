import type { Me } from '../../api/client';
import { foldText } from '../../app/ui/fold';
import { mayCreateMember } from './lending/member-permissions';
import { mayApply, showPerformance } from './lending/permissions';
import { staffAreas } from './menu';
import { ALL_CUSTOMERS, CATALOGUE_LINKS, LOW_STOCK, MINIMUM_PROFIT, canUse, maySetMinimumProfit, screensFor, showRetail } from './retail/permissions';
import { moneyLinks } from './tabs';
import { canManageUsers } from './users/state';

// Feature search (issue #551, owner decision D17): type what you want to do and go straight to the screen. The entries come from
// the same sources as the menu (staffAreas, the retail SCREENS and CATALOGUE_LINKS through canUse, the Money page's links), so a
// screen the session may not open, or whose module or capability is off, is never in the list: there is no second permission
// list here. Each entry carries its glossary name (#548) and the everyday words people type for it, in English and Luganda.
// The synonyms are only matched, never shown, so a word the glossary bans ('restock') may stand here: glossary.test.ts reads
// SYNONYMS and every `synonyms` property of this file, and of no other, as match-only.

export interface Feature {
  to: string;
  /** The name shown, from the menu or the glossary. */
  label: string;
  /** The line under the name, from the menu's own hint. */
  hint?: string;
  /** Issue #1083: the address's search the screen opens with, as the menu row's own (Cartons and boxes opens Items with packs=yes). */
  search?: Record<string, string>;
  /** Issue #1241: the section of the page it opens (Business set-up's #your-data). */
  hash?: string;
  /** Words that find it but never show. */
  synonyms: readonly string[];
}

/** The everyday words of each screen, by its path. A screen with none is still found by its name and hint. */
export const SYNONYMS: Record<string, readonly string[]> = {
  '/staff': ['home', 'dashboard', 'start', 'today'],
  '/staff/my-requests': ['approval', 'waiting', 'sent for approval', 'cancel my request', 'pending', 'refused'],
  '/staff/approvals': ['approve', 'approval', 'inbox', 'pending', 'second person'],
  '/staff/setup/approvals': ['approval rules', 'approval limit', 'second person', 'maker checker', 'threshold'],
  '/staff/lending': ['loan', 'borrow', 'borrower', 'application', 'repayment', 'disburse'],
  '/staff/agency': ['agent banking', 'bank agent', 'float', 'mobile money', 'mobile money agent', 'agent float', 'deposits and withdrawals', 'cash and float', 'short', 'over', 'commission', 'morning count', 'evening count'],
  '/staff/lending/requests': ['loan request', 'online', 'link', 'apply online', 'ask for a loan', 'website'],
  '/staff/lending/members': ['member', 'client', 'borrower', 'register'],
  '/staff/lending/collateral': ['collateral', 'security', 'pledge'],
  '/staff/lending/savings': ['save', 'savings', 'deposit', 'tereka', 'okutereka'],
  '/staff/lending/investments': ['invest', 'investment', 'investor'],
  '/staff/lending/momo': ['momo', 'mobile money', 'airtel', 'mtn', 'statement', 'match payments', 'repayment check'],
  '/staff/insights': ['insights', 'charts', 'trends', 'performance'],
  '/staff/assistant': ['ai', 'assistant', 'advisor', 'brief'],
  '/staff/reports': ['report', 'export', 'download'],
  '/staff/retail': ['retail', 'shop', 'dduuka'],
  '/staff/sms': ['sms', 'text message', 'message', 'wording'],
  '/staff/payments': ['mobile money', 'momo', 'airtel', 'mtn', 'card', 'payment', 'ssente'],
  '/staff/users': ['staff', 'users', 'staff users', 'user', 'people', 'employee', 'worker', 'team', 'role', 'abakozi'],
  '/staff/notifications': ['notification', 'alert', 'install', 'app'],
  '/staff/whats-new': ['new', 'news', 'changes', 'changed', 'update', 'updates', 'latest'],
  '/staff/feedback': ['feedback', 'idea', 'problem', 'question', 'complain', 'support'],
  '/staff/help': ['help', 'ask', 'ask bms', 'question', 'how do i', 'how to', 'guide', 'instructions', 'answers'],
  '/staff/setup': ['setup', 'set up', 'settings', 'business name', 'logo', 'colour', 'color'],
  // Issue #1241: Download all my data, the Your data section of Business set-up.
  '/staff/setup#your-data': ['export', 'excel', 'backup', 'back up', 'download data', 'download my data', 'sheets', 'spreadsheet', 'copy of my data', 'workbook'],
  '/staff/retail/sale': ['sell', 'sale', 'record a sale', 'till', 'checkout', 'receipt', 'tunda', 'okutunda'],
  // Issue #1889: Customers who owe holds Credit sales and Credit control as views; their names and words still find it.
  '/staff/retail/credit-sales': ['credit', 'owe', 'debt', 'debtor', 'unpaid', 'pay later', 'bbanja', 'ebbanja', 'credit sales', 'credit control', 'late', 'overdue', 'collect', 'customer', 'customers who owe'],
  '/staff/retail/sales': ['sales', 'history', 'sold', 'receipts', 'void', 'cancel a sale'],
  '/staff/retail/orders': ['order', 'whatsapp', 'instagram', 'facebook', 'delivery', 'deliver', 'phone order'],
  '/staff/retail/orders-report': ['delivery', 'fee', 'cancelled', 'cancellation'],
  '/staff/retail/restock': ['buy', 'purchase', 'restock', 'supplier', 'goods in', 'new stock', 'gula', 'okugula'],
  '/staff/retail/usage': ['use', 'used', 'damage', 'broken', 'spoilt', 'expired', 'lost', 'write off'],
  '/staff/retail/stock': ['stock', 'shelf', 'inventory', 'quantity', 'how many', 'low stock', 'ebintu'],
  // Issue #1384: the owner says cost price; the screens say buying price.
  '/staff/retail/prices-and-stock': ['cost price', 'buying price', 'selling price', 'price list', 'prices', 'item prices', 'quantity', 'quantity available', 'how much', 'how many', 'bbeeyi'],
  '/staff/retail/quick-add': ['quick add', 'add item', 'new item', 'add stock', 'how many i have', 'quick', 'yongera'],
  // Issue #870: Import items is where many items are added at once, typed, pasted or from a file.
  '/staff/retail/catalogue/import': ['add many', 'many items', 'import', 'list', 'paste', 'excel', 'sheets', 'whatsapp list', 'bulk'],
  '/staff/retail/stocktake': ['count', 'stock take', 'stocktake', 'check stock', 'audit', 'bala', 'okubala'],
  '/staff/retail/transfer': ['move', 'transfer', 'send stock', 'branch', 'store'],
  '/staff/retail/stock-by-location': ['store', 'shop', 'location', 'where', 'warehouse'],
  '/staff/retail/transfers': ['move', 'transfer', 'sent', 'moved'],
  '/staff/retail/in-transit': ['transit', 'dispatch', 'receive', 'arriving'],
  '/staff/retail/profit': ['profit', 'gain', 'earnings', 'amagoba', 'magoba'],
  '/staff/retail/evening-report': ['evening', 'close', 'end of day', 'whatsapp', 'daily report', 'all shops', 'summary'],
  '/staff/retail/sales-analysis': ['analysis', 'best sellers', 'report', 'seller'],
  '/staff/retail/margins': ['margin', 'markup', 'price change', 'profit'],
  '/staff/retail/stock-health': ['reorder', 'dead stock', 'slow', 'running out', 'low stock'],
  // Issue #1889: Stock value is a view of this page now; its name and words still find it.
  '/staff/retail/evaluation': ['evaluation', 'business evaluation', 'worth', 'profit', 'net worth', 'stock value', 'value', 'cost'],
  '/staff/retail/controls': ['controls', 'void', 'fraud', 'theft', 'cancelled', 'price changed', 'written off'],
  '/staff/retail/catalogue': ['catalogue', 'catalog', 'item', 'product', 'list'],
  '/staff/retail/banking': ['bank', 'deposit', 'banked'],
  '/staff/retail/savings': ['save', 'savings', 'set aside', 'tereka', 'okutereka'],
  '/staff/retail/expenses': ['expense', 'spend', 'spent', 'spending', 'costs', 'bills', 'rent', 'transport'],
  '/staff/retail/withdrawals': ['withdraw', 'withdrawal', 'cash out', 'take out'],
  '/staff/retail/advances': ['advance', 'salary advance', 'repay'],
  '/staff/retail/close-day': ['close', 'closing', 'close the shop', 'end of day', 'evening', 'till', 'left to do', 'ggalawo', 'okuggalawo'],
  '/staff/retail/cash-summary': ['cash', 'cash summary', 'till', 'takings', 'ssente', 'sente'],
  // Issue #1147: Check mobile money.
  '/staff/retail/cash-summary/momo': ['momo', 'mobile money', 'airtel money', 'mtn', 'momo statement', 'sms', 'payments received'],
  '/staff/retail/banking-report': ['bank', 'unbanked', 'expected'],
  '/staff/retail/expenses-report': ['expense', 'spending', 'spend'],
  '/staff/retail/expense-lists': ['expense', 'category', 'setup'],
  '/staff/retail/price-lists': ['price', 'wholesale', 'discount'],
  '/staff/retail/customer-groups': ['group', 'wholesale', 'customer type'],
  '/staff/retail/documents': ['document', 'invoice', 'delivery note', 'print', 'pdf'],
  '/staff/retail/quotations': ['quote', 'quotation', 'estimate', 'proforma'],
  '/staff/retail/returns': ['return', 'refund', 'take back', 'credit note', 'exchange'],
  '/staff/retail/purchase-orders': ['order from supplier', 'purchase order', 'buy'],
  '/staff/retail/goods-received': ['received', 'delivery', 'goods in', 'grn'],
  '/staff/retail/supplier-bills': ['bill', 'supplier invoice'],
  '/staff/retail/supplier-payments': ['pay supplier', 'supplier payment', 'paid'],
  '/staff/retail/supplier-payables': ['owe suppliers', 'payables', 'creditors', 'debt', 'supplier balance', 'credit supplier', 'what i owe'],
  '/staff/retail/landed-costs': ['freight', 'duty', 'clearing', 'transport', 'import'],
  '/staff/retail/supplier-credits': ['send back', 'return to supplier', 'credit note'],
  '/staff/retail/branch-roles': ['store', 'shop', 'branch', 'warehouse'],
  '/staff/retail/settings': ['settings', 'features', 'switch on', 'options', 'kind of business', 'wholesale', 'stores and shops'],
  '/staff/retail/catalogue/products': ['item', 'product', 'price', 'change price', 'ebintu'],
  // Issue #1083: the menu's Cartons and boxes, Items with the line that says a pack is added inside its item.
  '/staff/retail/catalogue/products?packs=yes': ['carton', 'box', 'pack', 'packet', 'bale', 'dozen', 'roll', 'sack', 'bag', 'crate', 'tray'],
  '/staff/retail/catalogue/categories': ['category', 'group'],
  '/staff/retail/catalogue/units': ['unit', 'piece', 'kg', 'kilogram', 'measure'],
  '/staff/retail/catalogue/suppliers': ['supplier', 'vendor', 'wholesaler'],
  '/staff/retail/catalogue/labels': ['barcode', 'label', 'sticker', 'print'],
};

/**
 * The main actions that are a step inside a screen, each opened by the check its screen already makes. Add an item needs the
 * categories screen, whose check includes retail.catalogue.manage, the permission the Add an item button in a category asks for.
 */
export const ACTIONS: { to: string; hash?: string; label: string; hint: string; may: (me: Me) => boolean; synonyms: readonly string[] }[] = [
  {
    to: '/staff/retail/catalogue/categories',
    label: 'Add an item',
    hint: 'Open a category, then tap Add an item',
    may: (me) => showRetail(me) && canUse(me, 'categories'),
    synonyms: ['new item', 'add product', 'new product', 'create item'],
  },
  // Issue #1142 (review of #1143): each money form is a page of its own behind its list's main button, so search finds it by name.
  { to: '/staff/retail/expenses/new', label: 'Add expense', hint: 'Record money spent', may: (me) => showRetail(me) && canUse(me, 'recordExpense'), synonyms: ['add expense', 'record expense', 'new expense', 'spend'] },
  { to: '/staff/retail/banking/new', label: 'Add banking', hint: 'Record cash taken to the bank', may: (me) => showRetail(me) && canUse(me, 'recordBanking'), synonyms: ['add banking', 'record banking', 'bank cash', 'deposit'] },
  { to: '/staff/retail/savings/new', label: 'Add savings', hint: 'Set money aside for a day', may: (me) => showRetail(me) && canUse(me, 'recordSavings'), synonyms: ['add savings', 'record savings', 'save', 'set aside'] },
  { to: '/staff/retail/withdrawals/new', label: 'Add withdrawal', hint: 'Record cash taken out of the bank', may: (me) => showRetail(me) && canUse(me, 'recordWithdrawal'), synonyms: ['add withdrawal', 'record withdrawal', 'cash out'] },
  { to: '/staff/retail/advances/new', label: 'New advance', hint: 'Pay out an advance', may: (me) => showRetail(me) && canUse(me, 'recordAdvance'), synonyms: ['new advance', 'add advance', 'record advance', 'salary advance'] },
  { to: '/staff/retail/advances/repay', label: 'Repay an advance', hint: 'Take money back on an advance', may: (me) => showRetail(me) && canUse(me, 'repayAdvance'), synonyms: ['repay', 'repayment', 'pay back'] },
  // Issue #1865: no menu row; a part of Retail settings, which asks for its own permission on top, and a link on Prices and stock.
  { ...MINIMUM_PROFIT, hint: 'The least a sale may bring, by what the item cost', may: (me) => showRetail(me) && maySetMinimumProfit(me), synonyms: ['minimum price', 'lowest price', 'least price', 'least profit', 'smallest profit', 'price floor', 'too low'] },
  // Issue #1866: no menu row; a part of Retail settings, whose permission it shares, and a line on My stock's Low stock.
  { ...LOW_STOCK, hint: 'When an item counts as low', may: (me) => showRetail(me) && canUse(me, 'settings'), synonyms: ['low stock', 'running out', 'reorder', 'reorder level', 'minimum stock', 'stock alert', 'low'] },
  // Issue #1145 (ADR-171): no menu row; a step of Margins (its link row), which its two permissions always open, and of a delivery's note.
  { to: '/staff/retail/prices-to-check', label: 'Prices to check', hint: 'Items selling below cost or the minimum profit', may: (me) => showRetail(me) && canUse(me, 'pricesToCheck'), synonyms: ['below cost', 'loss', 'cost went up', 'new price', 'minimum profit'] },
  // Issue #1150 (ADR-177): no menu row; a link row on Purchase orders, whose permission and switch it shares.
  { to: '/staff/retail/reorder', label: 'Running out', hint: 'Items that run out before the next delivery, and the orders to send', may: (me) => showRetail(me) && canUse(me, 'reorder'), synonyms: ['reorder', 'running out', 'order more', 'supplier order', 'whatsapp order'] },
  // Issue #1151 (ADR-179): no menu row; a step of Credit control (its link row), which the owner always opens.
  // Issue #1889: no menu row; pages kept whole beside the views of Customers who owe (its link rows), each under its own screen's check.
  { to: '/staff/retail/catalogue/buyers', label: ALL_CUSTOMERS, hint: 'Add a customer, change a phone or a price list', may: (me) => showRetail(me) && canUse(me, 'buyers'), synonyms: ['customer', 'add customer', 'new customer', 'buyer', 'phone', 'customer list'] },
  { to: '/staff/retail/accounts', label: 'Customer accounts', hint: 'Credit limits, statements and payments from customers', may: (me) => showRetail(me) && canUse(me, 'customerAccounts'), synonyms: ['account', 'credit limit', 'statement', 'terms', 'owe', 'credit to shops', 'wholesale'] },
  { to: '/staff/retail/customer-ageing', label: 'Customer ageing', hint: 'What each customer who owes has to pay, by how late it is', may: (me) => showRetail(me) && canUse(me, 'customerAgeing'), synonyms: ['ageing', 'aging', 'late', 'overdue', 'owe', 'debt'] },
  { to: '/staff/retail/credit-collector', label: 'Collect credit', hint: 'Remind buyers who owe and track their promises', may: (me) => showRetail(me) && canUse(me, 'creditCollector'), synonyms: ['remind', 'reminder', 'chase', 'promise to pay', 'debtors', 'collect debt'] },
  // Issue #1207 (ADR-186): no menu row; a link row on Categories, whose permissions the owner always holds.
  { to: '/staff/retail/catalogue/tidy-names', label: 'Tidy my names', hint: 'Merge duplicate categories and tidy item names', may: (me) => showRetail(me) && canUse(me, 'tidyNames'), synonyms: ['tidy names', 'duplicate category', 'merge categories', 'spelling', 'rename items', 'clean up names'] },
  { to: '/staff/users/new', label: 'Invite someone', hint: 'Add a member of staff', may: canManageUsers, synonyms: ['invite', 'add staff', 'new user', 'add user', 'abakozi'] },
  { to: '/staff/lending/members/new', label: 'Add a member', hint: 'Register a new member', may: (me) => mayCreateMember(me), synonyms: ['new member', 'register', 'join'] },
  { to: '/staff/lending/applications/new', label: 'New loan application', hint: 'Start a loan for a member', may: (me) => mayApply(me), synonyms: ['apply', 'new loan', 'loan application', 'borrow'] },
  // Issue #1256 (ADR-199): no menu row; a link on Home's Lending card and a tile on Reports, under the same permission.
  { to: '/staff/lending/performance', label: 'How my lending is doing', hint: 'Money out on loan, income made and what is left after costs', may: (me) => showPerformance(me), synonyms: ['lending performance', 'loan book', 'interest made', 'income', 'profit', 'net income', 'portfolio'] },
];

/**
 * Every screen and main action the session may open, each once. `sells` is useSells, as for the menu. The retail screens come
 * first with their menu names (Buy stock, Count stock, Customers who owe), then the Money page's links, then the menu's areas,
 * How do I...? among them (its line speaks of Ask BMS while `ask`, useAskEnabled, says the business has it on; issue #603).
 */
export function featuresFor(me: Me, { sells, ask = false }: { sells: boolean; ask?: boolean }): Feature[] {
  const retail = showRetail(me);
  const screens = retail ? screensFor(me, { sells }) : [];
  const catalogue = retail ? CATALOGUE_LINKS.filter((l) => canUse(me, l.screen)) : [];
  const found: Omit<Feature, 'synonyms'>[] = [
    ...screens.map((s) => ({ to: s.path, label: s.label, hint: s.hint })),
    ...catalogue.map((l) => ({ to: l.path, label: l.label, hint: l.hint })),
    ...moneyLinks(me).map((l) => ({ to: l.to, label: l.label, hint: l.hint })),
    ...staffAreas(me, { sells, ask }).map((a) => ({ to: a.to, label: a.label, hint: a.hint, search: a.search, hash: a.hash })),
  ];
  const seen = new Set<string>();
  const features: Feature[] = [];
  for (const f of found) {
    // Issue #1083: a page with its own search is its own entry, so Cartons and boxes (Items with packs=yes) stays beside Items.
    const key = featureKey(f);
    if (seen.has(key)) continue;
    seen.add(key);
    features.push({ ...f, synonyms: SYNONYMS[key] ?? [] });
  }
  for (const a of ACTIONS) if (a.may(me)) features.push({ to: a.to, ...(a.hash ? { hash: a.hash } : {}), label: a.label, hint: a.hint, synonyms: a.synonyms });
  return features;
}

/**
 * The path of a feature with its search and section, `/staff/retail/catalogue/products?packs=yes` or `/staff/setup#your-data`:
 * what makes it one entry, and its SYNONYMS key.
 */
export function featureKey({ to, search, hash }: Pick<Feature, 'to' | 'search' | 'hash'>): string {
  const query = new URLSearchParams(search).toString();
  return `${query === '' ? to : `${to}?${query}`}${hash ? `#${hash}` : ''}`;
}

/** The words of a text, folded (no case, no accents), split at anything that is not a letter or a digit. */
const wordsOf = (text: string): string[] => foldText(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when every typed word starts some word of `words`. */
const covers = (words: string[], typed: string[]) => typed.every((t) => words.some((w) => w.startsWith(t)));

/**
 * The features that match what was typed, best first: every typed word must start a word of the name, the hint or a synonym.
 * A name that starts with the whole term comes first, then names that hold every word, then synonyms, then hints; ties keep the
 * order of featuresFor. Nothing typed matches nothing, as results show only while typing.
 */
export function findFeatures(features: Feature[], term: string): Feature[] {
  const typed = wordsOf(term);
  if (typed.length === 0) return [];
  const whole = typed.join(' ');
  const ranked: { feature: Feature; rank: number; at: number }[] = [];
  features.forEach((feature, at) => {
    const label = wordsOf(feature.label);
    const synonyms = [...label, ...feature.synonyms.flatMap(wordsOf)];
    const all = [...synonyms, ...wordsOf(feature.hint ?? '')];
    // "stock" is My stock before Stock moves.
    const name = label[0] === 'my' && label.length > 1 ? label.slice(1) : label;
    const rank = label.join(' ').startsWith(whole) || name.join(' ').startsWith(whole) ? 0 : covers(label, typed) ? 1 : covers(synonyms, typed) ? 2 : covers(all, typed) ? 3 : -1;
    if (rank >= 0) ranked.push({ feature, rank, at });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.at - b.at).map((r) => r.feature);
}
