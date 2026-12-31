import { vi } from 'vitest';

// Issue #1832: every test runs on one day, Wednesday 16 December 2026, from noon in Kampala, whatever day it really is. On 1 January
// tests failed that had passed for weeks: a list that opens on the newest month found one day in it, and yesterday carried its year.
// So "today" is in the middle of a week, a month and a day, for the test and for the page it draws; the layout suite gives its browsers
// the same clock (layout/fixed-day.ts). The clock goes on from there, so a test may still measure how long something took.
// A test about another day (the 1st, last year, midnight) pins its own clock over this one. TEST_DAY=2027-01-01 runs a suite on another day.

export const FIXED_NOW = Date.parse(`${process.env.TEST_DAY || '2026-12-16'}T12:00:00+03:00`);

/** Moves the clock of this page or process by `ms`. Written to a browser as text (addInitScript), so it uses nothing from outside itself. */
export function shiftClock(ms: number): void {
  const Real = globalThis.Date;
  const now = Real.now.bind(Real);
  Real.now = () => now() + ms;
  globalThis.Date = new Proxy(Real, {
    // Read through Real.now, so a test that puts its own Date.now in place moves new Date() too.
    construct: (target, args, as) => Reflect.construct(target, args.length === 0 ? [target.now()] : args, as) as object,
    apply: (target) => new target(target.now()).toString(),
  });
  Real.prototype.constructor = globalThis.Date;
}

/** How far this process's clock is moved, the same for its browsers. */
export const SHIFT_MS = FIXED_NOW - Date.now();
shiftClock(SHIFT_MS);

// vi.useRealTimers puts back the Date that was there before this file ran.
const shifted = globalThis.Date;
const useRealTimers = vi.useRealTimers;
vi.useRealTimers = () => {
  useRealTimers.call(vi);
  globalThis.Date = shifted;
  return vi;
};
