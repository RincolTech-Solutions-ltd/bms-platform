import type { Reorder, ReorderBuildLine, ReorderLine } from '../../../api/reorder';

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
  const parts = [`${plainQty(l.left)} ${unit} left`.replace(/\s+/g, ' ').trim()];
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
 * The lines to send for one tap: every line of a supplier the list names, at its suggestion. The list is a report (owner rule:
 * forms on their own page), so a number is changed, or a line taken out, on the draft order each tap makes. Items with no
 * supplier, or from a supplier no longer in use, cannot be ordered here.
 */
export function buildLines(plan: Reorder | undefined): ReorderBuildLine[] {
  const out: ReorderBuildLine[] = [];
  for (const g of plan?.suppliers ?? []) {
    if (!g.supplier_id || g.active === false) continue;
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

/** How many orders one tap makes: one per supplier and shop. */
export function orderCount(lines: ReorderBuildLine[]): number {
  return new Set(lines.map((l) => `${l.supplier_id}/${l.branch_id}`)).size;
}

/** The Idempotency-Key a Make orders press spends, with the plan (by its load time) it ordered from. */
export type MakePress = { key: string; planAt: number };

/**
 * The key of a Make orders press (review of #1173): the last press's key while the plan on screen is the one it ordered
 * from, so a second tap, or a retry after a lost answer, replays the first orders instead of making them again; a new key
 * only once a newer plan has loaded.
 */
export function pressKey(last: MakePress | null, planAt: number, fresh: () => string): MakePress {
  return last && planAt <= last.planAt ? last : { key: fresh(), planAt };
}

/** The words that go with the order's PDF on WhatsApp. */
export function orderCaption(order: { order_no?: string; supplier_name?: string; expected_on?: string }, business?: string): string {
  const to = order.supplier_name ? `Hello ${order.supplier_name}, ` : 'Hello, ';
  const from = business ? ` from ${business}` : '';
  const when = order.expected_on ? ` We would like it by ${order.expected_on}.` : '';
  return `${to}here is our order ${order.order_no ?? ''}${from}.${when} Please confirm what you can deliver.`.replace(/\s+\./g, '.');
}
