import { afterEach, describe, expect, it, vi } from 'vitest';
import { REQUEST_DEADLINE_MS } from '../offline/connectivity';
import { getAccessToken, onPersonLeft, refreshFailedOffline, refreshSession, sentToSignIn, setAccessToken, showsFor, signedInUser, signedOutOnPurpose, subscribe } from './session';

// #112 item 7: a reload starts with no access token in memory; the staff layout calls refreshSession,
// which must sign the user back in from the HttpOnly refresh cookie while that is valid (used at least
// once every 30 days, at most 90 days from sign-in, ADR-014 as amended by #647), and send them to sign-in
// only when the server refuses it.

afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken(null);
});

const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Bms-Build': 'test' } }));

describe('session restore on reload', () => {
  it('restores the signed-in user from a valid refresh cookie with one call', async () => {
    const fetch = vi.fn(() => answer(200, { access_token: 'test-access-token-1' }));
    vi.stubGlobal('fetch', fetch);
    expect(getAccessToken()).toBeNull();
    expect(await refreshSession()).toBe(true);
    expect(getAccessToken()).toBe('test-access-token-1');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/v1/auth/refresh', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
  });

  it('shares one rotation between concurrent callers, so a reload never looks like token reuse', async () => {
    const fetch = vi.fn(() => answer(200, { access_token: 'test-access-token-2' }));
    vi.stubGlobal('fetch', fetch);
    const results = await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    expect(results).toEqual([true, true, true]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('signs out when the refresh credential is expired or revoked', async () => {
    setAccessToken('stale');
    vi.stubGlobal('fetch', vi.fn(() => answer(401, { code: 'unauthenticated' })));
    expect(await refreshSession()).toBe(false);
    expect(getAccessToken()).toBeNull();
  });

  it('treats a network failure as not signed in, without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))));
    expect(await refreshSession()).toBe(false);
  });

  // JUSTIFICATION-A3: issue #1032's one new behaviour here, a hang that must give up by REQUEST_DEADLINE_MS, needs
  // fake timers to assert the exact boundary; there is no smaller way to prove a deadline than timing it.
  // A start-up on a connection that never answers must not wait forever on the refresh cookie.
  it('gives up after REQUEST_DEADLINE_MS and reads as offline, never signing the person out', async () => {
    vi.useFakeTimers();
    try {
      setAccessToken('stale');
      // Abandoned at the deadline, not aborted (ADR-146 decision 1): the stub only settles once this test resolves it
      // itself below, so the shared `inFlight` it leaves behind does not linger into a later test.
      let resolveFetch!: (r: Response) => void;
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (resolveFetch = resolve))));
      let settled = false;
      const call = refreshSession(true).then((ok) => {
        settled = true;
        return ok;
      });
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await call).toBe(false);
      expect(refreshFailedOffline()).toBe(true);
      // Unlike an actual refusal (401), a hang keeps the token in memory so the saved profile can still be shown.
      expect(getAccessToken()).toBe('stale');
      resolveFetch(await answer(200, { access_token: 'stale' }));
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // Issue #1032 (ADR-146 decision 1): aborting the real request here would risk the very reuse the module's own
  // comment warns about if the server had already rotated the cookie, so a late answer is still used.
  it('a late success past the deadline still stores the token, never aborted away', async () => {
    vi.useFakeTimers();
    try {
      let resolveFetch!: (r: Response) => void;
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (resolveFetch = resolve))));
      const call = refreshSession(true);
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
      expect(await call).toBe(false);
      expect(refreshFailedOffline()).toBe(true);
      resolveFetch(await answer(200, { access_token: 'late-token' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(getAccessToken()).toBe('late-token');
      expect(refreshFailedOffline()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  // A second caller while the first rotation is still on its way shares it rather than starting a new one, even
  // past its own deadline: two rotations of the same cookie would look like reuse (issue #1032, ADR-146).
  it('a second caller past its own deadline still shares the one real rotation, never starting another', async () => {
    vi.useFakeTimers();
    try {
      let resolveFetch!: (r: Response) => void;
      const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (resolveFetch = resolve)));
      vi.stubGlobal('fetch', fetchMock);
      const first = refreshSession(true);
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS / 2);
      const second = refreshSession(true);
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
      expect(await first).toBe(false);
      expect(await second).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      resolveFetch(await answer(200, { access_token: 'shared-token' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(getAccessToken()).toBe('shared-token');
    } finally {
      vi.useRealTimers();
    }
  });

  // Issue #1032 review: a mid-session 401 retry (client.ts, lending-forms.ts, feedback.ts, sync-engine.ts) calls
  // refreshSession() with no argument, about one unrelated request on an otherwise working connection, not the
  // session's own identity. A timed-out `false` reads the same as a real refusal to every one of those callers (it
  // sends the person to sign-in, or stops the outbox), so unlike a start-up this caller is never given one: it
  // shares the one real rotation with no deadline of its own, past REQUEST_DEADLINE_MS and beyond, and never marks
  // the whole app offline either.
  it('a mid-session retry past the read deadline is never given up on, and never marks the whole app offline', async () => {
    vi.useFakeTimers();
    try {
      let resolveFetch!: (r: Response) => void;
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (resolveFetch = resolve))));
      let settled = false;
      const call = refreshSession().then((ok) => {
        settled = true;
        return ok;
      });
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS * 4);
      expect(settled).toBe(false);
      expect(refreshFailedOffline()).toBe(false);
      resolveFetch(await answer(200, { access_token: 'late-mid-session-token' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(await call).toBe(true);
      expect(getAccessToken()).toBe('late-mid-session-token');
    } finally {
      vi.useRealTimers();
    }
  });

  // A real refusal must still reach a mid-session caller promptly: only a hang is left unbounded, never an actual
  // answer, since a 401 reply is itself the codebase's own "sign in again" signal and nothing waits on that.
  it('a mid-session retry still resolves at once on an actual refusal, never waiting on it', async () => {
    vi.stubGlobal('fetch', vi.fn(() => answer(401, { code: 'unauthenticated' })));
    expect(await refreshSession()).toBe(false);
    expect(refreshFailedOffline()).toBe(false);
  });
});

describe('what was read for one person is dropped before the next (issue #1393)', () => {
  const part = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const tokenOf = (sub: string, n = 0) => `${part({ alg: 'none' })}.${part({ sub, n })}.sig`;

  it('drops it when a session ends by itself and when somebody else signs in, never while one person goes on', () => {
    signedOutOnPurpose();
    const drop = vi.fn();
    const off = onPersonLeft(drop);
    // The same person, a new token every few minutes.
    setAccessToken(tokenOf('person-a'));
    setAccessToken(tokenOf('person-a', 1));
    expect(drop).not.toHaveBeenCalled();
    // The session ended though nobody pressed Sign out.
    setAccessToken(null);
    sentToSignIn({ to: '/staff', search: {} });
    expect(drop).toHaveBeenCalledTimes(1);
    setAccessToken(tokenOf('person-b'));
    expect(drop).toHaveBeenCalledTimes(1);
    // Another person's sign-in arrives with no end of the session in between, as from another tab: dropped before any screen hears of it.
    const seen: number[] = [];
    const unsubscribe = subscribe(() => seen.push(drop.mock.calls.length));
    setAccessToken(tokenOf('person-c'));
    expect(seen).toEqual([2]);
    unsubscribe();
    off();
  });

  it('drops it at a sign-out on purpose, at once, and nothing more when the next person signs in', () => {
    setAccessToken(tokenOf('person-a'));
    const drop = vi.fn();
    const off = onPersonLeft(drop);
    signedOutOnPurpose();
    expect(drop).toHaveBeenCalledTimes(1);
    setAccessToken(null);
    setAccessToken(tokenOf('person-b'));
    expect(drop).toHaveBeenCalledTimes(1);
    off();
  });

  it('drops the saved profile\'s figures, shown with no network, when somebody else signs in', () => {
    signedOutOnPurpose();
    const drop = vi.fn();
    const off = onPersonLeft(drop);
    showsFor('person-a');
    setAccessToken(tokenOf('person-a'));
    expect(drop).not.toHaveBeenCalled();
    setAccessToken(tokenOf('person-b'));
    expect(drop).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('whose sign-in a request goes out under (issue #852)', () => {
  it("reads the token's person, and null with no token or one it cannot read", () => {
    const part = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    setAccessToken(`${part({ alg: 'none' })}.${part({ sub: '00000000-0000-4000-8000-0000000000a1', knd: 'staff' })}.sig`);
    expect(signedInUser()).toBe('00000000-0000-4000-8000-0000000000a1');
    setAccessToken('not-a-token');
    expect(signedInUser()).toBeNull();
    setAccessToken(null);
    expect(signedInUser()).toBeNull();
  });
});
