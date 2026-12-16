import { describe, expect, it } from 'vitest';
import type { Reorder } from '../../../api/reorder';
import { DEFAULT_LEAD_DAYS, buildLines, leadDaysChanged, leadDaysProblem, leadDaysValue, lineFacts, orderCaption, orderCount, pressKey, runsOutWords, suggestionWords } from './reorder-state';

// The Running out page's words and order lines (issue #1150, ADR-177, FR-RET-124). Fabricated names and figures.

const PLAN: Reorder = {
  as_of: '2026-12-17',
  currency: 'UGX',
  suppliers: [
    {
      supplier_id: 's1', supplier_name: 'Test Supplier 01', lead_days_used: 7, total_minor: 2_000,
      lines: [
        { branch_id: 'b1', branch_name: 'Test Shop 01', product_id: 'p1', description: 'Test Item 01', unit: 'piece', left: '2.000', on_order: '0.000', sold_per_week: '4.667', days_left: 3, unit_id: 'u1', buy_unit: 'carton', pack_factor: '10.000', qty: '2.000', base_qty: '20.000', cost_minor: 1_000, line_total_minor: 2_000 },
        { branch_id: 'b2', branch_name: 'Test Shop 02', product_id: 'p1', description: 'Test Item 01', unit: 'piece', left: '0.000', on_order: '5.000', sold_per_week: '1.000', days_left: 0, buy_unit: 'piece', pack_factor: '1.000', qty: '3.000', cost_minor: 100, line_total_minor: 300 },
      ],
    },
    { lead_days_used: 7, lines: [{ branch_id: 'b1', product_id: 'p2', description: 'Test Item 02', unit: 'piece', left: '1.000', qty: '4.000', days_left: 1 }] },
  ],
};

describe('the running out words', () => {
  it('says when an item runs out in plain words', () => {
    expect(runsOutWords(0)).toBe('Out now');
    expect(runsOutWords(1)).toBe('Runs out tomorrow');
    expect(runsOutWords(3)).toBe('Runs out in 3 days');
  });

  it('says the shop, what is left, what is on order and the pace', () => {
    const [first, second] = PLAN.suppliers?.[0].lines ?? [];
    expect(lineFacts(first)).toBe('Test Shop 01: 2 piece left, sells about 4.667 a week');
    expect(lineFacts(second)).toBe('Test Shop 02: 0 piece left, 5 on order, sells about 1 a week');
    // Out for the whole 8 weeks: still listed, and the line says why it sold nothing.
    expect(lineFacts({ ...second, on_order: '0.000', sold_per_week: '0.000' })).toBe('Test Shop 02: 0 piece left, none sold in 8 weeks while out');
  });

  it('says a carton with what it holds, and a typed number changes it', () => {
    const first = PLAN.suppliers?.[0].lines?.[0] ?? {};
    expect(suggestionWords(first)).toBe('2 carton (20 piece)');
    expect(suggestionWords(first, '3')).toBe('3 carton (30 piece)');
  });
});

describe('the lines one tap sends', () => {
  it('sends every line of a named supplier at its suggestion, never an item with no supplier', () => {
    const lines = buildLines(PLAN);
    expect(lines).toEqual([
      { supplier_id: 's1', branch_id: 'b1', product_id: 'p1', unit_id: 'u1', qty: '2', cost_minor: 1_000 },
      { supplier_id: 's1', branch_id: 'b2', product_id: 'p1', unit_id: undefined, qty: '3', cost_minor: 100 },
    ]);
    expect(orderCount(lines)).toBe(2);
    expect(buildLines(undefined)).toEqual([]);
  });

  it('sends nothing for a supplier no longer in use (review of #1173)', () => {
    const suppliers = PLAN.suppliers ?? [];
    expect(buildLines({ ...PLAN, suppliers: suppliers.map((g) => ({ ...g, active: false })) })).toEqual([]);
    expect(buildLines({ ...PLAN, suppliers: suppliers.map((g) => ({ ...g, active: true })) })).toHaveLength(2);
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

describe('the delivery days page (issue #1150, FR-RET-124)', () => {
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
  it('keeps one key while the plan on screen is the one ordered from, and takes a new one only for a newer plan', () => {
    const keys = ['k1', 'k2'];
    const fresh = () => keys.shift() ?? 'none';
    const first = pressKey(null, 100, fresh);
    expect(first).toEqual({ key: 'k1', planAt: 100 });
    expect(pressKey(first, 100, fresh)).toBe(first);
    expect(pressKey(first, 200, fresh)).toEqual({ key: 'k2', planAt: 200 });
  });
});

describe('the words with the order on WhatsApp', () => {
  it('names the supplier, the order, the business and the day wanted', () => {
    expect(orderCaption({ order_no: 'PO-HQ-000001', supplier_name: 'Test Supplier 01', expected_on: '24 Dec 2026' }, 'Test Shop'))
      .toBe('Hello Test Supplier 01, here is our order PO-HQ-000001 from Test Shop. We would like it by 24 Dec 2026. Please confirm what you can deliver.');
    expect(orderCaption({ order_no: 'PO-HQ-000002' })).toBe('Hello, here is our order PO-HQ-000002. Please confirm what you can deliver.');
  });
});
