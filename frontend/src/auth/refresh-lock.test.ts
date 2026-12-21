import { afterEach, describe, expect, it, vi } from 'vitest';
import { REFRESH_LOCK, REFRESH_LOCK_HOLD_MS, getAccessToken, refreshFailedOffline, refreshSession, setAccessToken } from './session';

// Review of #1349: two tabs of one browser share one refresh cookie, and two rotations of it at the same moment read as reuse
// and revoke the session everywhere (ADR-014). The rotation runs under a browser lock shared by the tabs, so they take turns.
// Every value is fabricated.

/** A stand-in for navigator.locks: one holder at a time per name, the next waits until the holder's promise settles. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const log: string[] = [];
  let held = 0;
  return {
    log,
    held: () => held,
    request(name: string, callback: () => Promise<unknown>) {
      const before = tails.get(name) ?? Promise.resolve();
      const run = before.then(async () => {
        held += 1;
        log.push(`take ${name}`);
        try {
          return await callback();
        } finally {
          held -= 1;
          log.push(`give ${name}`);
        }
      });
      tails.set(name, run.catch(() => undefined));
      return run;
    },
  };
}

const answer = (token: string) => new Response(JSON.stringify({ access_token: token }), { status: 200 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setAccessToken(null);
});

describe('one rotation at a time across tabs', () => {
  it('rotates inside the browser lock, and a second tab waiting on it rotates only after the first is done', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    const order: string[] = [];
    let finish!: () => void;
    const otherTab = locks.request(REFRESH_LOCK, () => new Promise<void>((resolve) => (finish = resolve)).then(() => { order.push('other tab rotated'); }));
    vi.stubGlobal('fetch', vi.fn(async () => {
      order.push('this tab rotated');
      return answer('test-token-new');
    }));
    const ok = refreshSession();
    await Promise.resolve();
    expect(order).toEqual([]);
    finish();
    await otherTab;
    expect(await ok).toBe(true);
    expect(order).toEqual(['other tab rotated', 'this tab rotated']);
    expect(getAccessToken()).toBe('test-token-new');
    expect(locks.held()).toBe(0);
  });

  it('rotates without the lock when the browser has none, or refuses it', async () => {
    vi.stubGlobal('navigator', { locks: undefined });
    vi.stubGlobal('fetch', vi.fn(async () => answer('test-token-a')));
    expect(await refreshSession()).toBe(true);
    vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new DOMException('No locks here.', 'SecurityError')) } });
    vi.stubGlobal('fetch', vi.fn(async () => answer('test-token-b')));
    expect(await refreshSession()).toBe(true);
    expect(getAccessToken()).toBe('test-token-b');
  });

  it('ends the rotation call itself after the cap, so a hidden tab cannot keep the lock', async () => {
    vi.useFakeTimers();
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Ended.', 'AbortError'))));
    }));
    const ok = refreshSession();
    await vi.advanceTimersByTimeAsync(REFRESH_LOCK_HOLD_MS + 1);
    expect(signal?.aborted).toBe(true);
    expect(await ok).toBe(false);
    expect(refreshFailedOffline()).toBe(true);
    expect(locks.held()).toBe(0);
  });

  // Last: the hung rotation stays in flight in this module for good.
  it('never holds the lock longer than the cap while a rotation hangs', async () => {
    vi.useFakeTimers();
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));
    void refreshSession();
    await vi.advanceTimersByTimeAsync(0);
    expect(locks.held()).toBe(1);
    await vi.advanceTimersByTimeAsync(REFRESH_LOCK_HOLD_MS + 1);
    expect(locks.held()).toBe(0);
  });
});
