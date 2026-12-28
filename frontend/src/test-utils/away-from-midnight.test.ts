import { describe, expect, it } from 'vitest';
import { businessToday } from '../api/business-day';
import { NEAR_MS, waitPastMidnight } from './away-from-midnight';

// Issue #1627: on the real clock no test file has midnight in Kampala in its middle.
describe('a test file that starts near midnight', () => {
  const at = (time: string) => Date.parse(time);

  it('waits until the new day has begun, and never otherwise', () => {
    expect(waitPastMidnight(at('2026-12-27T20:59:30Z'))).toBe(31_000);
    expect(waitPastMidnight(at('2026-12-27T20:59:59.999Z'))).toBe(1001);
    expect(waitPastMidnight(at('2026-12-27T21:00:00Z'))).toBe(0);
    expect(waitPastMidnight(at('2026-12-27T20:58:00Z'))).toBe(0);
    expect(waitPastMidnight(at('2026-12-27T09:00:00Z'))).toBe(0);
  });

  it('has the same day from its start to its end, at every second of the last five minutes', () => {
    for (let s = 0; s < 300; s += 1) {
      const now = at('2026-12-27T20:55:00Z') + s * 1000;
      const start = now + waitPastMidnight(now);
      expect(businessToday(new Date(start + NEAR_MS - 1))).toBe(businessToday(new Date(start)));
    }
  });
});
