import type { UsageLevel } from '../../../api/retail';
import { toggleGroup, type OpenGroups } from './sales-chain-state';

// The stock list and the restocks list grouped by a chain of levels (issue #350): the pure rules behind the screens. The same
// idea as the sales lists (sales-chain-state.ts, issue #341): an ordered list of levels the user chooses, groups opened one under
// another as path keys, and what was opened above a level travelling to the server as filters.

export type PurchaseChainLevel = 'branch' | 'year' | 'month' | 'supplier' | 'day' | 'category' | 'item' | 'variant';
export type StockLevelName = 'branch' | 'category';

/**
 * The order a new user starts with, which is also the order a dropped level goes back into. Issue #1139: the day comes straight
 * after the month, as on All sales, so a purchase is found by year, month and day; the supplier may follow the day.
 */
export const PURCHASE_ORDER: readonly PurchaseChainLevel[] = ['branch', 'year', 'month', 'day', 'supplier', 'category', 'item'];
/** With the size and colour of an item last (issue #384), offered only to a business that has an item with sizes and colours. */
export const PURCHASE_ALL: readonly PurchaseChainLevel[] = [...PURCHASE_ORDER, 'variant'];
/**
 * Issue #1397: with every shop chosen the categories come first, over all the shops, and the shops inside each; it was the shop,
 * then the category, so an opened shop's totals were read as the whole business's. An order a person chose is kept as it is.
 */
export const STOCK_ORDER: readonly StockLevelName[] = ['category', 'branch'];

export const PURCHASE_NAMES: Record<PurchaseChainLevel, string> = {
  branch: 'Shop', year: 'Year', month: 'Month', supplier: 'Supplier', day: 'Day', category: 'Product category', item: 'Item', variant: 'Size and colour',
};
export const PURCHASE_PLURALS: Record<PurchaseChainLevel, string> = {
  branch: 'shops', year: 'years', month: 'months', supplier: 'suppliers', day: 'days', category: 'categories', item: 'items', variant: 'sizes and colours',
};
export const STOCK_NAMES: Record<StockLevelName, string> = { branch: 'Shop', category: 'Product category' };
export const STOCK_PLURALS: Record<StockLevelName, string> = { branch: 'shops', category: 'categories' };

export const isTime = (level: string) => level === 'year' || level === 'month' || level === 'day';

/** The chain with `level` moved one place up or down; a level already at the end stays. */
export function moveIn<L extends string>(chain: readonly L[], level: L, by: -1 | 1): L[] {
  const i = chain.indexOf(level);
  const j = i + by;
  if (i < 0 || j < 0 || j >= chain.length) return [...chain];
  const next = [...chain];
  next[i] = chain[j] as L;
  next[j] = level;
  return next;
}

/** The chain without `level`; the last level cannot be dropped. */
export const dropFrom = <L extends string>(chain: readonly L[], level: L): L[] => (chain.length <= 1 ? [...chain] : chain.filter((l) => l !== level));

/** The chain with a dropped level back in, before the first level that comes after it in the usual order. */
export function addTo<L extends string>(chain: readonly L[], level: L, order: readonly L[]): L[] {
  if (chain.includes(level)) return [...chain];
  const rank = order.indexOf(level);
  const at = chain.findIndex((l) => order.indexOf(l) > rank);
  return at < 0 ? [...chain, level] : [...chain.slice(0, at), level, ...chain.slice(at)];
}

/** A stored chain, or null when the text is not a non-empty list of known levels, each once. */
export function parseOf<L extends string>(text: string | null, order: readonly L[]): L[] | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length) return null;
    return value.every((x): x is L => typeof x === 'string' && (order as readonly string[]).includes(x)) ? value : null;
  } catch {
    return null;
  }
}

/** Which list the choice belongs to: stock, past restocks, past usage and damage and each cash book list remember their own;
 * the Cash summary (issue #1164) only reads under its name: it passes useListView a start (its newest month), so no open place
 * is written, and it offers no Group by or view choice, so setChain and setView, the only writers, are never called for it. */
export type ListName = 'stock' | 'restocks' | 'usage' | 'cashSummary' | CashList;

/** The cash book record lists (issue #816), grouped with a total at every level as the owner's old app did. */
export type CashList = 'expenses' | 'bankings' | 'savings' | 'withdrawals' | 'advances' | 'repayments' | 'expensesReport';

/** Past usage and damage grouped as the old app did (issue #816), with the year and the day around the month (issue #1139). */
export const USAGE_ORDER: readonly UsageLevel[] = ['branch', 'year', 'month', 'day', 'category', 'item'];
export const USAGE_NAMES: Record<UsageLevel, string> = { branch: 'Shop', year: 'Year', month: 'Month', day: 'Day', category: 'Product category', item: 'Item' };
export const USAGE_PLURALS: Record<UsageLevel, string> = { branch: 'shops', year: 'years', month: 'months', day: 'days', category: 'categories', item: 'items' };

/**
 * The cash book levels (issue #816). Issue #1139: every list opens as All sales does, shop, year, month, then the day, which
 * opens straight onto that day's records. Issue #1142: the owner's Group by on every money list (ADR-169). Expenses open shop,
 * year, month, category, day, as his old app's Expense records did, and may add the item; the other lists offer shop, year,
 * month and day, in any order.
 */
export type CashLevel = 'branch' | 'person' | 'year' | 'month' | 'category' | 'day' | 'item';
export const CASH_ORDER: readonly CashLevel[] = ['branch', 'year', 'month', 'day'];
/**
 * Issue #1277 (AppSheet parity, gap 6): the owner's bankings, withdrawals and savings may also be grouped by the person who
 * entered them, offered in Group by right after the shop; no one else is offered it, and the usual order is unchanged.
 */
export const CASH_PERSON_LEVELS: readonly CashLevel[] = ['branch', 'person', 'year', 'month', 'day'];
/** The cash lists whose owner is offered the person level (issue #1277). */
export const CASH_PERSON_LISTS: readonly CashList[] = ['bankings', 'withdrawals', 'savings'];
/** The levels a cash list offers in Group by when it names none: the person level for the owner of the lists above (issue #1277). */
export const cashLevelsFor = (list: CashList, owner: boolean, usual: readonly CashLevel[]): readonly CashLevel[] =>
  (owner && CASH_PERSON_LISTS.includes(list) ? CASH_PERSON_LEVELS : usual);
/** Issue #1277 (gap 8): every repayment of the advances, by the person who repaid, then the year and the month. */
export const REPAYMENT_ORDER: readonly CashLevel[] = ['person', 'year', 'month'];
/** Issue #1868: where the business opens its reports by the levels, the shops first, then the days, the person who repaid among them. */
export const REPAYMENT_BY_SHOP: readonly CashLevel[] = ['branch', 'year', 'month', 'person', 'day'];
export const EXPENSE_ORDER: readonly CashLevel[] = ['branch', 'year', 'month', 'category', 'day'];
/** Every level an expense list offers in its Group by, the item last (it is not in the usual order). */
export const EXPENSE_LEVELS: readonly CashLevel[] = [...EXPENSE_ORDER, 'item'];
export const CASH_PLURALS: Record<CashLevel, string> = { branch: 'shops', person: 'people', year: 'years', month: 'months', category: 'categories', day: 'days', item: 'items' };
export const CASH_NAMES: Record<CashLevel, string> = { branch: 'Shop', person: 'Person', year: 'Year', month: 'Month', category: 'Category', day: 'Day', item: 'Item' };

/** Who the remembered choice belongs to: the user's id, never an email or a phone number. */
export const listUser = (me: { user_id?: string }) => me.user_id ?? 'staff';

const chainKey = (user: string, list: ListName) => `bms.listChain.${list}.${user}`;
const viewKey = (user: string, list: ListName) => `bms.listView.${list}.${user}`;

/**
 * Issue #1139: the usual orders of Past purchases before the day came straight after the month, each with the order that replaces
 * it. Issue #1142: the cash book lists and the Expenses report read their chain back too since they have Group by, but none of
 * them ever stored one before (they drew a fixed chain and never wrote it), so they need no entry here. A remembered chain that is exactly an old usual order was never chosen by the person
 * (it is what a new user started with, or what "Use the usual order" wrote), so it moves to the new one; a chain the person
 * changed is kept as it is.
 */
const OLD_USUAL: Partial<Record<ListName, readonly (readonly [readonly string[], readonly string[]])[]>> = {
  restocks: [
    [['branch', 'year', 'month', 'supplier', 'day', 'category', 'item'], PURCHASE_ORDER],
    [['branch', 'year', 'month', 'supplier', 'day', 'category', 'item', 'variant'], PURCHASE_ALL],
  ],
};

/** A remembered chain, moved to the new usual order when it is exactly an old usual order of that list (issue #1139). */
export function migrateChain<L extends string>(list: ListName, chain: L[]): L[] {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((l, i) => l === b[i]);
  const hit = OLD_USUAL[list]?.find(([old]) => same(old, chain));
  return hit ? ([...hit[1]] as L[]) : chain;
}

export function readChainOf<L extends string>(user: string, list: ListName, order: readonly L[], known: readonly L[] = order): L[] {
  try {
    const stored = parseOf(localStorage.getItem(chainKey(user, list)), known);
    if (!stored) return [...order];
    const moved = migrateChain(list, stored);
    if (moved !== stored) writeChainOf(user, list, moved);
    return moved;
  } catch {
    return [...order];
  }
}

export function writeChainOf(user: string, list: ListName, chain: readonly string[]): void {
  try {
    localStorage.setItem(chainKey(user, list), JSON.stringify(chain));
  } catch {
    // A private window or blocked storage: the choice lasts until the page is left.
  }
}

/** Whether the list is drawn flat (the way it always was) or grouped by the chain; flat until the person chooses, except Past usage (grouped, issue #1139). */
export type ListView = 'flat' | 'grouped';

/**
 * Issue #1139: Past usage opens grouped (year, month, day) unless the person chose the flat list since; a flat choice stored before
 * that change is read once as grouped, then any later choice stands. Past purchases did too, until it opened on the purchases of the
 * days chosen (issue #1509); a person who chose Grouped there keeps it, and so does one who only set their own order of levels, which was
 * a choice made in the groups when they were what the page opened on.
 */
const OPENS_GROUPED: readonly ListName[] = ['usage'];
const viewMovedKey = (user: string, list: ListName) => `bms.listView1139.${list}.${user}`;

/** Whether the person set an order of Past purchases' levels of their own, not a usual one the app wrote. */
function ownOrder(user: string, list: ListName): boolean {
  if (list !== 'restocks') return false;
  const stored = parseOf(localStorage.getItem(chainKey(user, list)), PURCHASE_ALL);
  const moved = stored && migrateChain(list, stored);
  return moved !== undefined && moved !== null && ![PURCHASE_ORDER, PURCHASE_ALL].some((usual) => usual.join() === moved.join());
}

/**
 * Issue #1614: whether the person saved an order of this list's levels in Group by. Past purchases counts only an order of their own
 * (a usual order stored there may have been the app's, issue #1139); the other lists only ever stored an order the person chose.
 */
export function hasOwnOrder(user: string, list: ListName): boolean {
  if (list === 'restocks') {
    try {
      return ownOrder(user, list);
    } catch {
      return false;
    }
  }
  try {
    // Only levels this list has, each once: a garbled or outdated store is no order of the person's own (review of #1615).
    return parseOf(localStorage.getItem(chainKey(user, list)), KNOWN_LEVELS[list]) !== null;
  } catch {
    return false;
  }
}

/** Every level each list can store, for {@link hasOwnOrder}. */
const KNOWN_LEVELS: Record<Exclude<ListName, 'restocks'>, readonly string[]> = {
  stock: STOCK_ORDER, usage: USAGE_ORDER, cashSummary: CASH_ORDER,
  expenses: Object.keys(CASH_NAMES), bankings: Object.keys(CASH_NAMES), savings: Object.keys(CASH_NAMES), withdrawals: Object.keys(CASH_NAMES),
  advances: Object.keys(CASH_NAMES), repayments: Object.keys(CASH_NAMES), expensesReport: Object.keys(CASH_NAMES),
};

/** Issue #1614: Past purchases opens grouped, on every day, because the person saved their own order and never chose the view. */
export function opensOnOwnOrder(user: string, list: ListName): boolean {
  try {
    return localStorage.getItem(viewKey(user, list)) === null && hasOwnOrder(user, list);
  } catch {
    return false;
  }
}

export function readView(user: string, list: ListName): ListView {
  const opensGrouped = OPENS_GROUPED.includes(list);
  try {
    const stored = localStorage.getItem(viewKey(user, list));
    if (!opensGrouped) return stored === 'grouped' || (stored === null && ownOrder(user, list)) ? 'grouped' : 'flat';
    if (localStorage.getItem(viewMovedKey(user, list)) === null) {
      localStorage.setItem(viewMovedKey(user, list), '1');
      if (stored === 'flat') localStorage.setItem(viewKey(user, list), 'grouped');
      return 'grouped';
    }
    return stored === 'flat' ? 'flat' : 'grouped';
  } catch {
    return opensGrouped ? 'grouped' : 'flat';
  }
}

export function writeView(user: string, list: ListName, view: ListView): void {
  try {
    localStorage.setItem(viewKey(user, list), view);
    // A choice made now stands: it is never moved to grouped again (issue #1139).
    if (OPENS_GROUPED.includes(list)) localStorage.setItem(viewMovedKey(user, list), '1');
  } catch {
    // A private window or blocked storage: the choice lasts until the page is left.
  }
}

/** With one shop already chosen at the top of the page the shop level would be a single row: leave it out. */
export function withoutShop<L extends string>(chain: readonly L[], shopChosen: boolean): L[] {
  const without = chain.filter((l) => l !== 'branch');
  return shopChosen && without.length > 0 ? without : [...chain];
}

/** What the user opened above a level: it travels to the server as filters. */
export interface ListSelection {
  branchId?: string;
  from?: string;
  to?: string;
  supplierId?: string;
  categoryId?: string;
  itemId?: string;
  /** Issue #1277: the person opened above (who entered a cash record, or who repaid an advance). */
  personId?: string;
}

/** A group as far as the selection needs it. */
export interface PickedGroup {
  key?: string;
  from?: string;
  to?: string;
}

/** The later of the starts and the earlier of the ends: the days a group's children are asked for. */
function narrowed(group: PickedGroup, sel: ListSelection): { from?: string; to?: string } {
  const from = [group.from, sel.from].filter((x): x is string => !!x).sort().at(-1);
  const to = [group.to, sel.to].filter((x): x is string => !!x).sort().at(0);
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** The selection after opening `group` at `level`: the parent's selection plus what this group is. */
export function selectIn(sel: ListSelection, level: string, group: PickedGroup): ListSelection {
  switch (level) {
    case 'branch': return { ...sel, branchId: group.key };
    case 'supplier': return { ...sel, supplierId: group.key };
    case 'category': return { ...sel, categoryId: group.key };
    case 'item': case 'variant': return { ...sel, itemId: group.key };
    case 'person': return { ...sel, personId: group.key };
    default: return { ...sel, ...narrowed(group, sel) };
  }
}

/** Whether a restocks group at `index` offers "Show the restocks": on a day, on any level when the chain has no day, and above a last item level. */
export function offersRestocks(chain: readonly string[], index: number): boolean {
  const level = chain[index];
  const last = chain.length - 1;
  return level === 'day' || !chain.includes('day') || (index + 1 === last && (chain[last] === 'item' || chain[last] === 'variant'));
}

export const pathOf = (parent: string, level: string, key: string) => `${parent}/${level}:${key}`;

export { toggleGroup };
export type { OpenGroups };

/**
 * The words under a restock group that is a shop, a category or an item: whole restocks, so their totals can be more than
 * the line above. Under a shop each restock still shows every shop the caller can see and their full total (#372).
 */
export function wholeRestocksNote(sel: ListSelection): string | null {
  const whole = sel.itemId ? 'Whole purchases that include this item.'
    : sel.categoryId ? 'Whole purchases that include this category.'
      : sel.branchId ? 'Whole purchases that include this shop.' : null;
  if (!whole) return null;
  return sel.branchId ? `${whole} Each shows the quantities and the total for every shop you can see.` : whole;
}

/** "3 purchases" or "1 purchase". */
export const restocksWord = (n: number) => (n === 1 ? '1 purchase' : `${n} purchases`);

/** "3 items" or "1 item". */
export const itemsWord = (n: number) => (n === 1 ? '1 item' : `${n} items`);
