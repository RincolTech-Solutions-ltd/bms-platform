import type { QueryKey } from '@tanstack/react-query';
import type { AllBranchesRow, AllBranchesStock, StockRow } from '../api/retail';

// Which reads are stock lists, and what one of them says beside the whole list (issue #1391, ADR-262): what keeping the reads needs (read-cache.ts). That
// is in the script the app starts with, so this file imports nothing that runs: the rules in whole-stock.ts bring the staff area's own code.

/** The lists of My stock and Prices and stock, by their keys (stock.tsx, stock-elsewhere.tsx). */
export interface StockAsk {
  /** One shop, or null for every shop. */
  branchId: string | null;
  query: string;
  categoryId: string;
  negativeOnly: boolean;
  level: string;
  includeClosed: boolean;
  includeInactive: boolean;
}

const ALL = 'all-branches';

/** What a stock list asks for, or null for any other read under the same first words (the groups, one item, the count sheet). */
export function stockAsk(key: QueryKey): StockAsk | null {
  const [area, part, where, query, categoryId, negativeOnly, level, ...rest] = key;
  if (area !== 'retail' || part !== 'stock' || typeof query !== 'string' || typeof categoryId !== 'string') return null;
  const ask = { query, categoryId, negativeOnly: negativeOnly === true, level: String(level ?? '') };
  if (where === ALL) return key.length === 9 ? { ...ask, branchId: null, includeClosed: rest[0] === true, includeInactive: rest[1] === true } : null;
  return typeof where === 'string' && where !== 'summary' && key.length === 8 ? { ...ask, branchId: where, includeClosed: false, includeInactive: rest[0] === true } : null;
}

/** The key of the list with no filter: of a shop, or of every shop. */
export const unfilteredKey = (branchId: string | null): QueryKey =>
  (branchId === null ? ['retail', 'stock', ALL, '', '', false, '', false, false] : ['retail', 'stock', branchId, '', '', false, '', false]);

/** The categories that the chips are made of; kept beside the list, so nothing pushes them out either. */
export const CATEGORIES_KEY: QueryKey = ['retail', 'categories'];

/** Whether a read is a searched stock list. It is never kept: the whole list is searched on the phone, and a few searches took the space of a list. */
export function searchedStock(key: QueryKey): boolean {
  if (key[0] !== 'retail' || key[1] !== 'stock') return false;
  if (key[2] === 'summary') return Boolean((key[5] as { query?: unknown } | undefined)?.query);
  return Boolean(stockAsk(key)?.query);
}

export type Whole = StockRow[] | AllBranchesStock;
export type Row = StockRow & AllBranchesRow;
export const rowsOf = (data: unknown): Row[] => (Array.isArray(data) ? data : (data as { items?: Row[] } | null)?.items ?? []) as Row[];

/** The rows of a list by item, worked out once for each answer. */
const INDEX = new WeakMap<object, ReadonlyMap<string, Row>>();
export function byItem(data: Whole): ReadonlyMap<string, Row> {
  let index = INDEX.get(data);
  if (!index) INDEX.set(data, (index = new Map(rowsOf(data).map((r) => [r.product_id ?? '', r]))));
  return index;
}

/** What one shop holds of an item by the whole list; undefined when the list does not speak of that shop. */
function inShop(row: Row, whole: Whole, branchId: string): { qty?: string; reserved_qty?: string; negative?: boolean } | undefined {
  return Array.isArray(whole) ? row : row.balances?.find((b) => b.branch_id === branchId);
}

/** Whether the whole list holds the rows that `ask` is about: never which items are low or out, which the server alone says (ADR-235). */
export const answerable = (ask: StockAsk): boolean => ask.level === '';

/** The same quantity, "2" and "2.000" alike. */
export const sameQty = (a: string | undefined, b: string | undefined) => Number(a ?? '0') === Number(b ?? '0');

/**
 * Whether a kept list says something that the whole list does not: `later` (read after it) with another quantity or price or an item it does not hold, or with
 * the buying prices the whole list may not carry. Any other list is made from the whole one and needs no space.
 */
export function saysMore(ask: StockAsk, data: unknown, whole: Whole, later: boolean): boolean {
  if (!answerable(ask) || ask.includeInactive || ask.includeClosed) return true;
  if (!Array.isArray(whole) && ask.branchId !== null && !whole.branches.some((b) => b.id === ask.branchId)) return true;
  const index = byItem(whole);
  return rowsOf(data).some((r) => {
    const held = index.get(r.product_id ?? '');
    if (held && r.cost_minor !== undefined && held.cost_minor === undefined) return true;
    if (!later) return false;
    if (!held || held.sell_minor !== r.sell_minor) return true;
    if (ask.branchId === null) return !sameQty(held.total_qty, r.total_qty) || (r.balances ?? []).some((b) => !sameQty(inShop(held, whole, b.branch_id ?? '')?.qty, b.qty));
    const here = inShop(held, whole, ask.branchId);
    return !sameQty(here?.qty, r.qty) || !sameQty(here?.reserved_qty, r.reserved_qty);
  });
}
