import { describe, expect, it } from 'vitest';
import type { AgencyDay } from '../../../api/agency';
import type { Me } from '../../../api/client';
import { answerWords, maySeeAll, nextStep, showAgency, startingAmounts, totalOf } from './state';

// Agent banking (issue #1878, ADR-257, FR-AGB-02 to FR-AGB-07): what the pages decide. Fabricated lines and round amounts.

const day = (over: Partial<AgencyDay> = {}): AgencyDay => ({
  branch_id: 'b1',
  business_date: '2026-12-16',
  currency: 'UGX',
  state: 'not_started',
  lines: [{ id: 'l1', name: 'Test Bank A', active: true }, { id: 'l2', name: 'Test Network B', active: true }],
  movements: [],
  sums: { put_in_minor: 0, taken_out_minor: 0 },
  may_correct_morning: false,
  may_correct_evening: false,
  ...over,
});

const count = (cash: number, a: number, b: number) => ({
  revision: 1,
  cash_minor: cash,
  floats: [{ line_id: 'l1', amount_minor: a }, { line_id: 'l2', amount_minor: b }],
  total_minor: cash + a + b,
  counted_at: '2026-12-16T05:00:00Z',
  earlier: [],
});

const me = (permissions: string[]) => ({ permissions }) as unknown as Me;

describe('agent banking state', () => {
  it('FR-AGB-03: says All correct, missing or extra in plain words', () => {
    expect(answerWords({ put_in_minor: 0, taken_out_minor: 0, difference_minor: 0 }, 'UGX')).toBe('All correct');
    expect(answerWords({ put_in_minor: 0, taken_out_minor: 0, difference_minor: -20000 }, 'UGX')).toBe('UGX 20,000 missing');
    expect(answerWords({ put_in_minor: 0, taken_out_minor: 0, difference_minor: 5000 }, 'UGX')).toBe('UGX 5,000 extra');
    expect(answerWords({ put_in_minor: 0, taken_out_minor: 0 }, 'UGX')).toBeNull();
  });

  it('FR-AGB-02: one thing to do next, yesterday first while it is open', () => {
    expect(nextStep(day(), '2026-12-16')).toBe('morning');
    expect(nextStep(day({ morning: count(1, 0, 0) }), '2026-12-16')).toBe('during');
    expect(nextStep(day({ morning: count(1, 0, 0), evening: count(1, 0, 0) }), '2026-12-16')).toBe('closed');
    expect(nextStep(day({ business_date: '2026-12-15', morning: count(1, 0, 0) }), '2026-12-16')).toBe('close_yesterday');
  });

  it('FR-AGB-02: the morning starts from last evening, the evening starts empty', () => {
    const d = day({ hint: { business_date: '2026-12-15', cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 50000 }], total_minor: 150000 } });
    expect(startingAmounts(d, 'morning')).toEqual({ cash: 100000, floats: { l1: 50000, l2: null } });
    expect(startingAmounts(d, 'evening')).toEqual({ cash: null, floats: { l1: null, l2: null } });
    expect(totalOf(100000, { l1: 50000, l2: null })).toBeNull();
    expect(totalOf(100000, { l1: 50000, l2: 0 })).toBe(150000);
  });

  it('FR-AGB-07: the owner always finds the page, a counter once a line exists', () => {
    expect(showAgency(me(['core.agency.count', 'core.agency.read_all']), false)).toBe(true);
    expect(showAgency(me(['core.agency.count']), false)).toBe(false);
    expect(showAgency(me(['core.agency.count']), true)).toBe(true);
    expect(showAgency(me([]), true)).toBe(false);
    expect(maySeeAll(me(['core.agency.read_all']))).toBe(false);
  });
});
