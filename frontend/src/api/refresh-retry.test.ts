import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1347: a request that meets an expired access token refreshes the session once and is sent once more, a write
// as much as a read, with the same body and Idempotency-Key. The person sees "Your session has ended" only when the
// refresh itself is refused. openapi-fetch keeps the fetch it finds when the client is created, so the stand-in server
// is in place before anything is imported (as deploy-gap.test.ts). Every value is fabricated.

const server = vi.hoisted(() => {
  const state = {
    /** The one access token the server accepts; anything else is answered 401 token_expired. */
    valid: 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s',
    /** What the refresh endpoint answers. */
    refresh: (): Promise<Response> => Promise.resolve(new Response(JSON.stringify({ access_token: 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s' }), { status: 200 })),
    refreshes: 0,
    writes: [] as { url: string; auth: string | null; key: string | null; body: string }[],
    /** Holds every answer to a non-refresh request until released, so concurrent requests are really in flight together. */
    gate: null as Promise<void> | null,
    /** Holds the answer to the nth request (from 1) until released, for answers that must arrive in a set order. */
    hold: null as ((n: number) => Promise<void> | undefined) | null,
    /** Answers an accepted request in place of the usual answer when it returns one (a deploy gap, say). */
    answer: null as ((request: Request, n: number) => Response | undefined) | null,
    count: 0,
  };
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
    const request = input instanceof Base ? input : new Request(new URL(String(input), 'http://localhost'), init);
    if (request.url.endsWith('/api/v1/auth/refresh')) {
      state.refreshes += 1;
      return state.refresh();
    }
    const auth = request.headers.get('Authorization');
    const body = request.method === 'GET' ? '' : await request.text();
    if (request.method !== 'GET') state.writes.push({ url: request.url, auth, key: request.headers.get('Idempotency-Key'), body });
    state.count += 1;
    const n = state.count;
    if (state.gate) await state.gate;
    await state.hold?.(n);
    if (auth !== `Bearer ${state.valid}`) {
      return new Response(JSON.stringify({ code: 'token_expired', detail: 'The access token expired; refresh the session.' }), {
        status: 401,
        headers: { 'content-type': 'application/problem+json' },
      });
    }
    const special = state.answer?.(request, n);
    if (special) return special;
    if (request.url.includes('/api/v1/retail/suppliers')) return new Response(JSON.stringify({ id: 'sup-1', name: 'Test supplier' }), { status: 201, headers: { 'content-type': 'application/json' } });
    if (request.url.includes('/api/v1/retail/purchases')) return new Response(JSON.stringify({ id: 'pur-1' }), { status: 201, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ user_id: 'u-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return state;
});

import { getAccessToken, setAccessToken } from '../auth/session';
// The tokens are shaped like real ones (header.claims.signature), so the person they are for can be read: test-person-a
// in both, with an expired and a fresh one. A token this page cannot read never counts as the same person (review of #1349).
import { branches } from './branches';
import { APP_UPDATING_CHECK, APP_UPDATING_MAYBE_SAVED, api, droppedConnection, updatingRetry } from './client';
import { sendFeedback } from './feedback';
import { RetailError, retail } from './retail';

const SESSION_ENDED = 'Your session has ended. Sign in again.';
const supplier = { name: 'Test supplier', contact: '0700000000' };
const purchase = { branch_id: 'b-1', supplier_id: 'sup-1', purchase_date: '2026-12-21', lines: [{ product_id: 'p-1', qty: '2', unit_cost_minor: 1000 }] } as never;

beforeEach(() => {
  setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImV4cGlyZWQifQ.s');
});

afterEach(() => {
  server.valid = 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s';
  server.refresh = () => Promise.resolve(new Response(JSON.stringify({ access_token: 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s' }), { status: 200 }));
  server.refreshes = 0;
  server.writes = [];
  server.gate = null;
  server.hold = null;
  server.answer = null;
  server.count = 0;
  updatingRetry.delayMs = 4000;
  setAccessToken(null);
});

describe('an expired access token during a write (issue #1347)', () => {
  it('Add supplier refreshes once, is sent again with the same body, and succeeds with no error', async () => {
    const created = await retail.createSupplier(supplier);
    expect(created).toMatchObject({ id: 'sup-1' });
    expect(server.refreshes).toBe(1);
    expect(server.writes).toHaveLength(2);
    const [first, second] = server.writes as [(typeof server.writes)[0], (typeof server.writes)[0]];
    expect(first.auth).toBe('Bearer h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImV4cGlyZWQifQ.s');
    expect(second.auth).toBe('Bearer h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    expect(second.body).toBe(first.body);
    expect(JSON.parse(second.body)).toMatchObject(supplier);
    expect(getAccessToken()).toBe('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
  });

  it('Save the purchase refreshes once and is sent again with the same Idempotency-Key and body', async () => {
    const saved = await retail.createPurchase(purchase, 'test-key-1347');
    expect(saved).toMatchObject({ id: 'pur-1' });
    expect(server.refreshes).toBe(1);
    expect(server.writes.map((w) => w.key)).toEqual(['test-key-1347', 'test-key-1347']);
    expect(server.writes[1]?.body).toBe(server.writes[0]?.body);
  });

  it('a read is still refreshed and sent again', async () => {
    const { data, error } = await api.GET('/api/v1/me');
    expect(error).toBeUndefined();
    expect(data).toMatchObject({ user_id: 'u-1' });
    expect(server.refreshes).toBe(1);
  });
});

describe('single flight', () => {
  it('two concurrent requests that meet the expired token trigger exactly one refresh and both succeed', async () => {
    let open!: () => void;
    server.gate = new Promise<void>((resolve) => (open = resolve));
    const both = Promise.all([retail.createSupplier(supplier), retail.createPurchase(purchase, 'test-key-1347-b')]);
    // Both are in flight with the expired token before either 401 comes back.
    await vi.waitFor(() => expect(server.writes).toHaveLength(2));
    server.gate = null;
    open();
    const [created, saved] = await both;
    expect(created).toMatchObject({ id: 'sup-1' });
    expect(saved).toMatchObject({ id: 'pur-1' });
    expect(server.refreshes).toBe(1);
  });

  it('a 401 that comes back after another request already rotated is sent again with the new token, without a second refresh', async () => {
    let open!: () => void;
    server.gate = new Promise<void>((resolve) => (open = resolve));
    const late = retail.createSupplier(supplier);
    await vi.waitFor(() => expect(server.writes).toHaveLength(1));
    // Another request refreshed meanwhile (here, the token simply changed in memory).
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    server.gate = null;
    open();
    expect(await late).toMatchObject({ id: 'sup-1' });
    expect(server.refreshes).toBe(0);
    expect(server.writes.map((w) => w.auth)).toEqual(['Bearer h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImV4cGlyZWQifQ.s', 'Bearer h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s']);
  });
});

describe('when the session really has ended', () => {
  it('a refused refresh still shows the sign-in message, and the write is not sent again', async () => {
    server.refresh = () => Promise.resolve(new Response(JSON.stringify({ code: 'unauthenticated' }), { status: 401, headers: { 'Bms-Build': 'test' } }));
    const failure = await retail.createSupplier(supplier).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(RetailError);
    expect((failure as RetailError).message).toBe(SESSION_ENDED);
    expect(server.refreshes).toBe(1);
    expect(server.writes).toHaveLength(1);
    expect(getAccessToken()).toBeNull();
  });

  it('a request is sent again once only: a second 401 after a good refresh is handed back', async () => {
    server.valid = 'never-accepted';
    const failure = await retail.createPurchase(purchase, 'test-key-1347-c').catch((e: unknown) => e);
    expect((failure as RetailError).status).toBe(401);
    expect(server.refreshes).toBe(1);
    expect(server.writes).toHaveLength(2);
  });

  it('a write is never sent again under another person whose session the refresh brought (issue #852)', async () => {
    const tokenFor = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;
    setAccessToken(tokenFor('person-a'));
    server.valid = tokenFor('person-b');
    server.refresh = () => Promise.resolve(new Response(JSON.stringify({ access_token: tokenFor('person-b') }), { status: 200 }));
    const failure = await retail.createSupplier(supplier).catch((e: unknown) => e);
    expect((failure as RetailError).status).toBe(401);
    expect(server.refreshes).toBe(1);
    expect(server.writes).toHaveLength(1);
  });

  it('a write that went out with no token at all is not sent again by the client', async () => {
    setAccessToken(null);
    const failure = await retail.createSupplier(supplier).catch((e: unknown) => e);
    expect((failure as RetailError).status).toBe(401);
    expect(server.writes).toHaveLength(1);
  });

  it('a 401 from a sign-in path is never refreshed', async () => {
    const { response } = await api.POST('/api/v1/auth/staff/login', { body: { email: 'test@example.com', password: 'wrong' } as never });
    expect(response.status).toBe(401);
    expect(server.refreshes).toBe(0);
  });
});

// Review of #1349.
describe('the resend after a refresh', () => {
  const gap = () => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });

  it('meets a deploy gap like any request: a keyed write is sent once more after a 502 and succeeds', async () => {
    updatingRetry.delayMs = 0;
    // 1: the expired token (401). 2: the resend after the refresh lands mid-deploy (502). 3: the deploy-gap resend.
    server.answer = (_, n) => (n === 2 ? gap() : undefined);
    const saved = await retail.createPurchase(purchase, 'test-key-1348-a');
    expect(saved).toMatchObject({ id: 'pur-1' });
    expect(server.writes.map((w) => w.key)).toEqual(['test-key-1348-a', 'test-key-1348-a', 'test-key-1348-a']);
    expect(server.writes[2]?.body).toBe(server.writes[0]?.body);
  });

  it('refreshes and sends again when a deploy-gap resend meets an access token that expired during the wait', async () => {
    updatingRetry.delayMs = 0;
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    // 1: lands mid-deploy (502), and the token expires meanwhile. 2: the deploy-gap resend meets the expired token (401).
    // 3: sent again after the refresh, and saved.
    server.answer = (_, n) => {
      if (n !== 1) return undefined;
      server.valid = 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6Im5ld2VyIn0.s';
      return gap();
    };
    server.refresh = () => Promise.resolve(new Response(JSON.stringify({ access_token: 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6Im5ld2VyIn0.s' }), { status: 200 }));
    const saved = await retail.createPurchase(purchase, 'test-key-1350-a');
    expect(saved).toMatchObject({ id: 'pur-1' });
    expect(server.refreshes).toBe(1);
    expect(server.writes.map((w) => w.key)).toEqual(['test-key-1350-a', 'test-key-1350-a', 'test-key-1350-a']);
    expect(new Set(server.writes.map((w) => w.body)).size).toBe(1);
  });

  it('words a 502 on the resend of a write without a key, never shows it raw', async () => {
    server.answer = (_, n) => (n === 2 ? gap() : undefined);
    const failure = await retail.createSupplier(supplier).catch((e: unknown) => e);
    expect((failure as Error).message).toBe(APP_UPDATING_CHECK);
    expect(server.writes).toHaveLength(2);
  });

  it('sends a file upload again whole after a 401', async () => {
    const logo = new File(['test-logo-bytes'], 'logo.png', { type: 'image/png' });
    await branches.uploadLogo({ id: 'b-1', version: 1 } as never, logo);
    expect(server.refreshes).toBe(1);
    expect(server.writes).toHaveLength(2);
    const [first, second] = server.writes as [(typeof server.writes)[0], (typeof server.writes)[0]];
    expect(first.body).toContain('test-logo-bytes');
    expect(second.body.replace(/-+[\w-]*\d+[\w-]*/g, '')).toBe(first.body.replace(/-+[\w-]*\d+[\w-]*/g, ''));
  });

  it('never sends a write again when neither token can be read: two unreadable tokens are not the same person', async () => {
    setAccessToken('test-opaque-old');
    server.valid = 'test-opaque-new';
    server.refresh = () => Promise.resolve(new Response(JSON.stringify({ access_token: 'test-opaque-new' }), { status: 200 }));
    const failure = await retail.createSupplier(supplier).catch((e: unknown) => e);
    expect((failure as RetailError).status).toBe(401);
    expect(server.writes).toHaveLength(1);
    // A read saves nothing and is still sent again.
    const { error } = await api.GET('/api/v1/me');
    expect(error).toBeUndefined();
  });
});

describe('a server that refuses the tokens it gives out (issue #1539)', () => {
  /** Another token of the same person at each refresh, none of which the server takes. */
  const refusing = () => {
    server.valid = 'none';
    server.refresh = () => Promise.resolve(new Response(JSON.stringify({ access_token: `h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s${server.refreshes}` }), { status: 200 }));
  };
  const me = () => api.GET('/api/v1/me');

  it('is asked for a few renewals, then for one a minute, and the person stays signed in', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    try {
      refusing();
      for (let i = 0; i < 10; i++) await me();
      expect(server.refreshes).toBe(3);
      expect(getAccessToken()).not.toBeNull();
      // Not "Your session has ended": nobody knows that, so it reads as a server that could not be reached and a sale stays on the phone.
      const { error, response } = await me();
      expect(response.status).toBe(503);
      expect(droppedConnection(error)).toBe(true);

      clock.mockReturnValue(61_001);
      for (let i = 0; i < 5; i++) await me();
      expect(server.refreshes).toBe(4);

      // The server is right again: the next try is taken, and a token that expires later is renewed as ever.
      clock.mockReturnValue(121_002);
      server.refresh = () => { server.valid = 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.good'; return Promise.resolve(new Response(JSON.stringify({ access_token: server.valid }), { status: 200 })); };
      expect((await me()).response.status).toBe(200);
      expect(server.refreshes).toBe(5);
      refusing();
      for (let i = 0; i < 10; i++) await me();
      expect(server.refreshes).toBe(8);
    } finally {
      clock.mockRestore();
    }
  });

  // Review of #1813: on a weak line the resend and the profile may both be lost after a renewal. No token was refused, so nothing is counted.
  it.each([
    ['no answer', () => { throw new TypeError('Failed to fetch'); }],
    ['a failure of the server', () => new Response(JSON.stringify({ code: 'internal_error' }), { status: 500, headers: { 'content-type': 'application/problem+json' } })],
    ['a gateway in place of the server', () => new Response('<html>', { status: 502 })],
  ] as const)('a renewal whose first request and profile get %s never makes a later one wait', async (_what, lost) => {
    // A token lives a quarter of an hour, so each renewal comes that long after the one before.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    let weak = false;
    server.answer = () => (weak ? lost() : undefined);
    const expire = (i: number) => {
      clock.mockReturnValue(i * 15 * 60_000);
      server.valid = 'expired';
      server.refresh = () => { server.valid = `h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.w${i}`; return Promise.resolve(new Response(JSON.stringify({ access_token: server.valid }), { status: 200 })); };
    };
    for (let i = 1; i <= 3; i++) {
      expire(i);
      weak = true;
      await api.GET('/api/v1/settings').catch(() => undefined);
      await me().catch(() => undefined);
      weak = false;
      // The token is good: an ordinary read is answered with it.
      expect((await api.GET('/api/v1/settings')).response.status).toBe(200);
      expect(server.refreshes).toBe(i);
    }
    expire(4);
    expect((await api.GET('/api/v1/settings')).response.status).toBe(200);
    expect(server.refreshes).toBe(4);
    clock.mockRestore();
  });

  it('counts one refused token once, however many requests were sent again with it', async () => {
    refusing();
    await Promise.all(Array.from({ length: 8 }, () => api.GET('/api/v1/settings')));
    expect(server.refreshes).toBe(1);
    await me();
    await me();
    expect(server.refreshes).toBe(3);
    expect((await me()).response.status).toBe(503);
    expect(server.refreshes).toBe(3);
  });

  it('feedback sent while renewing waits says the words of the notice, never that the session has ended', async () => {
    refusing();
    for (let i = 0; i < 3; i++) await me();
    const said = await sendFeedback({ kind: 'idea', message: 'Test words' }).catch((e: Error) => e.message);
    expect(said).toMatch(/^Your sign-in could not be checked\. You are still signed in and nothing you saved is lost\./);
    expect(said).toContain('not sent');
  });

  // Issue #1816: the server gave a token out and refused it, which says nothing of the session, also before the wait has begun.
  it.each(['feedback', 'a save with a key', 'a save'])('%s refused twice, before the wait, never says the session has ended', async (what) => {
    refusing();
    const send = what === 'feedback' ? sendFeedback({ kind: 'idea', message: 'Test words' }) : what === 'a save' ? retail.createSupplier(supplier) : retail.createPurchase(purchase, 'test-key-1816-a');
    const failure = await send.catch((e: Error) => e) as RetailError;
    expect(server.refreshes).toBe(1);
    expect(failure.status).toBe(401);
    expect(failure.message).toMatch(/^Your sign-in could not be checked\. You are still signed in and nothing you saved is lost\./);
    expect(failure.message).toContain('not sent');
  });

  it('a save with a key that a gateway may have let through, refused after that, says it may have been saved (issue #1816)', async () => {
    updatingRetry.delayMs = 0;
    // 1: refused (401). 2: sent again with the new token, and a gateway answers. 3: sent again after that, and refused.
    server.answer = () => {
      server.valid = 'none';
      return new Response('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
    };
    const failure = await retail.createPurchase(purchase, 'test-key-1816-b').catch((e: Error) => e) as RetailError;
    expect(server.writes).toHaveLength(3);
    expect(failure.message).toBe(APP_UPDATING_MAYBE_SAVED);
  });

  it('a list refused says in plain words that the sign-in could not be checked, before the wait and during it (issue #1816)', async () => {
    server.answer = null;
    refusing();
    for (let i = 0; i < 5; i++) {
      const failure = await retail.listSuppliers().catch((e: Error) => e) as RetailError;
      expect(failure.message, `read ${i + 1}`).toBe('Your sign-in could not be checked, so this could not be shown.');
    }
  });

  it('feedback whose renewal gets no answer says to check the connection', async () => {
    server.valid = 'none';
    server.refresh = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(sendFeedback({ kind: 'idea', message: 'Test words' })).rejects.toThrow('Your feedback was not sent. Check the connection and try again.');
  });

  it('renewals whose first request is taken are never counted together', async () => {
    for (let i = 0; i < 12; i++) {
      server.refresh = () => { server.valid = `h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.t${i}`; return Promise.resolve(new Response(JSON.stringify({ access_token: server.valid }), { status: 200 })); };
      server.valid = 'expired';
      expect((await api.GET('/api/v1/settings')).response.status).toBe(200);
    }
    expect(server.refreshes).toBe(12);
  });
});
