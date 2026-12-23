import { describe, expect, it } from 'vitest';
import { orderFrom } from './group-pick';
import { ordinaryCase } from './naming-rules';

// Issue #1444: one tap on a phone chooses the first group, and the rest follows as usual, never a year under a month.
describe('the one-tap group choice', () => {
  const usual = ['branch', 'year', 'month', 'category', 'day'];
  it('puts what was chosen first and keeps the usual order under it', () => {
    expect(orderFrom(usual, 'category')).toEqual(['category', 'branch', 'year', 'month', 'day']);
    expect(orderFrom(usual, 'month')).toEqual(['month', 'branch', 'category', 'day']);
    expect(orderFrom(usual, 'day', 'category')).toEqual(['day', 'category', 'branch']);
    expect(orderFrom(usual, 'item')).toEqual(['item', ...usual]);
  });
});

describe('a name on screen in ordinary case', () => {
  it('lowers a name kept all in capitals, codes aside, and leaves any other as it is', () => {
    expect(ordinaryCase('BULBS AND TV STANDS')).toBe('Bulbs and TV stands');
    expect(ordinaryCase('CABLES, 2X4 ELECTRICAL')).toBe('Cables, 2X4 electrical');
    expect(ordinaryCase('Bulbs And TV')).toBe('Bulbs And TV');
    expect(ordinaryCase('TV')).toBe('TV');
  });
});
