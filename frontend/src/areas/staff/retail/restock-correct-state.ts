import { RetailError, type Product, type Purchase, type PurchasePayment } from '../../../api/retail';
import { showQty } from './maths';
import { unitWords } from './units-state';
import type { RestockDraft, RestockLine } from './restock';

// Correcting a mistaken restock (issue #351, ADR-044): void it, then enter it again with the right quantity. The rules are the
// server's; these helpers only prepare the form and put each refusal in plain words.

/** The shortest reason the server takes. */
export const MIN_VOID_REASON = 5;

/** The reason typed, trimmed, or null while it is too short. */
export function voidReasonOf(text: string): string | null {
  const reason = text.trim();
  return reason.length >= MIN_VOID_REASON ? reason : null;
}

/**
 * "Entered in metres but this item is kept in rolls?" for a unit that is not the item's usual one. Issue #1083: only the Buy stock
 * form asks it (chosenUnitHint). The past purchases card no longer does: the server names a saved line's unit only through the pack
 * it was bought by (`unit_id`), and takes only an active pack, so a saved line in another unit was always bought by a pack that was
 * set up, never by mistake. Issue #1085: its one case left is a purchase already being entered again after a correction, so it
 * asks for the right unit on this line rather than for another correction.
 */
export function unitHint(line: { unit?: string; base_unit?: string }): string | null {
  if (!line.unit || !line.base_unit || line.unit === line.base_unit) return null;
  return `Entered in ${unitWords(line.unit)} but this item is kept in ${unitWords(line.base_unit)}? If that is wrong, choose the right unit for this line.`;
}

/**
 * The hint on the Buy stock form, for the unit chosen for the line (issue #1080): only when the item has no active pack of that
 * unit, since a box that is set up is a box the item is bought in, never a mistake. The unit's name comes from the pack the line
 * names, switched off or not, so in practice it shows on a purchase entered again (Correct, then Enter it again) whose box has
 * been switched off since (issue #1083): the line keeps the box, and the box is no longer one the item is bought in.
 */
export function chosenUnitHint(product: Pick<Product, 'unit' | 'packs'>, unitId: string | undefined): string | null {
  if (!unitId) return null;
  const packs = (product.packs ?? []).filter((k) => k.unit_id === unitId);
  if (packs.some((k) => k.active)) return null;
  return unitHint({ unit: packs[0]?.unit, base_unit: product.unit });
}

/**
 * The restock form's draft for entering a voided restock again: its supplier, date, payment and lines, with the quantities as
 * they were and the date set to today, to be corrected before saving. A line whose item can no longer be found is left out.
 */
export function redraftOf(purchase: Purchase, products: Product[], today: string): RestockDraft {
  const byId = new Map(products.map((p) => [p.id, p]));
  const lines: RestockLine[] = [];
  for (const l of purchase.lines ?? []) {
    const product = byId.get(l.product_id);
    if (!product) continue;
    const inPack = l.unit_id !== undefined && l.unit_id !== null;
    lines.push({
      product,
      cost: String(inPack ? (l.unit_cost_minor ?? l.cost_minor ?? 0) : (l.cost_minor ?? 0)),
      sell: String(l.sell_minor ?? product.sell_minor ?? 0),
      qtyByBranch: Object.fromEntries((l.qty_by_branch ?? []).map((b) => [b.branch_id ?? '', showQty((inPack ? b.unit_qty : undefined) ?? b.qty ?? '0')])),
      // D23 (#554): the size each pack held in that delivery, as the line kept it.
      ...(inPack ? { unitId: l.unit_id, ...(l.unit_factor ? { packSize: showQty(l.unit_factor) } : {}) } : {}),
    });
  }
  return {
    supplierId: purchase.supplier_id ?? '',
    // Today, not the old date: the old day may be banked in the cash book already (ADR-044).
    purchasedOn: today,
    method: (purchase.payment_method ?? 'cash') as PurchasePayment,
    lines,
  };
}

/**
 * Edit a delivery (issue #830, the old app's word): the reason the old purchase is voided with when the edited one is saved, and the
 * note the new one carries, so each points at the other: the old one in its void reason, the new one in its note.
 */
export const EDIT_REASON = 'Edited: entered again with the changes';

/** The note of the purchase saved by Edit, naming the delivery it replaces. */
export const editNote = (purchase: Pick<Purchase, 'purchase_no'>): string => `Replaces ${purchase.purchase_no ?? 'an earlier delivery'}, edited`;

/** A void that went through, found already voided: the same end state, so not an error. */
export function alreadyVoided(error: unknown): boolean {
  return error instanceof RetailError && error.code === 'purchase_voided';
}

/** A refusal after which the list is out of date (someone else voided it, paid it, or the stock moved). */
export function listIsStale(error: unknown): boolean {
  return error instanceof RetailError && ['purchase_voided', 'purchase_paid', 'purchase_stock_moved'].includes(error.code ?? '');
}

/** What a restock row says about its state, in words. */
export function stateOf(purchase: Purchase): string {
  return purchase.status === 'voided' ? 'Voided' : 'Recorded';
}

/** The names a restock row shows its quantities in: "10 roll" per line, one branch after another. */
export function quantityWords(line: NonNullable<Purchase['lines']>[number]): string {
  const inPack = line.unit_id !== undefined && line.unit_id !== null;
  const qty = showQty(inPack ? (line.unit_qty_total ?? line.qty_total ?? '0') : (line.qty_total ?? '0'));
  return `${qty} ${inPack ? (line.unit ?? '') : (line.base_unit ?? '')}`.trim();
}
