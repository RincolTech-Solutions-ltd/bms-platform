import type { Me } from '../../api/client';
import { branchLabel } from '../../auth/branch';
import { allOf, placesWord } from './covers-words';

// Which shops the figures of a page cover (issue #1401, docs/ui-rules.md rule 54). Most pages follow the shop chosen at the top. A
// page listed here never does: its route sends no branch, so its figures are of every shop the person may read, and the picker's
// place says that instead of naming one shop. The line beside each total is the answer's own (covers.tsx), and a page whose answer says
// what it covers tells the picker too. covers-guard.test.ts fails when a page that ignores the chosen shop is missing.

interface AllShopsPage {
  path: RegExp;
  /** The permission whose branches the server reads the page over; without one, every branch of the session. */
  reads?: string;
  /** The shops are chosen somewhere else, in the page's settings: only its answer knows them. */
  settled?: true;
}

const retail = (path: string, reads?: string, settled?: true): AllShopsPage => ({ path: new RegExp(`^/staff/retail/${path}/?$`), reads, settled });
const one = '(?!new/?$)[^/]+';

export const ALL_SHOPS_PAGES: readonly AllShopsPage[] = [
  retail('evening-report', 'retail.profit.read', true),
  retail('evaluation', 'retail.profit.read'),
  retail('credit-collector', 'retail.credit.manage'),
  retail(`accounts(/${one})?`, 'retail.sale.read'),
  retail('catalogue/buyers', 'retail.sale.read'),
  retail('credit-sales/pay/[^/]+', 'retail.sale.read'),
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
  retail('reorder', 'retail.purchase.create'),
  { path: /^\/staff\/lending\/performance\/?$/, reads: 'lending.reports.portfolio' },
  { path: /^\/staff\/lending\/requests(\/[^/]+)?\/?$/, reads: 'lending.loans.create' },
  { path: /^\/staff\/lending\/existing-loans\/?$/, reads: 'lending.loans.read' },
  { path: /^\/staff\/payments\/(unallocated|reconciliation)\/?$/, reads: 'core.payments.read' },
];

type Session = Pick<Me, 'all_branches' | 'branches' | 'permission_scopes'> & { modules?: string[]; closed_branches?: number };

/** Every shop the session reads with `reads`, as the server would filter it: "All shops", the one shop's own name, or "Your shops". */
export function allPlaces(me: Session, reads?: string): string {
  const branches = me.branches ?? [];
  const word = placesWord(me as Me);
  const scope = reads ? me.permission_scopes?.[reads] : undefined;
  if (scope ? scope.all_branches : me.all_branches) {
    // One open shop and a closed one: the closed one's money is in the figures too, so the open one's name alone would be untrue.
    return branches.length === 1 && !me.closed_branches ? branchLabel(branches[0]) : allOf(word);
  }
  const ids = scope?.branch_ids ?? branches.map((b) => b.id);
  return ids.length === 1 && branches.some((b) => b.id === ids[0]) ? branchLabel(branches.find((b) => b.id === ids[0])) : `Your ${word}`;
}

/** The shops what customers owe is counted over, inside a sentence: "all shops", "your shops", or the one shop's name. */
export const placesInText = (me: Session): string => allPlaces(me, 'retail.sale.read').replace(/^(All|Your) /, (word) => word.toLowerCase());

/**
 * What the page at `path` covers when it never follows the chosen shop, else null: the picker stays. `said` is what the page's own
 * answer covers, once it is in; the Evening report's shops are chosen in its settings, so nothing is claimed before.
 */
export function alwaysCovers(me: Session, path: string | undefined, said: string | null = null): string | null {
  const page = ALL_SHOPS_PAGES.find((p) => p.path.test(path ?? ''));
  if (!page) return (me.branches ?? []).length < 2 ? said : null;
  return said ?? (page.settled ? 'The shops of this report' : allPlaces(me, page.reads));
}

/** The shops of an export's `branch_id`, for the line of its sheet: every shop read, the one shop's name, or how many. Nothing where the export says no shop. */
export function placesOfExport(me: Session, params: Record<string, unknown>): string | undefined {
  if (!('branch_id' in params)) return undefined;
  const ids = params.branch_id;
  if (!Array.isArray(ids) || ids.length === 0) return allPlaces(me);
  if (ids.length > 1) return `${ids.length} ${placesWord(me as Me)}`;
  const one = (me.branches ?? []).find((b) => b.id === ids[0]);
  return one && branchLabel(one);
}
