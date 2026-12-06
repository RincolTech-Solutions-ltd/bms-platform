import { describe, expect, it } from 'vitest';
import { createConnectivity, noteRequestAnswered, noteRequestTimedOut } from './connectivity';

// A read's own deadline feeds the same connectivity the health ping does (issue #1032, ADR-146): two deadline
// misses in a row through the API client say offline the same way two slow pings in a row already do
// (catalogue.test.ts), each kept as its own separate count, and an answer from our own server inside its deadline
// says online again at once (a late one, past the deadline the caller already gave up on, never reaches here). The
// session refresh keeps its own fallback (session.test.ts) rather than calling into this bridge. The ping's own
// "one slow ping is pinged again at once" stays covered there; these are only the new request-driven calls.

/** A connectivity whose own ping always answers at once (so `start()`'s own check() settles on a later microtask and
 * never flips the state within these tests' synchronous assertions): only `noteRequestTimedOut` and
 * `noteRequestAnswered` move it here. The browser is always online unless `online` is set false. */
function withQuietPing(online = true) {
  return createConnectivity({
    ping: async () => true,
    navigatorOnline: () => online,
    addListener: () => () => {},
    every: () => () => {},
  });
}

describe('a request past its deadline, beside the health ping (issue #1032)', () => {
  it('does nothing before start(), and nothing once stopped: only the live connectivity hears it', () => {
    const c = withQuietPing();
    expect(() => noteRequestTimedOut()).not.toThrow();
    expect(() => noteRequestAnswered()).not.toThrow();
    expect(c.online()).toBe(true);
    c.start();
    try {
      noteRequestTimedOut();
      noteRequestTimedOut();
      expect(c.online()).toBe(false);
    } finally {
      c.stop();
    }
    // Stopped: a miss from a request that was already on its way when stop() ran changes nothing more.
    noteRequestAnswered();
    expect(c.online()).toBe(false);
  });

  // JUSTIFICATION-A3: a new scenario (two overlapping instances across a remount), not a tweak of the test above it.
  it("a remount's newer live connectivity keeps hearing real traffic once the older one it replaced stops (issue #1032 review)", () => {
    const older = withQuietPing();
    older.start();
    const newer = withQuietPing();
    newer.start();
    // The older instance stops after the newer one has already taken over; it must not clear the newer one's own hold.
    older.stop();
    try {
      noteRequestTimedOut();
      noteRequestTimedOut();
      expect(newer.online()).toBe(false);
    } finally {
      newer.stop();
    }
  });

  it('is one miss alone: the state does not flip until a second one in a row', () => {
    const c = withQuietPing();
    c.start();
    try {
      expect(c.online()).toBe(true);
      noteRequestTimedOut();
      expect(c.online()).toBe(true);
      noteRequestTimedOut();
      expect(c.online()).toBe(false);
    } finally {
      c.stop();
    }
  });

  it('comes back by itself the moment any request answers, with no need to wait for the next ping', () => {
    const c = withQuietPing();
    c.start();
    try {
      noteRequestTimedOut();
      noteRequestTimedOut();
      expect(c.online()).toBe(false);
      noteRequestAnswered();
      expect(c.online()).toBe(true);
    } finally {
      c.stop();
    }
  });

  it('an answer in between resets the count: one more miss alone does not flip it', () => {
    const c = withQuietPing();
    c.start();
    try {
      noteRequestTimedOut();
      noteRequestAnswered();
      noteRequestTimedOut();
      expect(c.online()).toBe(true);
    } finally {
      c.stop();
    }
  });

  it('with the browser already offline, one miss is enough (the offline event already said so)', () => {
    const c = withQuietPing(false);
    c.start();
    try {
      expect(c.online()).toBe(false);
      noteRequestTimedOut();
      expect(c.online()).toBe(false);
    } finally {
      c.stop();
    }
  });

  it('an answer is never believed over the browser itself still saying offline (a captive portal, a cached fallback)', () => {
    const c = withQuietPing(false);
    c.start();
    try {
      noteRequestTimedOut();
      expect(c.online()).toBe(false);
      noteRequestAnswered();
      expect(c.online()).toBe(false);
    } finally {
      c.stop();
    }
  });

  it('notifies subscribers exactly when the state actually changes', () => {
    const c = withQuietPing();
    c.start();
    try {
      const seen: boolean[] = [];
      c.subscribe(() => seen.push(c.online()));
      noteRequestTimedOut();
      noteRequestTimedOut();
      noteRequestAnswered();
      expect(seen).toEqual([false, true]);
    } finally {
      c.stop();
    }
  });

  it('knownOffline (issue #1032): believes a request that already missed its deadline at once, with no ping of its own needed first', () => {
    const c = createConnectivity({
      ping: async () => true,
      navigatorOnline: () => true,
      addListener: () => () => {},
      every: () => () => {},
      knownOffline: () => true,
    });
    c.start();
    try {
      expect(c.online()).toBe(false);
    } finally {
      c.stop();
    }
  });

  it('knownOffline false (or absent) leaves start() believing the browser, as before', () => {
    const c = withQuietPing();
    c.start();
    try {
      expect(c.online()).toBe(true);
    } finally {
      c.stop();
    }
  });
});
