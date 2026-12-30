import { qtyWords } from './units-state';
import type { Reorder, ReorderBuildLine, ReorderLine } from '../../../api/reorder';
import { showDate } from '../../../api/business-day';

// The words and the order lines of the Running out page (issue #1150, ADR-177), pure so they are tested on their own.

/** A line's own key: the same item at two shops is two lines. */
export const lineKey = (l: Pick<ReorderLine, 'branch_id' | 'product_id'>) => `${l.branch_id ?? ''}/${l.product_id ?? ''}`;

/** A quantity as people read it: 2.000 is 2, 2.500 is 2.5. */
export function plainQty(qty: string | undefined): string {
  if (!qty) return '0';
  const n = Number(qty);
  return Number.isFinite(n) ? String(n) : qty;
}

/** When it runs out, in words: "Out now", "Runs out tomorrow", "Runs out in 3 days". */
export function runsOutWords(daysLeft: number | undefined): string {
  const d = daysLeft ?? 0;
  if (d < 1) return 'Out now';
  if (d === 1) return 'Runs out tomorrow';
  return `Runs out in ${d} days`;
}

/** The muted line of a row: the shop, what is left, what is on order and the pace. */
export function lineFacts(l: ReorderLine): string {
  const unit = l.unit ?? '';
  const parts = [`${qtyWords(plainQty(l.left), unit)} left`.replace(/\s+/g, ' ').trim()];
  if (Number(l.on_order ?? 0) > 0) parts.push(`${plainQty(l.on_order)} on order`);
  // An item out for the whole 8 weeks sold nothing because there was none (issue #1150): it stays listed as out now.
  parts.push(Number(l.sold_per_week ?? 0) > 0 ? `sells about ${plainQty(l.sold_per_week)} a week` : 'none sold in 8 weeks while out');
  return `${l.branch_name ? `${l.branch_name}: ` : ''}${parts.join(', ')}`;
}

/** The suggestion in the unit it is bought in, with what that holds for a pack: "2 carton (20 piece)". */
export function suggestionWords(l: ReorderLine, qty?: string): string {
  const q = plainQty(qty ?? l.qty);
  if (!l.unit_id) return `${q} ${l.buy_unit ?? ''}`.trim();
  const base = Number(q) * Number(l.pack_factor ?? 1);
  return `${q} ${l.buy_unit ?? ''} (${base} ${l.unit ?? ''})`.replace(/\s+\)/, ')').trim();
}

/**
 * The lines to send for one tap: every line of a supplier the list names, at its suggestion, or of the one supplier given (its
 * card's Make this order). The list is a report (owner rule: forms on their own page), so a number is changed, or a line taken
 * out, on the draft order each tap makes. Items with no supplier, or from a supplier no longer in use, cannot be ordered here.
 */
export function buildLines(plan: Reorder | undefined, supplierId?: string): ReorderBuildLine[] {
  const out: ReorderBuildLine[] = [];
  for (const g of plan?.suppliers ?? []) {
    if (!g.supplier_id || g.active === false) continue;
    if (supplierId !== undefined && g.supplier_id !== supplierId) continue;
    for (const l of g.lines ?? []) {
      const qty = plainQty(l.qty);
      if (!l.branch_id || !l.product_id || qty === '0') continue;
      out.push({ supplier_id: g.supplier_id, branch_id: l.branch_id, product_id: l.product_id, unit_id: l.unit_id, qty, cost_minor: l.cost_minor ?? 0 });
    }
  }
  return out;
}

/** The delivery days used for a supplier with none set, as the server's ReorderMath.DEFAULT_LEAD_DAYS. */
export const DEFAULT_LEAD_DAYS = 7;

/** What is wrong with typed delivery days, or null: an empty box clears them (7 is then used), else whole days from 0 to 90. */
export function leadDaysProblem(typed: string): string | null {
  const t = typed.trim();
  if (t === '') return null;
  if (!/^\d+$/.test(t)) return 'Type the days as a whole number, like 7.';
  return Number(t) > 90 ? 'Type 90 days or fewer.' : null;
}

/** The delivery days to send, null to clear them; only called once leadDaysProblem has nothing to say. */
export function leadDaysValue(typed: string): number | null {
  const t = typed.trim();
  return t === '' ? null : Number(t);
}

/**
 * Whether the typed delivery days differ from the supplier's saved ones (review of #1173): only a change is sent, so the
 * days are cleared only when someone empties a box that held them, never by saving a box that opened empty.
 */
export function leadDaysChanged(saved: number | undefined, typed: string): boolean {
  return leadDaysValue(typed) !== (saved ?? null);
}

/** Lines one order holds, as the server's OrdersApi.MAX_LINES; a supplier and shop with more is split into several orders. */
export const ORDER_LINES = 200;
/** Orders one request may make, as the server's ReorderApi.MAX_ORDERS. */
export const MAX_ORDERS = 20;
/** Lines one request may carry, as the server's ReorderApi.MAX_BUILD_LINES. */
export const MAX_BUILD_LINES = MAX_ORDERS * ORDER_LINES;

/** How many orders one tap makes: one per supplier and shop, and one more for each further 200 lines of it, as the server splits. */
export function orderCount(lines: ReorderBuildLine[]): number {
  const groups = new Map<string, number>();
  for (const l of lines) {
    const k = `${l.supplier_id}/${l.branch_id}`;
    groups.set(k, (groups.get(k) ?? 0) + 1);
  }
  let count = 0;
  for (const n of groups.values()) count += Math.ceil(n / ORDER_LINES);
  return count;
}

/**
 * Whether the lines go in one request (review of #1173): at most 20 orders and 4,000 lines. Make all draft orders shows only
 * when the whole list fits, so it never answers too many; each supplier's card has its own Make this order, which fits.
 */
export function fitsOneTap(lines: ReorderBuildLine[]): boolean {
  return lines.length > 0 && lines.length <= MAX_BUILD_LINES && orderCount(lines) <= MAX_ORDERS;
}

/** What a press orders: `all` for Make all draft orders, else the supplier whose card it was. */
export type MakeScope = string;
export const ALL: MakeScope = 'all';

/** The Idempotency-Key a Make press spends, with what it ordered and the plan (by its load time) it ordered from. */
export type MakePress = { key: string; scope: MakeScope; planAt: number };

/**
 * The key of a Make press (review of #1173): the last press's key while it ordered the same thing from the plan on screen, so
 * a second tap, or a retry after a lost answer, replays the first orders instead of making them again; a new key for another
 * supplier, or once a newer plan has loaded.
 */
export function pressKey(last: MakePress | null, scope: MakeScope, planAt: number, fresh: () => string): MakePress {
  return last && last.scope === scope && planAt <= last.planAt ? last : { key: fresh(), scope, planAt };
}

/** Orders a press made, and when its answer came. */
export type MadeOrders<T> = { scope: MakeScope; madeAt: number; built: T };

/**
 * Whether a scope's Make action is hidden because orders were made from the plan on screen. `madeAt` is when that press was
 * answered, not when its plan loaded (review of #1173): a list that reloaded while the orders were being made may still miss
 * them, so the action stays hidden until a list loaded after the orders were made. All hides every card, and a card's orders
 * hide the all action, since the list on screen still holds the items just ordered.
 */
export function madeHides(made: readonly MadeOrders<unknown>[], scope: MakeScope, planAt: number): boolean {
  return made.some((m) => planAt <= m.madeAt && (m.scope === ALL || scope === ALL || m.scope === scope));
}

/** The words that go with the order's PDF on WhatsApp. */
export function orderCaption(order: { order_no?: string; supplier_name?: string; expected_on?: string }, business?: string): string {
  const to = order.supplier_name ? `Hello ${order.supplier_name}, ` : 'Hello, ';
  const from = business ? ` from ${business}` : '';
  const when = order.expected_on ? ` We would like it by ${showDate(order.expected_on)}.` : '';
  return `${to}here is our order ${order.order_no ?? ''}${from}.${when} Please confirm what you can deliver.`.replace(/\s+\./g, '.');
}
