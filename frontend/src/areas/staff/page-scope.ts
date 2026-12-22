import type { Me } from '../../api/client';
import { WORDS } from '../../app/glossary';
import { ALL_BRANCHES, branchLabel } from '../../auth/branch';
import { branchesWhere } from './retail/permissions';

// Which shops the figures of a page cover (issue #1401, docs/ui-rules.md rule 53). Most pages follow the shop chosen at the top. A
// page listed here never does: its route sends no branch, so its figures are of every shop the person may read, and the picker's
// place says that instead of naming one shop. The picker and the line beside each total (covers.tsx) both read `placeOf`, so they
// cannot disagree. covers-guard.test.ts fails when a page that ignores the chosen shop is missing.

interface AllShopsPage {
  path: RegExp;
  /** The permission whose branches the server reads the page over; without one, every branch of the session. */
  reads?: string;
  /** A lender says branches, a shop says shops. */
  word?: 'branches';
}

const retail = (path: string, reads?: string): AllShopsPage => ({ path: new RegExp(`^/staff/retail/${path}/?$`), reads });
const one = '(?!new/?$)[^/]+';

export const ALL_SHOPS_PAGES: readonly AllShopsPage[] = [
  retail('evening-report', 'retail.profit.read'),
  retail('evaluation', 'retail.profit.read'),
  retail('credit-collector', 'retail.credit.manage'),
  retail(`accounts(/${one})?`, 'retail.sale.read'),
  retail('catalogue/buyers', 'retail.sale.read'),
  retail('returns', 'retail.sale.return'),
  retail('supplier-payables', 'retail.payable.manage'),
  retail(`suppliers/${one}/statement`, 'retail.payable.manage'),
  retail('supplier-payments', 'retail.payable.manage'),
  retail('supplier-bills', 'retail.payable.manage'),
  retail('supplier-credits', 'retail.payable.manage'),
  retail('purchase-orders', 'retail.purchase.create'),
  retail('goods-received', 'retail.purchase.create'),
  retail('landed-costs', 'retail.payable.manage'),
  retail('stock-by-location', 'retail.stock.read'),
  retail('in-transit', 'retail.stock.read'),
  retail(`items/${one}`, 'retail.stock.read'),
  retail('reorder', 'retail.purchase.create'),
  { path: /^\/staff\/lending\/performance\/?$/, reads: 'lending.reports.portfolio', word: 'branches' },
  { path: /^\/staff\/lending\/existing-loans\/?$/, reads: 'lending.loans.read', word: 'branches' },
  { path: /^\/staff\/payments\/(unallocated|reconciliation)\/?$/, reads: 'core.payments.read', word: 'branches' },
];

type Session = Pick<Me, 'all_branches' | 'branches' | 'permission_scopes'>;

/** Every shop the session reads with `reads`, in words: "All shops", "Your shops" for some of them, or the one shop's own name. */
export function allPlaces(me: Session, reads?: string, word: 'shops' | 'branches' = 'shops'): string {
  const branches = me.branches ?? [];
  const seen = reads ? branchesWhere(me, reads) : branches;
  if (seen.length === 1) return branchLabel(seen[0]);
  const scope = reads ? me.permission_scopes?.[reads] : undefined;
  if (!(scope ? scope.all_branches : me.all_branches)) return `Your ${word}`;
  return word === 'branches' ? WORDS.allBranches : WORDS.allShops;
}

/** What the page at `path` covers when it never follows the chosen shop, else null: the picker stays. */
export function alwaysCovers(me: Session, path: string | undefined): string | null {
  // A business of one shop has nothing to choose, and the shop's own name is already right.
  if ((me.branches ?? []).length < 2) return null;
  const page = ALL_SHOPS_PAGES.find((p) => p.path.test(path ?? ''));
  return page ? allPlaces(me, page.reads, page.word) : null;
}

/** The shops the figures of the page at `path` cover, in the words of the page's own trade. */
export function placeOf(me: Session, branch: string | null, path: string | undefined, word?: 'shops' | 'branches'): string {
  const always = alwaysCovers(me, path);
  if (always) return always;
  if (branch !== ALL_BRANCHES) return branchLabel((me.branches ?? []).find((b) => b.id === branch));
  return allPlaces(me, undefined, word ?? (/^\/staff\/(lending|insights|payments)/.test(path ?? '') ? 'branches' : 'shops'));
}
