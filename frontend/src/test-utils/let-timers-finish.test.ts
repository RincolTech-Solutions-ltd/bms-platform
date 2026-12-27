import { afterEach, describe, expect, it, vi } from 'vitest';
import { letTimersFinish } from './let-timers-finish';

afterEach(() => vi.useRealTimers());

describe('waiting for the last timers of a test file (#1602)', () => {
  it('runs a timer that was already set, and the one that timer sets', async () => {
    const ran: string[] = [];
    setTimeout(() => {
      ran.push('first');
      setTimeout(() => ran.push('second'), 0);
    }, 0);
    await letTimersFinish();
    expect(ran).toEqual(['first', 'second']);
  });

  it('does not hang when a test left fake timers on', async () => {
    vi.useFakeTimers();
    await letTimersFinish();
    expect(vi.isFakeTimers()).toBe(true);
  });
});
