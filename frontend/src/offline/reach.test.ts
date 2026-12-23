import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelPendingLogout, getAccessToken, refreshFailedOffline, refreshSession, setAccessToken } from '../auth/session';
import { applyOutcome, classify, MAX_SERVER_TRIES, type OutboxItem } from './outbox';
import { browserConnectivity, noteServerUnreachable } from './connectivity';
import { notOurServer } from './reach';

// Which answers are not our API's, and what they do to a session and to what waits on the phone (ADR-222).

const page = (status: number, headers: Record<string, string> = {}) => new Response('<html></html>', { status, headers: { 'content-type': 'text/html', ...headers } });
const json = (status: number, headers: Record<string, string> = {}) => new Response('{"code":"x"}', { status, headers: { 'content-type': 'application/problem+json', ...headers } });
/** What a proxy or a tunnel may answer in plain text. */
const text = (status: number) => new Response('error code: 1020', { status, headers: { 'content-type': 'text/plain' } });
const OURS = { 'Bms-Build': 'abc1234' };

afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken(null);
});

it('tells our API from whoever answers in its place', () => {
  for (const status of [200, 403, 502, 503, 504, 520, 522, 530]) expect(notOurServer(page(status)), `${status}`).toBe(true);
  expect(notOurServer(json(530))).toBe(true);
  expect(notOurServer(json(503, { 'Bms-Not-Delivered': '1' }))).toBe(true);
  for (const status of [200, 401, 404, 500, 503]) expect(notOurServer(json(status)), `${status}`).toBe(false);
  // A report of ours that is a page carries our build.
  expect(notOurServer(page(200, { 'Bms-Build': 'abc1234' }))).toBe(false);
});

describe('the session', () => {
  it.each([page(530), page(502), page(200), page(401), text(403), new Response(null, { status: 404 }), json(401), json(500, OURS), json(429, OURS)])('is kept when the refresh gets %o', async (answer) => {
    setAccessToken('held');
    vi.stubGlobal('fetch', vi.fn(async () => answer));
    expect(await refreshSession()).toBe(false);
    expect(refreshFailedOffline()).toBe(true);
    expect(getAccessToken()).toBe('held');
  });

  it.each([401, 404])('ends on our API\'s own %i', async (status) => {
    setAccessToken('held');
    vi.stubGlobal('fetch', vi.fn(async () => json(status, OURS)));
    expect(await refreshSession()).toBe(false);
    expect(refreshFailedOffline()).toBe(false);
    expect(getAccessToken()).toBeNull();
  });

  it('ignores a refresh still on its way when somebody starts to sign in', async () => {
    let answer: (r: Response) => void = () => undefined;
    const sent: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_: string, init: RequestInit) => {
      if (init.signal) sent.push(init.signal);
      return new Promise<Response>((resolve) => (answer = resolve));
    }));
    const before = refreshSession(true);
    cancelPendingLogout();
    expect(sent[0]?.aborted).toBe(true);
    setAccessToken('the-new-person');
    answer(new Response('{"access_token":"the-person-before"}', { headers: { 'content-type': 'application/json', ...OURS } }));
    await before;
    expect(getAccessToken()).toBe('the-new-person');
  });
});

it('what waits on the phone is never given up on while the server is off', () => {
  let item = { state: 'queued', attempts: 0, nextAttemptAt: 0 } as OutboxItem;
  for (let i = 0; i < MAX_SERVER_TRIES * 3; i += 1) item = applyOutcome(item, classify(530, { code: 'app_updating' }), i * 3_600_000);
  expect(item.state).toBe('queued');
});

it('an answer in our server\'s place asks the ping at once, and a page for the ping is offline', async () => {
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, setInterval: () => 0, clearInterval() {} });
  let answer = () => json(200);
  vi.stubGlobal('fetch', vi.fn(async () => answer()));
  const c = browserConnectivity();
  c.start();
  expect(await c.check()).toBe(true);
  noteServerUnreachable();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  await new Promise((done) => setTimeout(done, 20));
  expect(c.online()).toBe(true);
  answer = () => page(200);
  noteServerUnreachable();
  await vi.waitFor(() => expect(c.online()).toBe(false));
  c.stop();
});
