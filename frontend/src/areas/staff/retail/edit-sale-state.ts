import { RETAIL_CURRENCY, RetailError, type Sale, type SaleEditRequest, type SaleLine } from '../../../api/retail';
import { parseMinor } from '../../../components/money';
import { MIN_REASON, reasonOf } from './account-state';
import { floorCheckLine, type FloorCheckLine } from './price-floor-state';
import { typedAmount } from './sale-actions-state';

// Edit this sale (issue #1010, ADR-044): the pure rules the form shows before anything is sent. The server decides every one of them
// again under the sale's lock (sale_has_payments, sale_has_returns, sale_written_off, sale_from_order, sale_imported,
// edit_needs_approval, credit_method_fixed, nothing_changed), so these only save a round trip and say each refusal in plain words.

export type EditMethod = 'cash' | 'mobile_money' | 'bank';

export interface EditLineForm {
  lineNo: number;
  qty: string;
  price: string;
}

export interface EditForm {
  lines: EditLineForm[];
  /** The way of paying; null for a credit sale, which keeps its way. */
  method: EditMethod | null;
  reason: string;
}

/** What an edit may change, and what it refuses, said in plain words on the screen (the full text sits behind the Hint's button). */
export const EDIT_ALLOWED = 'You can change the price and the quantity of any line, and how the sale was paid. The sale keeps its date, so that day shows the right sales and profit. The money is recorded today, in today\'s takings and deleted sales, and the totals of the day it was sold stay as they were. The old sale stays on record, marked Deleted and replaced.';
export const EDIT_REFUSED = 'A credit sale that has had a payment, a sale with returns, a written-off sale, a sale made from a customer order and a sale brought in from the old records cannot be edited. Delete the returns first, or ask your accountant.';

/** The text shown while the form is not yet a change. */
export const EDIT_SUMMARY = 'Change what was wrong, say why, and save.';

const IMPORTED = 'This sale was imported from the old records, so it cannot be edited here. Ask your accountant.';

/** A quantity as the line shows it: no trailing zeros ("2.500" reads "2.5"). */
export const qtyText = (qty: string): string => (qty.includes('.') ? qty.replace(/0+$/, '').replace(/\.$/, '') : qty);

/** The quantity a line was sold in (its pack unit when it has one) and its price per that unit, as the form starts. */
export const lineStart = (line: SaleLine): EditLineForm => ({
  lineNo: line.line_no ?? 0,
  qty: qtyText(line.sale_qty ?? line.qty ?? ''),
  price: typedAmount(line.sale_unit_price_minor ?? line.unit_price_minor ?? 0),
});

/** A fresh form: every line as it was sold, the way of paying as it was, no reason yet. */
export const blankEdit = (sale: Pick<Sale, 'lines' | 'payment_method'>): EditForm => ({
  lines: (sale.lines ?? []).map(lineStart),
  method: sale.payment_method === 'credit' ? null : (sale.payment_method as EditMethod),
  reason: '',
});

/**
 * Why a sale cannot be edited, in words, or null when it can (as far as the screen knows). Returns made against a sale and a sale
 * made from a customer order are only known to the server, which refuses with sale_has_returns and sale_from_order.
 */
export function editBlocked(sale: Pick<Sale, 'status' | 'payment_method' | 'paid_minor' | 'historical' | 'write_off'>): string | null {
  if (sale.status === 'voided') return 'This sale is already deleted.';
  if (sale.historical === true) return IMPORTED;
  if (sale.write_off !== undefined) return 'The unpaid part of this sale was written off, so it cannot be edited.';
  if (sale.payment_method === 'credit' && (sale.paid_minor ?? 0) > 0) return 'A credit sale that has had a payment or a return cannot be edited.';
  return null;
}

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/** The quantity in thousandths, or null when it is not a number above zero with at most three decimals. */
const milli = (text: string): bigint | null => {
  const clean = text.trim();
  if (!QTY.test(clean)) return null;
  const [whole = '0', fraction = ''] = clean.split('.');
  const value = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
  return value > 0n ? value : null;
};

/**
 * Issue #1022: the live check's question for each line, in the unit it was sold in (a pack keeps its own unit; the
 * edit never changes it). null for a line that is not yet a valid number, so it is not asked. Issue #1787: null too for a line left as
 * it was, which the server keeps as agreed, so how a sale was paid can be put right whatever its prices; and for the item's own
 * price at another quantity, which the server keeps as well. Any other price at another quantity is asked as a kept one, with the sale and
 * the line, so the server takes it when the buying price saved there or today's allows it (issues #1790, #1804).
 */
export function floorCheckLines(form: Pick<EditForm, 'lines'>, sale: Pick<Sale, 'id' | 'lines' | 'customer_id' | 'sale_date'>): (FloorCheckLine | null)[] {
  const start = blankEdit({ ...sale, payment_method: undefined });
  return form.lines.map((l, i) => {
    const source = sale.lines?.[i];
    const priceMinor = parseMinor(l.price, RETAIL_CURRENCY);
    const was = start.lines[i];
    const samePrice = was !== undefined && priceMinor === parseMinor(was.price, RETAIL_CURRENCY);
    if (samePrice && (milli(l.qty) === milli(was.qty) || source?.price?.source === 'retail')) return null;
    // Issue #1064: a list's band set applies only to a line priced from that list, so each line sends the list its own
    // price came from, if any, as the server judges the edited sale. Issue #1073: the edit is priced at the sale's own
    // date for the sale's buyer, so the check is too.
    const line = floorCheckLine(source?.product_id, source?.sale_unit_id, milli(l.qty) !== null ? l.qty.trim() : null, priceMinor, source?.price?.price_list_id, {
      customer_id: sale.customer_id, sale_date: sale.sale_date,
    });
    return line && samePrice ? { ...line, kept_price: true, ...(sale.id ? { sale_id: sale.id, line_no: l.lineNo } : {}) } : line;
  });
}

/** The total of a line: quantity times price, rounded half up once, as the server rounds it. Null while either is not a valid number. */
export function lineTotal(line: EditLineForm): number | null {
  const q = milli(line.qty);
  const p = parseMinor(line.price, RETAIL_CURRENCY);
  if (q === null || p === null) return null;
  return Number((q * BigInt(p) + 500n) / 1000n);
}

/** What the corrected sale comes to, or null while a line is not a valid number. */
export function newTotal(form: Pick<EditForm, 'lines'>): number | null {
  let sum = 0;
  for (const line of form.lines) {
    const total = lineTotal(line);
    if (total === null) return null;
    sum += total;
  }
  return sum;
}

const same = (a: EditLineForm, b: EditLineForm): boolean => milli(a.qty) === milli(b.qty) && parseMinor(a.price, RETAIL_CURRENCY) === parseMinor(b.price, RETAIL_CURRENCY);

/** True when something differs from the sale as it was sold. */
export function editChanged(form: EditForm, sale: Pick<Sale, 'lines' | 'payment_method'>): boolean {
  const start = blankEdit(sale);
  return form.method !== start.method || form.lines.some((l, i) => start.lines[i] === undefined || !same(l, start.lines[i]!));
}

/** What stops the edit being saved, in plain words, or null. */
export function editProblem(form: EditForm, sale: Pick<Sale, 'lines' | 'payment_method'>, reasonsAsked = true): string | null {
  for (const [i, line] of form.lines.entries()) {
    const name = sale.lines?.[i]?.description ?? `line ${i + 1}`;
    if (milli(line.qty) === null) return `Enter a quantity above zero for ${name}, with at most three decimals.`;
    if (parseMinor(line.price, RETAIL_CURRENCY) === null) return `Enter the price of ${name} as a whole amount.`;
  }
  if (!editChanged(form, sale)) return 'Change a price, a quantity or how it was paid first.';
  // ADR-148: with the Owner's require_change_reasons off the reason is a note; the server keeps "Edited" when it is empty.
  if (reasonsAsked && reasonOf(form.reason) === null) return `Say why, in at least ${MIN_REASON} characters.`;
  return null;
}

/** The request as it is sent: every line by number, with only what differs from the sale; the way of paying when it changed. */
export function buildEditRequest(form: EditForm, sale: Pick<Sale, 'lines' | 'payment_method'>, reasonsAsked = true): SaleEditRequest {
  const start = blankEdit(sale);
  const lines = form.lines.map((l, i) => {
    const was = start.lines[i];
    const price = parseMinor(l.price, RETAIL_CURRENCY);
    return {
      line_no: l.lineNo,
      ...(was !== undefined && milli(l.qty) !== milli(was.qty) ? { qty: l.qty.trim() } : {}),
      ...(price !== null && price !== parseMinor(was?.price ?? '', RETAIL_CURRENCY) ? { unit_price_minor: price } : {}),
    };
  });
  const reason = reasonOf(form.reason) ?? (reasonsAsked ? null : form.reason.trim());
  if (reason === null) throw new Error('reason too short');
  return { reason, lines, ...(form.method !== null && form.method !== start.method ? { payment_method: form.method } : {}) };
}

const codeOf = (error: unknown): string | undefined => (error instanceof RetailError ? error.code : undefined);

/** Refusals that mean the sale moved on since the screen read it: it was deleted, paid on, returned against or written off. */
export const editMovedOn = (error: unknown): boolean => ['sale_voided', 'sale_has_payments', 'sale_has_returns', 'sale_written_off'].includes(codeOf(error) ?? '');

/** What to tell the person about a failed edit, when the plain refusal alone would leave them stuck. */
export function editFailureWords(error: unknown): unknown {
  if (codeOf(error) === 'idempotency_key_reused') return new Error('This edit was changed after it was first sent, so the form has been reset. Check the sale, then try again.');
  if (editMovedOn(error)) return new Error('This sale changed while you were looking at it. It has been reloaded; check its state.');
  return error;
}

/** A sentence for the result of an edit. */
export const editedWords = (oldNo: string | undefined, newNo: string | undefined): string =>
  `${oldNo ? `Sale ${oldNo}` : 'The sale'} was replaced by ${newNo ? `sale ${newNo}` : 'the corrected sale'}, with the same date.`;
