import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessToday } from '../api/business-day';
import { FIXED_NOW } from './fixed-day';

// Issue #1832: the day a test runs on is never the day it really is.
describe('the day of the tests', () => {
  afterEach(() => void vi.useRealTimers());
  const near = (ms: number) => expect(Math.abs(ms - FIXED_NOW)).toBeLessThan(300_000);

  it('is the fixed one for every way to read the clock, and the clock goes on', async () => {
    near(Date.now());
    near(new Date().getTime());
    near(Date.parse(Date()));
    expect(businessToday()).toBe(process.env.TEST_DAY || '2026-12-16');
    const before = Date.now();
    await new Promise((done) => setTimeout(done, 30));
    expect(Date.now() - before).toBeGreaterThanOrEqual(25);
  });

  it('leaves every other date as it is', () => {
    expect(new Date('2027-01-01T00:00:00Z').toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(new Date(2027, 0, 1).getFullYear()).toBe(2027);
    expect(new Date() instanceof Date).toBe(true);
    expect(new Date().constructor).toBe(Date);
  });

  it('is there again after a test that had a clock of its own', () => {
    for (const way of [() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T09:00:00Z') }), () => vi.setSystemTime('2030-06-01T09:00:00Z')]) {
      way();
      expect(businessToday()).toBe('2030-06-01');
      vi.useRealTimers();
      near(Date.now());
      near(new Date().getTime());
    }
    // Fake timers with no time of their own start on the fixed day too.
    vi.useFakeTimers();
    near(Date.now());
  });
});
