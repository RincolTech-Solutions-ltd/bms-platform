import type { Reorder, ReorderBuildLine, ReorderLine } from '../../../api/reorder';

// The words and the order lines of the Running out page (issue #1150, ADR-175), pure so they are tested on their own.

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
  parts.push(`sells about ${plainQty(l.sold_per_week)} a week`);
  return `${l.branch_name ? `${l.branch_name}: ` : ''}${parts.join(', ')}`;
}

/** The suggestion in the unit it is bought in, with what that holds for a pack: "2 carton (20 piece)". */
export function suggestionWords(l: ReorderLine, qty?: string): string {
  const q = plainQty(qty ?? l.qty);
  if (!l.unit_id) return `${q} ${l.buy_unit ?? ''}`.trim();
  const base = Number(q) * Number(l.pack_factor ?? 1);
  return `${q} ${l.buy_unit ?? ''} (${base} ${l.unit ?? ''})`.replace(/\s+\)/, ')').trim();
}

/** A quantity a person typed: a whole number of at least 1, or null. */
export function wholeQty(typed: string): number | null {
  const t = typed.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 ? n : null;
}

/**
 * The lines to send for one tap: every line of a supplier the list names, at the quantity the person left (the suggestion
 * unless changed), skipping a line set to nothing. Items with no supplier cannot be ordered here.
 */
export function buildLines(plan: Reorder | undefined, typed: Record<string, string>, skipped: ReadonlySet<string>): ReorderBuildLine[] {
  const out: ReorderBuildLine[] = [];
  for (const g of plan?.suppliers ?? []) {
    if (!g.supplier_id) continue;
    for (const l of g.lines ?? []) {
      const key = lineKey(l);
      if (skipped.has(key) || !l.branch_id || !l.product_id) continue;
      const qty = typed[key] === undefined ? plainQty(l.qty) : String(wholeQty(typed[key]) ?? '');
      if (qty === '' || qty === '0') continue;
      out.push({ supplier_id: g.supplier_id, branch_id: l.branch_id, product_id: l.product_id, unit_id: l.unit_id, qty, cost_minor: l.cost_minor ?? 0 });
    }
  }
  return out;
}

/** How many orders one tap makes: one per supplier and shop. */
export function orderCount(lines: ReorderBuildLine[]): number {
  return new Set(lines.map((l) => `${l.supplier_id}/${l.branch_id}`)).size;
}

/** The words that go with the order's PDF on WhatsApp. */
export function orderCaption(order: { order_no?: string; supplier_name?: string; expected_on?: string }, business?: string): string {
  const to = order.supplier_name ? `Hello ${order.supplier_name}, ` : 'Hello, ';
  const from = business ? ` from ${business}` : '';
  const when = order.expected_on ? ` We would like it by ${order.expected_on}.` : '';
  return `${to}here is our order ${order.order_no ?? ''}${from}.${when} Please confirm what you can deliver.`.replace(/\s+\./g, '.');
}
