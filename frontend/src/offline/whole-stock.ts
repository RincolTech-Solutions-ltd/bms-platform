import type { QueryKey } from '@tanstack/react-query';
import type { Me } from '../api/client';
import type { AllBranchesRow, AllBranchesStock, StockRow } from '../api/retail';
import { filterItems } from '../app/ui/itemFilter';
import { milliOf, qtyString } from '../areas/staff/retail/maths';
import { capabilityOn } from '../areas/staff/retail/permissions';

// One whole stock list is what every stock list is made from with no internet (issue #1391, ADR-262). It is the list of My stock on All
// shops with no filter: each item with its quantity in every shop this person may read, its category and its prices. A person with one
// shop has that shop's list. Only what the list holds is said: an inactive item, a closed shop, and which items are low or out are not in it.
// This file holds the rules, with no cache and no clock; stock-on-phone.ts reads the list, keeps it right and answers from it.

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

/** The shop of the whole list of this person (null: every shop), or undefined for a person who may not read stock. */
export function wholeShop(me: Pick<Me, 'permissions' | 'permission_scopes' | 'branches'>): string | null | undefined {
  if (!(me.permissions ?? []).includes('retail.stock.read')) return undefined;
  const [one, ...others] = me.branches ?? [];
  return one?.id && others.length === 0 ? one.id : null;
}

/** Whether a read is a searched stock list. It is never kept: the whole list is searched on the phone, and a few searches took the space of a list. */
export function searchedStock(key: QueryKey): boolean {
  if (key[0] !== 'retail' || key[1] !== 'stock') return false;
  if (key[2] === 'summary') return Boolean((key[5] as { query?: unknown } | undefined)?.query);
  return Boolean(stockAsk(key)?.query);
}

export type Whole = StockRow[] | AllBranchesStock;
type Row = StockRow & AllBranchesRow;
const rowsOf = (data: unknown): Row[] => (Array.isArray(data) ? data : (data as { items?: Row[] } | null)?.items ?? []) as Row[];

/** The rows of a list by item, worked out once for each answer. */
const INDEX = new WeakMap<object, ReadonlyMap<string, Row>>();
function byItem(data: Whole): ReadonlyMap<string, Row> {
  let index = INDEX.get(data);
  if (!index) INDEX.set(data, (index = new Map(rowsOf(data).map((r) => [r.product_id ?? '', r]))));
  return index;
}

export const rowOf = (whole: Whole, id: string): StockRow | undefined => byItem(whole).get(id);

/** What one shop holds of an item by the whole list; undefined when the list does not speak of that shop. */
function inShop(row: Row, whole: Whole, branchId: string): { qty?: string; reserved_qty?: string; negative?: boolean } | undefined {
  return Array.isArray(whole) ? row : row.balances?.find((b) => b.branch_id === branchId);
}

/** Who reads, for the two things a shop's own list says by the owner's choice: the other shops' quantities, and which shops keep goods. */
export type Reader = Pick<Me, 'module_capabilities' | 'branches'>;

/** The rows of one shop out of the list of every shop, made once for each list, so a search does not fold every name again. */
const SHOPS = new WeakMap<AllBranchesStock, Map<string, StockRow[]>>();
function shopRows(whole: AllBranchesStock, branchId: string, me: Reader): StockRow[] | undefined {
  if (!whole.branches.some((b) => b.id === branchId)) return undefined;
  // Issue #807: every shop's quantity under an item, this shop first, unless the owner keeps other shops' stock to themselves.
  const listed = capabilityOn(me, 'retail', 'own_shop_stock_only') ? [] : whole.branches
    .filter((b) => !b.closed && (b.id === branchId || me.branches?.find((own) => own.id === b.id)?.stocks_goods !== false))
    .sort((x, y) => Number(y.id === branchId) - Number(x.id === branchId));
  const made = SHOPS.get(whole) ?? new Map<string, StockRow[]>();
  SHOPS.set(whole, made);
  const under = `${branchId} ${listed.map((b) => b.id).join()}`;
  let rows = made.get(under);
  if (!rows) {
    rows = whole.items.map(({ balances = [], total_qty: _total, negative: _negative, ...item }) => {
      const of = (id: string | undefined) => balances.find((b) => b.branch_id === id);
      const here = of(branchId);
      return {
        ...item,
        qty: here?.qty,
        negative: here?.negative,
        ...(here?.reserved_qty !== undefined && { reserved_qty: here.reserved_qty }),
        ...(listed.length > 1 && { shops: listed.map((b) => ({ branch_id: b.id, name: b.name || b.code, qty: of(b.id)?.qty, negative: of(b.id)?.negative, here: b.id === branchId })) }),
      };
    });
    made.set(under, rows);
  }
  return rows;
}

/** Whether the whole list holds the rows that `ask` is about: never which items are low or out, which the server alone says (ADR-235). */
export const answerable = (ask: StockAsk): boolean => ask.level === '';

/**
 * The stock list that `ask` is about, out of the whole list; undefined when it cannot be made. `before` are the answers the phone holds of the same
 * shop, the best last: a buying price that only the shop's own list may carry stays.
 */
export function madeFrom(whole: Whole, ask: StockAsk, me: Reader, ...before: unknown[]): Whole | undefined {
  if (!answerable(ask)) return undefined;
  const narrow = <T extends { product_id?: string; description?: string; code?: string; category?: string; category_id?: string; negative?: boolean }>(rows: T[]) =>
    filterItems(rows.filter((r) => (ask.categoryId === '' || r.category_id === ask.categoryId) && (!ask.negativeOnly || r.negative === true)), ask.query, (r) => [r.description ?? '', r.code ?? '', r.category ?? '']);
  if (ask.branchId === null) return Array.isArray(whole) ? undefined : { ...whole, items: narrow(whole.items) };
  const rows = Array.isArray(whole) ? whole : shopRows(whole, ask.branchId, me);
  if (!rows) return undefined;
  const costs = new Map(before.flatMap(rowsOf).filter((r) => r.cost_minor !== undefined).map((r) => [r.product_id, r.cost_minor]));
  const shown = narrow(rows);
  return costs.size === 0 ? shown : shown.map((r) => (r.cost_minor === undefined && costs.has(r.product_id) ? { ...r, cost_minor: costs.get(r.product_id) } : r));
}

/** Whether a shop's list made from `whole` shows buying prices that are the average of every shop: only when the whole list carries them. */
export const averagesIn = (whole: Whole, ask: StockAsk, made: Whole): boolean =>
  ask.branchId !== null && !Array.isArray(whole) && rowsOf(made).some((r) => byItem(whole).get(r.product_id ?? '')?.cost_minor !== undefined);

const sameQty = (a: string | undefined, b: string | undefined) => milliOf(a ?? '0') === milliOf(b ?? '0');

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

/**
 * The whole list with the figures that another stock list has just been answered with, or the same list when it had them already. So what any screen
 * read last is what every list says with no internet. `branchId` is the shop the rows are of, null for rows over every shop.
 */
export function withNewer(whole: Whole, branchId: string | null, data: unknown): Whole {
  const index = byItem(whole);
  const changed = new Map<string, Row>();
  for (const r of rowsOf(data)) {
    const id = r.product_id ?? '';
    const held = index.get(id);
    if (!held) continue;
    const next = Array.isArray(whole) ? sameShop(held, r, branchId) : everyShop(held, r, branchId);
    if (next !== held) changed.set(id, next);
  }
  if (changed.size === 0) return whole;
  const rows = rowsOf(whole).map((r) => changed.get(r.product_id ?? '') ?? r);
  return Array.isArray(whole) ? rows : { ...whole, items: rows };
}

/** Whether a list of active items holds one that the whole list does not: it was added since. */
export const addedSince = (whole: Whole, ask: StockAsk, data: unknown): boolean =>
  !ask.includeInactive && !ask.includeClosed && rowsOf(data).some((r) => !byItem(whole).has(r.product_id ?? ''));

/** The whole list with the quantity and price of one item at one shop, out of the row of any list of that shop: a stock list, Items or the items copy. */
export function withItemAt(whole: Whole, branchId: string, row: { product_id?: string; id?: string; qty?: string; negative?: boolean; reserved_qty?: string; sell_minor?: number }): Whole {
  const id = row.product_id ?? row.id ?? '';
  const held = byItem(whole).get(id);
  if (!held || row.qty === undefined) return whole;
  const { reserved_qty: _kept, ...rest } = held;
  return withNewer(whole, branchId, [{
    ...(Array.isArray(whole) && rest), product_id: id, qty: row.qty, negative: row.negative ?? milliOf(row.qty) < 0,
    ...(row.reserved_qty !== undefined && { reserved_qty: row.reserved_qty }),
    ...(row.sell_minor !== undefined && { sell_minor: row.sell_minor }),
  }]);
}

/** The new quantities in a shop's list: the same route answers both, so the row is taken as it is. */
function sameShop(held: Row, row: Row, branchId: string | null): Row {
  const same = branchId === null || (sameQty(held.qty, row.qty) && sameQty(held.reserved_qty, row.reserved_qty) && held.sell_minor === row.sell_minor);
  return same ? held : row;
}

/** The new quantities put in the shops they are of, and the total of an item added up again. */
function everyShop(held: Row, row: Row, branchId: string | null): Row {
  const newer = new Map((branchId === null ? row.balances ?? [] : [{ branch_id: branchId, qty: row.qty, reserved_qty: row.reserved_qty }]).map((b) => [b.branch_id, b]));
  let moved = false;
  const balances = (held.balances ?? []).map((b) => {
    const now = newer.get(b.branch_id);
    if (!now || now.qty === undefined || (sameQty(now.qty, b.qty) && sameQty(now.reserved_qty, b.reserved_qty))) return b;
    moved = true;
    return { branch_id: b.branch_id, qty: now.qty, negative: milliOf(now.qty) < 0, ...(now.reserved_qty !== undefined && { reserved_qty: now.reserved_qty }) };
  });
  const sell = held.sell_minor !== undefined && row.sell_minor !== undefined ? row.sell_minor : held.sell_minor;
  if (!moved && sell === held.sell_minor) return held;
  const total = balances.reduce((sum, b) => sum + milliOf(b.qty ?? '0'), 0);
  return { ...held, ...(sell !== undefined && { sell_minor: sell }), balances, total_qty: qtyString(total), negative: balances.some((b) => milliOf(b.qty ?? '0') < 0) };
}
