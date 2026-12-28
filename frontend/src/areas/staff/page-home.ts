import { keyOf } from '../../components/side-menu';

// Which page a page belongs to (issue #1505), so the side menu always lights a row and the phone's tabs light the same tab for every
// page of one group: the expenses report belongs to Expenses, a supplier's payments to What I owe suppliers. Only a page whose address
// does not already say so is listed (/staff/retail/expenses/new is under Expenses as it is). No screen is loaded here.

const RETAIL = '/staff/retail';
const LENDING = '/staff/lending';
const CASH_BOOK = `${RETAIL}/cash-summary`;
const EXPENSES = `${RETAIL}/expenses`;
const CREDIT = `${RETAIL}/credit-sales`;
const OWED = `${RETAIL}/supplier-payables`;
const PURCHASES = `${RETAIL}/purchase-orders`;

/** Each page and the page it belongs to; the pages under it (a detail page, a form) go with it. */
export const PAGE_HOME: Readonly<Record<string, string>> = {
  '/staff/money': CASH_BOOK,
  [`${RETAIL}/banking`]: CASH_BOOK,
  [`${RETAIL}/banking-report`]: CASH_BOOK,
  [`${RETAIL}/close-day`]: CASH_BOOK,
  [`${RETAIL}/withdrawals`]: CASH_BOOK,
  [`${RETAIL}/evening-report`]: CASH_BOOK,
  [`${RETAIL}/expenses-report`]: EXPENSES,
  [`${RETAIL}/expense-lists`]: EXPENSES,
  [`${RETAIL}/credit-control`]: CREDIT,
  [`${RETAIL}/credit-collector`]: CREDIT,
  // Issue #1510: every page of what customers owe lights the same tab, whichever name it has in the menu.
  [`${RETAIL}/catalogue/buyers`]: CREDIT,
  [`${RETAIL}/accounts`]: CREDIT,
  [`${RETAIL}/supplier-payments`]: OWED,
  [`${RETAIL}/goods-received`]: PURCHASES,
  [`${RETAIL}/supplier-bills`]: PURCHASES,
  [`${RETAIL}/landed-costs`]: PURCHASES,
  [`${RETAIL}/supplier-credits`]: PURCHASES,
  [`${RETAIL}/reorder`]: PURCHASES,
  [`${RETAIL}/restocks`]: `${RETAIL}/restock`,
  [`${RETAIL}/transfers`]: `${RETAIL}/transfer`,
  [`${RETAIL}/in-transit`]: `${RETAIL}/transfer`,
  [`${RETAIL}/customer-ageing`]: `${RETAIL}/accounts`,
  [`${RETAIL}/customer-groups`]: `${RETAIL}/price-lists`,
  '/staff/payments/unallocated': '/staff/payments',
  '/staff/payments/reconciliation': '/staff/payments',
  [`${LENDING}/collateral`]: `${LENDING}/members`,
  [`${LENDING}/momo`]: LENDING,
  [`${LENDING}/performance`]: LENDING,
};

/** The pages the menu names nowhere in its list: they light their own control (the help button, Notifications in the foot). */
const OWN_CONTROL = ['/staff/help', '/staff/feedback', '/staff/notifications', '/staff/whats-new'];

export const pathIn = (pathname: string, page: string) => pathname === page || pathname.startsWith(`${page}/`);

/** No row is lit: said out loud, so the menu does not fall back to the router's own match. */
const NO_ROW = '';

const clean = (pathname: string) => pathname.replace(/(.)\/+$/, '$1');

/** `pathname`, then the page it belongs to, and that one's own. */
export function withHomes(pathname: string): string[] {
  const chain = [clean(pathname)];
  for (let at = chain[0]; at !== undefined; ) {
    const from: string = at;
    const page = Object.keys(PAGE_HOME).filter((p) => pathIn(from, p)).sort((a, b) => b.length - a.length)[0];
    at = page === undefined ? undefined : PAGE_HOME[page];
    if (at === undefined || chain.includes(at)) break;
    chain.push(at);
  }
  return chain;
}

interface Row {
  to: string;
  exact?: boolean;
  search?: Record<string, string>;
  hash?: string;
}

/**
 * The one row of the menu that is lit, by its key: the row of the page itself or of the page it is under, else of the page it belongs
 * to, else the shop's (Retail), the loans' or Home. Never none on a page of the menu, and never two. `rows` are the rows this session
 * has, so a page whose own row it may not open lights the next one up.
 */
export function litRow(rows: Row[], place: { pathname: string; search?: Record<string, unknown>; hash?: string }): string {
  const here = clean(place.pathname);
  if (OWN_CONTROL.some((p) => pathIn(here, p))) {
    // In a list that names the page (How do I...? in the phone's drawer) it is that row; else no row, and its own control is lit.
    const own = rows.find((r) => r.to !== '/staff' && pathIn(here, r.to));
    return own ? keyOf(own) : NO_ROW;
  }
  const special = rows.find((r) => r.to === here && (r.hash !== undefined ? r.hash === place.hash : r.search !== undefined && Object.entries(r.search).every(([k, v]) => String(place.search?.[k]) === v)));
  if (special) return keyOf(special);
  const plain = rows.filter((r) => r.hash === undefined && r.search === undefined);
  for (const path of [...withHomes(here), pathIn(here, RETAIL) ? RETAIL : pathIn(here, LENDING) ? LENDING : '/staff', '/staff']) {
    const best = plain.filter((r) => (r.exact ? r.to === path : pathIn(path, r.to))).sort((a, b) => b.to.length - a.to.length)[0];
    if (best) return keyOf(best);
  }
  return NO_ROW;
}
