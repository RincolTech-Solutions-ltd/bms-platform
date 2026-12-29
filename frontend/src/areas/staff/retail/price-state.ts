import { RETAIL_CURRENCY, type ResolvedLine, type SaleLine } from '../../../api/retail';
import { parseMinor } from '../../../components/money';
import { showQty } from './maths';
import { timesWords } from './units-state';

// Price lists on the sale form (ADR-033, issue #195): the pure rules the form shows before it sends. The server
// resolves every price (the customer's list, then the group's, then the item for the unit and quantity, then for a pack
// the price of the single unit times its size, issue #1621, then the retail price) and refuses what it cannot justify; this file only decides what the form shows. A price the seller
// types that differs from the resolved one is an override: it needs retail.price.override and a reason, as the
// server insists (403, 422 override_reason_required). Money is integer minor units and nothing rounds here.

/** The shortest reason the server accepts for a changed price. */
export const MIN_REASON = 5;

/** What a sale line holds of its price: the effective price as typed or resolved, whether the seller typed it, and why. */
export interface PriceLine {
  price: string;
  /** The seller typed this price: it is kept whatever the list says, and is an override when it differs. */
  typed?: boolean;
  reason?: string;
}

/** The lines with the resolved price on every line the seller did not type; unchanged without a resolution. */
export function pricedLines<T extends PriceLine>(lines: T[], resolved: readonly (ResolvedLine | undefined)[] | undefined): T[] {
  if (!resolved) return lines;
  return lines.map((l, i) => {
    const r = resolved[i];
    return l.typed || !r || r.unit_price_minor === undefined ? l : { ...l, price: String(r.unit_price_minor) };
  });
}

/** True when the seller typed a price that differs from the one the server resolved for the line. */
export function isOverride(line: PriceLine, resolved: ResolvedLine | undefined): boolean {
  if (!line.typed || !resolved) return false;
  const typed = parseMinor(line.price, RETAIL_CURRENCY);
  return typed !== null && typed !== resolved.unit_price_minor;
}

export const reasonOk = (reason: string | undefined): boolean => (reason ?? '').trim().length >= MIN_REASON;

/** A line that is refused because the strict list has no price for it. */
export const hasNoPrice = (resolved: ResolvedLine | undefined): boolean => resolved?.problem === 'no_price_in_list';

/**
 * Issue #1502: why a unit shows no price. `checking`: the server is being asked; `none`: a strict list has no price for it, so the sale
 * refuses it; `refused`: the server does not sell the item in that unit or at that quantity; `failed`: the server did not answer.
 */
export type PriceState = 'checking' | 'none' | 'refused' | 'failed';

/** What is said in the place of the price. */
export const PRICE_WORDS: Record<PriceState, string> = { checking: '...', none: 'No price in the list', refused: 'Not sold like this', failed: 'Price not known' };

/** What the server says of a line's price: the figure, or that the sale would refuse it. */
export const answeredPrice = (resolved: ResolvedLine | undefined): number | PriceState => (hasNoPrice(resolved) ? 'none' : resolved?.unit_price_minor ?? 'failed');

/** The note under a line: which price applied, in plain words. */
export function sourceNote(resolved: ResolvedLine | undefined, listName: string | undefined): string {
  if (!resolved) return '';
  if (hasNoPrice(resolved)) return `${listName ?? 'The price list'} has no price for this item.`;
  if (resolved.price_source === 'list') {
    const from = Number(resolved.break_min_qty ?? '0') > 0 ? `, from ${showQty(resolved.break_min_qty ?? '')}` : '';
    return `Price list ${listName ?? ''}${from}`.replace('  ', ' ');
  }
  return 'Retail price';
}

/**
 * Issue #1502: said on the item while a list is in use and has no price for this unit, so the normal price is the one taken. Null when
 * the list priced it, when no list is in use, and for a strict list, whose refusal says it (hasNoPrice). With a price the seller
 * changed (`changed`) the normal price is not the one taken, so only the first half is said. A package held at its own retail price, because
 * that is lower than what the list's price of its single unit makes, says so instead (issue #1621).
 */
export function normalPriceNote(resolved: ResolvedLine | undefined, listName: string | undefined, unit: string, changed = false): string | null {
  if (!resolved || !listName || resolved.price_source !== 'retail' || hasNoPrice(resolved)) return null;
  if (resolved.piece_price_minor !== undefined) return changed ? null : `The retail price of ${unit ? `the ${unit.toLowerCase()}` : 'this item'} is lower than ${listName}, so it is used.`;
  return `${listName} has no price for ${unit ? `the ${unit.toLowerCase()}` : 'this item'}.${changed ? '' : ' The normal price is used.'}`;
}

/**
 * Issue #1621: said on a package whose price the list gives by its single unit, since the figure is nowhere on the list: "Wholesale: 100 x
 * UGX 4,400". Null for any other price, and for one the seller changed.
 */
export function followedNote(resolved: ResolvedLine | undefined, listName: string | undefined, changed = false): string | null {
  if (changed || resolved?.price_source !== 'list' || resolved.piece_price_minor === undefined) return null;
  return `${listName ?? 'Price list'}: ${timesWords(resolved.pieces, resolved.piece_price_minor)}`;
}

/** What a saved sale line says about its price (receipt and history); empty for a line made without price lists. */
export function receiptNote(line: SaleLine, money: (minor: number) => string): string {
  const p = line.price;
  if (!p) return '';
  const list = p.price_list ? `Price list ${p.price_list}` : '';
  const from = Number(p.break_min_qty ?? '0') > 0 ? `, from ${showQty(p.break_min_qty ?? '')}` : '';
  if (p.source === 'list') return `${list}${from}`;
  // No list on the line: the list has no price for the item (any more), so the figure beside it is the retail price (issue #1656).
  if (p.source === 'order_agreed') return `Price agreed on the order (${p.price_list_id ? 'today' : 'retail price today'} ${money(p.resolved_unit_price_minor ?? 0)})`;
  if (p.source === 'override') return `Price changed from ${money(p.resolved_unit_price_minor ?? 0)}${list ? ` (${list}${from})` : ''}: ${p.override_reason ?? ''}`;
  return 'Retail price';
}
