import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1347: a request that meets an expired access token refreshes the session once and is sent once more, a write
// as much as a read, with the same body and Idempotency-Key. The person sees "Your session has ended" only when the
// refresh itself is refused. openapi-fetch keeps the fetch it finds when the client is created, so the stand-in server
// is in place before anything is imported (as deploy-gap.test.ts). Every value is fabricated.

const server = vi.hoisted(() => {
  const state = {
    /** The one access token the server accepts; anything else is answered 401 token_expired. */
    valid: 'test-token-fresh',
    /** What the refresh endpoint answers. */
    refresh: (): Promise<Response> => Promise.resolve(new Response(JSON.stringify({ access_token: 'test-token-fresh' }), { status: 200 })),
    refreshes: 0,
    writes: [] as { url: string; auth: string | null; key: string | null; body: string }[],
    /** Holds every answer to a non-refresh request until released, so concurrent requests are really in flight together. */
    gate: null as Promise<void> | null,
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
    if (state.gate) await state.gate;
    if (auth !== `Bearer ${state.valid}`) {
      return new Response(JSON.stringify({ code: 'token_expired', detail: 'The access token expired; refresh the session.' }), {
        status: 401,
        headers: { 'content-type': 'application/problem+json' },
      });
    }
    if (request.url.includes('/api/v1/retail/suppliers')) return new Response(JSON.stringify({ id: 'sup-1', name: 'Test supplier' }), { status: 201, headers: { 'content-type': 'application/json' } });
    if (request.url.includes('/api/v1/retail/purchases')) return new Response(JSON.stringify({ id: 'pur-1' }), { status: 201, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ user_id: 'u-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return state;
});

import { getAccessToken, setAccessToken } from '../auth/session';
import { api } from './client';
import { RetailError, retail } from './retail';

const SESSION_ENDED = 'Your session has ended. Sign in again.';
const supplier = { name: 'Test supplier', contact: '0700000000' };
const purchase = { branch_id: 'b-1', supplier_id: 'sup-1', purchase_date: '2026-12-21', lines: [{ product_id: 'p-1', qty: '2', unit_cost_minor: 1000 }] } as never;

beforeEach(() => {
  setAccessToken('test-token-expired');
});

afterEach(() => {
  server.valid = 'test-token-fresh';
  server.refresh = () => Promise.resolve(new Response(JSON.stringify({ access_token: 'test-token-fresh' }), { status: 200 }));
  server.refreshes = 0;
  server.writes = [];
  server.gate = null;
  setAccessToken(null);
});

describe('an expired access token during a write (issue #1347)', () => {
  it('Add supplier refreshes once, is sent again with the same body, and succeeds with no error', async () => {
    const created = await retail.createSupplier(supplier);
    expect(created).toMatchObject({ id: 'sup-1' });
    expect(server.refreshes).toBe(1);
    expect(server.writes).toHaveLength(2);
    const [first, second] = server.writes as [(typeof server.writes)[0], (typeof server.writes)[0]];
    expect(first.auth).toBe('Bearer test-token-expired');
    expect(second.auth).toBe('Bearer test-token-fresh');
    expect(second.body).toBe(first.body);
    expect(JSON.parse(second.body)).toMatchObject(supplier);
    expect(getAccessToken()).toBe('test-token-fresh');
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
    setAccessToken('test-token-fresh');
    server.gate = null;
    open();
    expect(await late).toMatchObject({ id: 'sup-1' });
    expect(server.refreshes).toBe(0);
    expect(server.writes.map((w) => w.auth)).toEqual(['Bearer test-token-expired', 'Bearer test-token-fresh']);
  });
});

describe('when the session really has ended', () => {
  it('a refused refresh still shows the sign-in message, and the write is not sent again', async () => {
    server.refresh = () => Promise.resolve(new Response(JSON.stringify({ code: 'unauthenticated' }), { status: 401 }));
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
