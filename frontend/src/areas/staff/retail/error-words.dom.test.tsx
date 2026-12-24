// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The client asks for addresses with no host, which only a browser resolves; so put in place before anything is imported.
vi.hoisted(() => {
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
});

import { APP_UPDATING, APP_UPDATING_MAYBE_SAVED, api, updatingRetry } from '../../../api/client';
import { WRITE_DEADLINE_MS } from '../../../offline/connectivity';
import { changeFailureText, errorWords } from './ui';

// Review of #1486: "try again" after a dropped connection is said only where it cannot save twice. The requests go through the real
// API client over a fetch that fails, so what a screen says is tested with the error it really gets.

const TRY_AGAIN = 'The connection dropped before an answer came back. Check the connection, then try again.';
const CHECK = 'The connection dropped, so this may have been saved. Check before you try again.';
const SILENT = 'The server did not answer in time.';

const body = { from_branch_id: 'b1', to_branch_id: 'b2', transfer_date: '2026-10-23', lines: [{ product_id: 'p1', qty: '1' }] };
const read = () => api.GET('/api/v1/me');
const write = (key?: string) => api.POST('/api/v1/retail/transfers', { body, params: { header: { 'Idempotency-Key': key as string } } });
const failure = (send: () => Promise<unknown>) => send().then(() => { throw new Error('it should have failed'); }, (e: unknown) => e);

const wait = updatingRetry.delayMs;
beforeEach(() => { updatingRetry.delayMs = 0; });
afterEach(() => {
  updatingRetry.delayMs = wait;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const drops = (text: string, onLine: boolean) => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError(text)));
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(onLine);
};

describe('what a screen says when the connection dropped', () => {
  it.each(['Failed to fetch', 'Load failed', 'The network connection was lost.', 'NetworkError when attempting to fetch resource.'])('in plain words, never the browser\'s "%s"', async (text) => {
    drops(text, false);
    expect(errorWords(await failure(read))).toBe(TRY_AGAIN);
    expect(errorWords(await failure(() => write('k1')))).toBe(TRY_AGAIN);
    expect(errorWords(await failure(() => write()))).toBe(CHECK);
  });

  it('never says to try again for a write without a key while the phone says it is online', async () => {
    drops('Failed to fetch', true);
    const error = await failure(() => write());
    expect(errorWords(error)).toBe(CHECK);
    expect(changeFailureText(error)).toBe(CHECK);
  });

  it('says the app is updating, never the connection, for a read or a keyed write that fails during a release', async () => {
    drops('Failed to fetch', true);
    expect(errorWords(await failure(read))).toBe(APP_UPDATING);
    expect(errorWords(await failure(() => write('k1')))).toBe(APP_UPDATING_MAYBE_SAVED);
  });

  it('keeps the words of a write the server did not answer in time', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const waiting = failure(() => write());
    await vi.advanceTimersByTimeAsync(WRITE_DEADLINE_MS);
    expect(errorWords(await waiting)).toBe(SILENT);
  });

  it('takes an error nobody marked as one that may have saved', () => {
    expect(errorWords(new TypeError('Failed to fetch'))).toBe(CHECK);
    expect(errorWords(new Error('This day is closed.'))).toBe('This day is closed.');
  });
});
