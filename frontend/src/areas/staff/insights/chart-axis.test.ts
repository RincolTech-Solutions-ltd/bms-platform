import { describe, expect, it } from 'vitest';
import { axisOf } from './charts';

// Issue #1778: with every value a loss the axis went from millions under zero to 1 over it, and "0" and "1" stood on one place.

describe('axisOf', () => {
  it.each([
    ['only profits', [3_000_000, 9_000_000], { min: 0, max: 10_000_000, ticks: [0, 5_000_000, 10_000_000] }],
    ['only losses', [-3_000_000, -9_000_000], { min: -10_000_000, max: 0, ticks: [-10_000_000, -5_000_000, 0] }],
    ['a profit and a loss of one size', [9_000_000, -9_000_000], { min: -10_000_000, max: 10_000_000, ticks: [-10_000_000, 0, 10_000_000] }],
    ['a small profit beside a large loss', [90_000, -9_000_000], { min: -10_000_000, max: 100_000, ticks: [-10_000_000, 0] }],
    ['a small loss beside a large profit', [9_000_000, -90_000], { min: -100_000, max: 10_000_000, ticks: [0, 10_000_000] }],
  ])('%s', (_, values, axis) => {
    expect(axisOf(values)).toEqual(axis);
  });

  it('has a height with nothing in it, and keeps the top it is given', () => {
    const none = axisOf([]);
    expect(none.max).toBeGreaterThan(none.min);
    expect(axisOf([2_500], 10_000)).toEqual({ min: 0, max: 10_000, ticks: [0, 5_000, 10_000] });
  });
});
