import { describe, expect, it } from 'vitest';
import { RetailError, type Sale } from '../../../api/retail';
import { blankEdit, buildEditRequest, editBlocked, editChanged, editFailureWords, editMovedOn, editProblem, editedWords, floorCheckLines, lineTotal, newTotal, qtyText } from './edit-sale-state';

// The rules of Edit this sale (issue #1010) that the form shows before anything is sent. Fabricated names and amounts.

const gg2: Sale = {
  id: 's1',
  sale_no: 'RS00000001',
  branch_id: 'b1',
  sale_date: '2026-12-03',
  payment_method: 'cash',
  status: 'completed',
  total_minor: 20000,
  paid_minor: 20000,
  lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Item gg2', qty: '1.000', unit_price_minor: 20000, line_total_minor: 20000 }],
};
/** The form with another price typed on every line, so each is asked about. */
const dearer = (form: ReturnType<typeof blankEdit>) => ({ ...form, lines: form.lines.map((l) => ({ ...l, price: '12345' })) });
const withReason = (form: ReturnType<typeof blankEdit>) => ({ ...form, reason: 'Wrong price typed' });

describe('the form a sale starts with', () => {
  it('holds every line as it was sold and the way it was paid, with no reason', () => {
    expect(blankEdit(gg2)).toEqual({ lines: [{ lineNo: 1, qty: '1', price: '20000' }], method: 'cash', reason: '' });
  });

  it('uses the pack the line was sold in, with its own quantity and price', () => {
    const pack: Sale = { ...gg2, lines: [{ ...gg2.lines![0]!, qty: '24.000', sale_qty: '2.000', sale_unit_price_minor: 240000, sale_unit_id: 'u1' }] };
    expect(blankEdit(pack).lines).toEqual([{ lineNo: 1, qty: '2', price: '240000' }]);
  });

  it('leaves the way of paying out for a credit sale, which keeps it', () => {
    expect(blankEdit({ ...gg2, payment_method: 'credit' }).method).toBeNull();
  });

  it('writes a quantity without trailing zeros', () => {
    expect([qtyText('2.500'), qtyText('3.000'), qtyText('10'), qtyText('0.250')]).toEqual(['2.5', '3', '10', '0.25']);
  });
});

describe('what stops an edit', () => {
  it('lets the gg2 case through: the price from 20,000 to 25,000 with a reason', () => {
    const form = withReason({ ...blankEdit(gg2), lines: [{ lineNo: 1, qty: '1', price: '25000' }] });
    expect(editProblem(form, gg2)).toBeNull();
    expect(editChanged(form, gg2)).toBe(true);
  });

  it('asks for a change first, then for a reason of five characters', () => {
    expect(editProblem(withReason(blankEdit(gg2)), gg2)).toBe('Change a price, a quantity or how it was paid first.');
    const changed = { ...blankEdit(gg2), lines: [{ lineNo: 1, qty: '1', price: '25000' }] };
    expect(editProblem(changed, gg2)).toBe('Say why, in at least 5 characters.');
    expect(editProblem({ ...changed, reason: ' oops ' }, gg2)).toBe('Say why, in at least 5 characters.');
  });

  it('refuses a quantity that is not above zero or has more than three decimals, and a price that is not an amount', () => {
    const base = withReason(blankEdit(gg2));
    for (const qty of ['0', '', 'abc', '1.2345', '-1']) {
      expect(editProblem({ ...base, lines: [{ lineNo: 1, qty, price: '25000' }] }, gg2), qty).toMatch(/^Enter a quantity above zero for Test Item gg2/);
    }
    expect(editProblem({ ...base, lines: [{ lineNo: 1, qty: '1', price: '25 000x' }] }, gg2)).toBe('Enter the price of Test Item gg2 as a whole amount.');
  });

  it('does not count 1.0 or 1.000 for 1 as a change, and sends no quantity for it', () => {
    for (const qty of ['1.0', '1.000', ' 1 ']) {
      const form = withReason({ ...blankEdit(gg2), lines: [{ lineNo: 1, qty, price: '25000' }] });
      expect(editChanged({ ...form, lines: [{ lineNo: 1, qty, price: '20000' }] }, gg2), qty).toBe(false);
      expect(buildEditRequest(form, gg2).lines, qty).toEqual([{ line_no: 1, unit_price_minor: 25000 }]);
    }
  });

  it('counts a changed way of paying as a change', () => {
    const form = withReason({ ...blankEdit(gg2), method: 'mobile_money' as const });
    expect(editProblem(form, gg2)).toBeNull();
  });
});

describe('the corrected total', () => {
  it('multiplies quantity by price and rounds half up once, as the server does', () => {
    expect(lineTotal({ lineNo: 1, qty: '2.5', price: '1001' })).toBe(2503);
    expect(lineTotal({ lineNo: 1, qty: '0.001', price: '500' })).toBe(1);
    expect(lineTotal({ lineNo: 1, qty: '0.001', price: '499' })).toBe(0);
    expect(lineTotal({ lineNo: 1, qty: 'x', price: '500' })).toBeNull();
  });

  it('adds the lines, and is null while one is not a number', () => {
    expect(newTotal({ lines: [{ lineNo: 1, qty: '1', price: '25000' }, { lineNo: 2, qty: '2', price: '1500' }] })).toBe(28000);
    expect(newTotal({ lines: [{ lineNo: 1, qty: '1', price: '25000' }, { lineNo: 2, qty: '', price: '1500' }] })).toBeNull();
  });
});

describe('the request that is sent', () => {
  it('names every line and carries only what differs, with the reason trimmed', () => {
    const form = { ...blankEdit(gg2), lines: [{ lineNo: 1, qty: '1', price: '25000' }], reason: '  Wrong price typed ' };
    expect(buildEditRequest(form, gg2)).toEqual({ reason: 'Wrong price typed', lines: [{ line_no: 1, unit_price_minor: 25000 }] });
  });

  it('sends a changed quantity as text and a changed way of paying beside it', () => {
    const form = withReason({ ...blankEdit(gg2), lines: [{ lineNo: 1, qty: '2.5', price: '20000' }], method: 'bank' as const });
    expect(buildEditRequest(form, gg2)).toEqual({ reason: 'Wrong price typed', lines: [{ line_no: 1, qty: '2.5' }], payment_method: 'bank' });
  });

  it('still names the line when only the way of paying changed, so the request is never empty', () => {
    const form = withReason({ ...blankEdit(gg2), method: 'bank' as const });
    expect(buildEditRequest(form, gg2)).toEqual({ reason: 'Wrong price typed', lines: [{ line_no: 1 }], payment_method: 'bank' });
  });

  it('never sends a way of paying for a credit sale', () => {
    const credit: Sale = { ...gg2, payment_method: 'credit', paid_minor: 0 };
    const form = withReason({ ...blankEdit(credit), lines: [{ lineNo: 1, qty: '1', price: '25000' }] });
    expect(buildEditRequest(form, credit).payment_method).toBeUndefined();
  });

  it('refuses to build a request without a full reason', () => {
    expect(() => buildEditRequest({ ...blankEdit(gg2), reason: 'no' }, gg2)).toThrow();
  });
});

describe('which sales the screen keeps out of Edit', () => {
  it('offers it on a completed cash sale', () => {
    expect(editBlocked(gg2)).toBeNull();
  });

  it('says why for a deleted, imported, written off or paid credit sale', () => {
    expect(editBlocked({ ...gg2, status: 'voided' })).toBe('This sale is already deleted.');
    expect(editBlocked({ ...gg2, historical: true })).toMatch(/imported from the old records/);
    expect(editBlocked({ ...gg2, write_off: { unpaid_minor: 500 } })).toMatch(/written off/);
    expect(editBlocked({ ...gg2, payment_method: 'credit', paid_minor: 2000 })).toMatch(/had a payment or a return/);
  });

  it('offers it on a credit sale nothing has been paid on', () => {
    expect(editBlocked({ ...gg2, payment_method: 'credit', paid_minor: 0 })).toBeNull();
  });
});

describe('what is said about a refusal', () => {
  const refusal = (code: string, status = 422) => new RetailError(code, status, code);

  it('reloads for a sale that moved on, and resets for a reused key', () => {
    for (const code of ['sale_voided', 'sale_has_payments', 'sale_has_returns', 'sale_written_off']) {
      expect(editMovedOn(refusal(code)), code).toBe(true);
      expect((editFailureWords(refusal(code)) as Error).message).toMatch(/changed while you were looking/);
    }
    expect((editFailureWords(refusal('idempotency_key_reused')) as Error).message).toMatch(/form has been reset/);
  });

  it('leaves any other refusal as it is', () => {
    const other = refusal('nothing_changed');
    expect(editMovedOn(other)).toBe(false);
    expect(editFailureWords(other)).toBe(other);
  });

  it('says what was replaced by what', () => {
    expect(editedWords('RS00000001', 'RS00000002')).toBe('Sale RS00000001 was replaced by sale RS00000002, with the same date.');
    expect(editedWords(undefined, undefined)).toBe('The sale was replaced by the corrected sale, with the same date.');
  });
});

describe('the live floor check of an edited sale (issue #1064)', () => {
  it('sends each line the list its own price came from, and none for a line at the item\'s own price', () => {
    const sale: Sale = {
      ...gg2,
      price_list_id: 'wholesale',
      lines: [
        { ...gg2.lines![0]!, line_no: 1, product_id: 'p1', price: { source: 'list', price_list_id: 'wholesale' } },
        { ...gg2.lines![0]!, line_no: 2, product_id: 'p2', price: { source: 'retail' } },
      ],
    };
    const asked = floorCheckLines(dearer(blankEdit(sale)), sale);
    expect(asked[0]).toMatchObject({ product_id: 'p1', price_list_id: 'wholesale' });
    expect(asked[1]).toMatchObject({ product_id: 'p2' });
    expect(asked[1]).not.toHaveProperty('price_list_id');
  });

  it('asks at the sale\'s own date for the sale\'s buyer, as the edit is priced (issue #1073)', () => {
    const sale: Sale = { ...gg2, customer_id: 'c1', lines: [{ ...gg2.lines![0]!, line_no: 1, product_id: 'p1', price: { source: 'list', price_list_id: 'wholesale' } }] };
    expect(floorCheckLines(dearer(blankEdit(sale)), sale)[0]).toMatchObject({ product_id: 'p1', price_list_id: 'wholesale', customer_id: 'c1', sale_date: '2026-12-03' });
    // A walk-in sale sends no buyer.
    expect(floorCheckLines(dearer(blankEdit(gg2)), gg2)[0]).not.toHaveProperty('customer_id');
  });

  it('leaves out a line nobody touched, and says when only the quantity changed (issue #1787)', () => {
    const line = (source: 'list' | 'retail' | 'override') => ({ ...gg2.lines![0]!, price: { source, price_list_id: 'wholesale' } });
    const sale: Sale = { ...gg2, lines: [line('list')] };
    const start = blankEdit(sale);
    // Only how it was paid: nothing is asked, whatever the price in the list is now.
    expect(floorCheckLines(start, sale)).toEqual([null]);
    expect(floorCheckLines({ lines: [{ ...start.lines[0]!, qty: '1.0' }] }, sale)).toEqual([null]);
    const more = { lines: [{ ...start.lines[0]!, qty: '2' }] };
    expect(floorCheckLines(more, sale)[0]).toMatchObject({ qty: '2', price_minor: 20000, kept_price: true });
    expect(floorCheckLines(more, { ...gg2, lines: [line('override')] })[0]).toMatchObject({ kept_price: true });
    // Issue #1790: with the sale and the line, whose saved buying price the kept price is judged by.
    expect(floorCheckLines(more, { ...sale, id: 's7' })[0]).toMatchObject({ kept_price: true, sale_id: 's7', line_no: start.lines[0]!.lineNo });
    expect(floorCheckLines({ lines: [{ ...more.lines[0]!, price: '19000' }] }, { ...sale, id: 's7' })[0]).not.toHaveProperty('sale_id');
    // The item's own price stays good for any quantity.
    expect(floorCheckLines(more, { ...gg2, lines: [line('retail')] })).toEqual([null]);
    expect(floorCheckLines({ lines: [{ lineNo: 1, qty: '2', price: '19000' }] }, sale)[0]).not.toHaveProperty('kept_price');
  });
});
