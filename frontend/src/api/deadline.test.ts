import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// openapi-fetch hands the configured fetch a bare relative path; Node's own fetch and Request need a whole address
// (deploy-gap.test.ts), and this must be in place before client.ts is first imported, since createClient captures it
// once. `shared.impl` is the one real fetch calls into, reassigned per test below.
const shared = vi.hoisted(() => {
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  const box: { impl: typeof fetch } = { impl: async () => new Response('{}', { status: 200 }) };
  globalThis.fetch = ((input: Request | string, init?: RequestInit) => {
    const request = input instanceof Base ? input : new Request(new URL(String(input), 'http://localhost'), init);
    return box.impl(request, init);
  }) as typeof fetch;
  return box;
});

import { createConnectivity, type Connectivity } from '../offline/connectivity';
import { FILE_READ, api, droppedConnection } from './client';

// A deadline on every request (issue #1032, ADR-146): a read (and the session refresh, session.ts) keeps
// REQUEST_DEADLINE_MS (6 s); a write keeps the longer WRITE_DEADLINE_MS (30 s). Past it the request reads exactly as
// a dropped connection (deploy-gap.test.ts already covers what that then means for the screens); it also counts
// beside the health ping's own misses (connectivity.test.ts covers the two-miss rule itself). These tests are only
// the deadline's own timing and its bridge into a live connectivity.

const REQUEST_DEADLINE_MS = 6_000;
const WRITE_DEADLINE_MS = 30_000;

/** A fetch that never answers: the black hole of issue #1032 (`navigator.onLine` true, nothing ever comes back). */
const hangs: typeof fetch = () => new Promise(() => {});

/** An answer from our own server, which carries Bms-Build on every response (ADR-088). */
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'Bms-Build': 'sha-test1032' } });

let connectivity: Connectivity;

beforeEach(() => {
  vi.useFakeTimers();
  // A live connectivity, started as the app's own would be, so noteRequestTimedOut/noteRequestAnswered (connectivity.ts)
  // have somewhere to land. The ping always answers at once, so only the requests below move it, never the ping's own
  // two-try convergence (which would otherwise land on the same tick as a 6 second read deadline and confound the count).
  connectivity = createConnectivity({ ping: async () => true, navigatorOnline: () => true, addListener: () => () => {}, every: () => () => {} });
  connectivity.start();
});

afterEach(() => {
  connectivity.stop();
  shared.impl = async () => new Response('{}', { status: 200 });
  vi.useRealTimers();
});

describe('a read past its 6 second deadline (issue #1032)', () => {
  it('is not dropped a moment before the deadline, and is dropped exactly at it', async () => {
    shared.impl = hangs;
    let settled = false;
    const call = api.GET('/api/v1/me').catch((e: unknown) => e).then((e) => {
      settled = true;
      return e;
    });
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    const failure = await call;
    expect(failure).toBeInstanceOf(TypeError);
    expect(droppedConnection(failure)).toBe(true);
  });

  it('counts beside the health ping: two reads that both hang in a row say offline, one answer says online again', async () => {
    shared.impl = hangs;
    const first = api.GET('/api/v1/me').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    await first;
    expect(connectivity.online()).toBe(true);
    const second = api.GET('/api/v1/settings').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    await second;
    expect(connectivity.online()).toBe(false);
    shared.impl = async () => json({});
    await api.GET('/api/v1/me');
    expect(connectivity.online()).toBe(true);
  });

  it('is not undone by an answer that is not our server: a captive portal page or a gateway error never says online again', async () => {
    shared.impl = hangs;
    for (const path of ['/api/v1/me', '/api/v1/settings'] as const) {
      const call = api.GET(path).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
      await call;
    }
    expect(connectivity.online()).toBe(false);
    shared.impl = async () => new Response('<html>Sign in to the Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    await api.GET('/api/v1/me').catch(() => undefined);
    expect(connectivity.online(), 'a portal page has no Bms-Build').toBe(false);
    shared.impl = async () => new Response('Bad gateway', { status: 502 });
    await api.GET('/api/v1/me').catch(() => undefined);
    expect(connectivity.online(), 'a gateway error has no Bms-Build').toBe(false);
  });

  it('never fires once the real answer arrives first: no delay, and nothing marked dropped', async () => {
    shared.impl = async () => json({ user_id: 'u1' });
    const { data, error } = await api.GET('/api/v1/me');
    expect(error).toBeUndefined();
    expect(data).toMatchObject({ user_id: 'u1' });
  });
});

describe('a write past its 30 second deadline (issue #1032)', () => {
  it('is not dropped at the read deadline, only at its own, longer one', async () => {
    shared.impl = hangs;
    let settled = false;
    const call = api.POST('/api/v1/retail/offline-waiting', { body: { items: [] } }).catch((e: unknown) => e).then((e) => {
      settled = true;
      return e;
    });
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    expect(settled, 'a write keeps the longer deadline, not the read one').toBe(false);
    await vi.advanceTimersByTimeAsync(WRITE_DEADLINE_MS - REQUEST_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    const failure = await call;
    expect(failure).toBeInstanceOf(TypeError);
    expect(droppedConnection(failure)).toBe(true);
  });
});

describe('a file read (issue #1032 review)', () => {
  it('a receipt PDF or a photo keeps the 30 second deadline and never counts toward the banner', async () => {
    shared.impl = hangs;
    for (const ask of [
      () => api.GET('/api/v1/retail/sales/{sale_id}/receipt/pdf', { params: { path: { sale_id: 's1' } }, parseAs: 'blob' }).catch((e: unknown) => e),
      () => api.GET('/api/v1/retail/photos/{photo_id}', { params: { path: { photo_id: 'p1' } }, parseAs: 'blob' }).catch((e: unknown) => e),
    ]) {
      const call = ask();
      let settled = false;
      void call.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
      expect(settled, 'not cut off at the read deadline').toBe(false);
      await vi.advanceTimersByTimeAsync(WRITE_DEADLINE_MS - REQUEST_DEADLINE_MS);
      expect(droppedConnection(await call)).toBe(true);
    }
    expect(connectivity.online()).toBe(true);
  });

  it('tells a file from figures by its address', () => {
    for (const path of [
      '/api/v1/retail/sales/s1/receipt/pdf',
      '/api/v1/retail/photos/p1',
      '/api/v1/retail/sales/s1/receipt-photo',
      '/api/v1/imports/runs/r1/questions.csv',
      '/api/v1/imports/runs/r1/reconciliation.txt',
      '/api/v1/feedback/f1/screenshot',
    ])
      expect(FILE_READ.test(path), path).toBe(true);
    for (const path of ['/api/v1/me', '/api/v1/retail/sales', '/api/v1/retail/photos', '/api/v1/retail/reports/home']) expect(FILE_READ.test(path), path).toBe(false);
  });
});

describe('a slow write and the offline banner (issue #1032 review)', () => {
  it('never counts toward the two-miss rule: two writes past their deadline in a row leave the state online', async () => {
    shared.impl = hangs;
    for (let i = 0; i < 2; i++) {
      const call = api.POST('/api/v1/retail/offline-waiting', { body: { items: [] } }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(WRITE_DEADLINE_MS);
      expect(droppedConnection(await call)).toBe(true);
    }
    expect(connectivity.online()).toBe(true);
  });
});

describe('an expired token on a slow link (issue #1032 review)', () => {
  it('the 401 retry waits for a rotation slower than 6 seconds and gets its answer, never the 401', async () => {
    let refreshed!: (r: Response) => void;
    shared.impl = (input) => {
      const request = input as Request;
      if (request.url.endsWith('/api/v1/auth/refresh')) return new Promise<Response>((resolve) => (refreshed = resolve));
      if (request.headers.get('Authorization') === 'Bearer slow-but-fine') return Promise.resolve(json({ user_id: 'u1' }));
      return Promise.resolve(new Response('{}', { status: 401, headers: { 'Bms-Build': 'sha-test1032' } }));
    };
    let settled = false;
    const call = api.GET('/api/v1/me').then((r) => {
      settled = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS + 1_000);
    expect(settled, 'never handed back the 401 at the start-up deadline').toBe(false);
    refreshed(json({ access_token: 'slow-but-fine' }));
    const { data, error } = await call;
    expect(error).toBeUndefined();
    expect(data).toMatchObject({ user_id: 'u1' });
  });
});

describe('a request this page aborted itself (issue #1032)', () => {
  it('is left as the AbortError it is, never marked dropped, and does not count as a miss', async () => {
    const controller = new AbortController();
    shared.impl = (input, init) => new Promise<Response>((_, reject) => {
      const signal = input instanceof Request ? input.signal : init?.signal;
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
    const call = api.GET('/api/v1/me', { signal: controller.signal }).catch((e: unknown) => e);
    // Lets the request actually reach the shared fetch (and its abort listener attach) before it is aborted.
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    const failure = await call;
    expect((failure as { name?: string }).name).toBe('AbortError');
    expect(droppedConnection(failure)).toBe(false);
    expect(connectivity.online()).toBe(true);
  });
});
