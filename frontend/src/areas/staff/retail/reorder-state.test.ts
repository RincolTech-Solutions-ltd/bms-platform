import { describe, expect, it } from 'vitest';
import type { Reorder, ReorderBuildLine, ReorderLine } from '../../../api/reorder';
import { ALL, DEFAULT_LEAD_DAYS, MAX_BUILD_LINES, MAX_ORDERS, ORDER_LINES, buildLines, fitsOneTap, leadDaysChanged, leadDaysProblem, leadDaysValue, lineFacts, madeHides, orderCaption, orderCount, pressKey, runsOutWords, suggestionWords } from './reorder-state';

// The Running out page's words and order lines (issue #1150, ADR-177, FR-RET-125). Fabricated names and figures.

// Each line is its own typed constant, so a test never reads a list entry that may be missing.
const CARTON_LINE: ReorderLine = { branch_id: 'b1', branch_name: 'Test Shop 01', product_id: 'p1', description: 'Test Item 01', unit: 'piece', left: '2.000', on_order: '0.000', sold_per_week: '4.667', days_left: 3, unit_id: 'u1', buy_unit: 'carton', pack_factor: '10.000', qty: '2.000', base_qty: '20.000', cost_minor: 1_000, line_total_minor: 2_000 };
const PIECE_LINE: ReorderLine = { branch_id: 'b2', branch_name: 'Test Shop 02', product_id: 'p1', description: 'Test Item 01', unit: 'piece', left: '0.000', on_order: '5.000', sold_per_week: '1.000', days_left: 0, buy_unit: 'piece', pack_factor: '1.000', qty: '3.000', cost_minor: 100, line_total_minor: 300 };

const PLAN: Reorder = {
  as_of: '2026-12-17',
  currency: 'UGX',
  suppliers: [
    { supplier_id: 's1', supplier_name: 'Test Supplier 01', lead_days_used: 7, total_minor: 2_300, lines: [CARTON_LINE, PIECE_LINE] },
    { supplier_id: 's2', supplier_name: 'Test Supplier 02', lead_days_used: 7, total_minor: 300, lines: [{ ...PIECE_LINE, product_id: 'p3' }] },
    { lead_days_used: 7, lines: [{ branch_id: 'b1', product_id: 'p2', description: 'Test Item 02', unit: 'piece', left: '1.000', qty: '4.000', days_left: 1 }] },
  ],
};

/** `n` lines of one supplier at one shop, each a different item. */
const many = (n: number, supplier = 's1', branch = 'b1'): ReorderBuildLine[] =>
  Array.from({ length: n }, (_, i) => ({ supplier_id: supplier, branch_id: branch, product_id: `p${i}`, qty: '1', cost_minor: 100 }));

describe('the running out words', () => {
  it('says when an item runs out in plain words', () => {
    expect(runsOutWords(0)).toBe('Out now');
    expect(runsOutWords(1)).toBe('Runs out tomorrow');
    expect(runsOutWords(3)).toBe('Runs out in 3 days');
  });

  it('says the shop, what is left, what is on order and the pace', () => {
    expect(lineFacts(CARTON_LINE)).toBe('Test Shop 01: 2 pieces left, sells about 4.667 a week');
    expect(lineFacts(PIECE_LINE)).toBe('Test Shop 02: 0 pieces left, 5 on order, sells about 1 a week');
    // Out for the whole 8 weeks: still listed, and the line says why it sold nothing.
    expect(lineFacts({ ...PIECE_LINE, on_order: '0.000', sold_per_week: '0.000' })).toBe('Test Shop 02: 0 pieces left, none sold in 8 weeks while out');
  });

  it('says a carton with what it holds, and a typed number changes it', () => {
    expect(suggestionWords(CARTON_LINE)).toBe('2 carton (20 piece)');
    expect(suggestionWords(CARTON_LINE, '3')).toBe('3 carton (30 piece)');
  });
});

describe('the lines one tap sends', () => {
  it('sends every line of a named supplier at its suggestion, never an item with no supplier', () => {
    const lines = buildLines(PLAN);
    expect(lines).toEqual([
      { supplier_id: 's1', branch_id: 'b1', product_id: 'p1', unit_id: 'u1', qty: '2', cost_minor: 1_000 },
      { supplier_id: 's1', branch_id: 'b2', product_id: 'p1', unit_id: undefined, qty: '3', cost_minor: 100 },
      { supplier_id: 's2', branch_id: 'b2', product_id: 'p3', unit_id: undefined, qty: '3', cost_minor: 100 },
    ]);
    expect(orderCount(lines)).toBe(3);
    expect(buildLines(undefined)).toEqual([]);
  });

  it('sends one supplier alone for its card (review of #1173)', () => {
    expect(buildLines(PLAN, 's2')).toEqual([{ supplier_id: 's2', branch_id: 'b2', product_id: 'p3', unit_id: undefined, qty: '3', cost_minor: 100 }]);
    expect(orderCount(buildLines(PLAN, 's1'))).toBe(2);
    expect(buildLines(PLAN, 'unknown')).toEqual([]);
  });

  it('sends nothing for a supplier no longer in use (review of #1173)', () => {
    const suppliers = PLAN.suppliers ?? [];
    expect(buildLines({ ...PLAN, suppliers: suppliers.map((g) => ({ ...g, active: false })) })).toEqual([]);
    expect(buildLines({ ...PLAN, suppliers: suppliers.map((g) => ({ ...g, active: false })) }, 's1')).toEqual([]);
    expect(buildLines({ ...PLAN, suppliers: suppliers.map((g) => ({ ...g, active: true })) })).toHaveLength(3);
  });
});

// JUSTIFICATION-A3: the review of #1173 round 4 asked that the Make action can always succeed; these prove the limits.
describe('a list bigger than one tap (review of #1173)', () => {
  it('counts one more order for each further 200 lines of a supplier and shop, as the server splits them', () => {
    expect(ORDER_LINES).toBe(200);
    expect(orderCount(many(200))).toBe(1);
    expect(orderCount(many(201))).toBe(2);
    expect(orderCount([...many(201), ...many(1, 's1', 'b2'), ...many(1, 's2')])).toBe(4);
  });

  it('fits one tap only up to 20 orders and 4,000 lines, so Make all never answers too many', () => {
    expect([MAX_ORDERS, MAX_BUILD_LINES]).toEqual([20, 4_000]);
    const twenty = Array.from({ length: 20 }, (_, i) => many(1, `s${i}`)).flat();
    expect(fitsOneTap(twenty)).toBe(true);
    // 3 shops and 8 suppliers: 24 orders, the case the review found.
    const shops = ['b1', 'b2', 'b3'].flatMap((b) => Array.from({ length: 8 }, (_, i) => many(1, `s${i}`, b)).flat());
    expect(orderCount(shops)).toBe(24);
    expect(fitsOneTap(shops)).toBe(false);
    // Each supplier's own lines still fit: Make this order on its card is the way out.
    expect(fitsOneTap(shops.filter((l) => l.supplier_id === 's0'))).toBe(true);
    expect(fitsOneTap(many(4_000))).toBe(true);
    expect(fitsOneTap(many(4_001))).toBe(false);
    expect(fitsOneTap([])).toBe(false);
  });
});

// JUSTIFICATION-A3: the tests the review of #1173 round 3 asked for (an inactive supplier, only a change sent).
describe('the delivery days sent (review of #1173)', () => {
  it('sends only a change, so a box that opened empty never clears saved days', () => {
    expect(leadDaysChanged(60, '60')).toBe(false);
    expect(leadDaysChanged(60, ' 60 ')).toBe(false);
    expect(leadDaysChanged(undefined, '')).toBe(false);
    expect(leadDaysChanged(60, '30')).toBe(true);
    expect(leadDaysChanged(undefined, '7')).toBe(true);
    // Emptying a box that held 60 is the one way to clear them.
    expect(leadDaysChanged(60, '')).toBe(true);
    expect(DEFAULT_LEAD_DAYS).toBe(7);
  });
});

describe('the delivery days page (issue #1150, FR-RET-125)', () => {
  it('takes whole days from 0 to 90, and an empty box clears them', () => {
    expect([leadDaysProblem(''), leadDaysProblem(' 0 '), leadDaysProblem('10'), leadDaysProblem('90')]).toEqual([null, null, null, null]);
    expect([leadDaysValue(''), leadDaysValue(' 0 '), leadDaysValue('10')]).toEqual([null, 0, 10]);
  });

  it('says what is wrong with bad input, so it never clears the days by mistake', () => {
    for (const bad of ['abc', '2.5', '-3', '7 days']) expect(leadDaysProblem(bad), bad).toMatch(/whole number/);
    expect(leadDaysProblem('91')).toMatch(/90 days or fewer/);
  });
});

describe('the key of a Make orders press (review of #1173)', () => {
  it('keeps one key while the same thing is ordered from the plan on screen, and takes a new one for a newer plan', () => {
    const keys = ['k1', 'k2', 'k3'];
    const fresh = () => keys.shift() ?? 'none';
    const first = pressKey(null, ALL, 100, fresh);
    expect(first).toEqual({ key: 'k1', scope: ALL, planAt: 100 });
    expect(pressKey(first, ALL, 100, fresh)).toBe(first);
    expect(pressKey(first, ALL, 200, fresh)).toEqual({ key: 'k2', scope: ALL, planAt: 200 });
    // Another supplier's card is another order: its own key.
    expect(pressKey(first, 's1', 100, fresh)).toEqual({ key: 'k3', scope: 's1', planAt: 100 });
  });

  it('hides a Make action until a list loaded after its orders were made, even one that reloaded during the press', () => {
    const made = [{ scope: 's1', madeAt: 500, built: {} }];
    // A reload that landed while the orders were being made (400) is older than the answer (500): still hidden.
    expect(madeHides(made, 's1', 400)).toBe(true);
    expect(madeHides(made, 's1', 500)).toBe(true);
    expect(madeHides(made, 's1', 501)).toBe(false);
    // A card's orders hide Make all, not another supplier's card.
    expect(madeHides(made, ALL, 400)).toBe(true);
    expect(madeHides(made, 's2', 400)).toBe(false);
    // Make all hides every card.
    expect(madeHides([{ scope: ALL, madeAt: 500, built: {} }], 's2', 400)).toBe(true);
    expect(madeHides([], ALL, 0)).toBe(false);
  });
});

describe('the words with the order on WhatsApp', () => {
  it('names the supplier, the order, the business and the day wanted', () => {
    expect(orderCaption({ order_no: 'PO-HQ-000001', supplier_name: 'Test Supplier 01', expected_on: '24 Dec 2026' }, 'Test Shop'))
      .toBe('Hello Test Supplier 01, here is our order PO-HQ-000001 from Test Shop. We would like it by 24 Dec 2026. Please confirm what you can deliver.');
    expect(orderCaption({ order_no: 'PO-HQ-000002' })).toBe('Hello, here is our order PO-HQ-000002. Please confirm what you can deliver.');
  });
});
