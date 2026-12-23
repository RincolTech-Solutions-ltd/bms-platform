import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// How a question ends when the connection does (issue #1393, FR-AIA-23): refused, broken, silent or answered by a gateway, the
// person reads one plain sentence and never the browser's words, and nothing waits for ever.

const post = vi.hoisted(() => vi.fn());
vi.mock('./client', async (original) => ({ ...(await original<typeof import('./client')>()), api: { POST: post, GET: vi.fn() } }));

const { ASK_LIMIT_MS, ASK_SLOW, ASK_UNREACHABLE, AskStopped, askBusiness } = await import('./ask-business');

const encoder = new TextEncoder();
const event = (name: string, data: unknown) => encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
const stream = (start: (c: ReadableStreamDefaultController<Uint8Array>) => void) => ({ response: { ok: true, status: 200 }, data: new ReadableStream<Uint8Array>({ start }) });
const ask = (signal?: AbortSignal) => askBusiness.ask({ question: 'who is late' }, () => {}, signal);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('A question whose connection fails', () => {
  it('gives the answer and what was done on the way', async () => {
    post.mockResolvedValue(stream((c) => {
      c.enqueue(event('progress', { text: 'Looking at late loans', done: 'Looked at late loans' }));
      c.enqueue(event('answer', { kind: 'answered' }));
    }));
    const work: unknown[] = [];
    await expect(askBusiness.ask({ question: 'who is late' }, (w) => work.push(w))).resolves.toEqual({ kind: 'answered' });
    expect(work).toEqual([{ text: 'Looking at late loans', done: 'Looked at late loans' }]);
  });

  it('says so in our words when the request is refused by the network', async () => {
    post.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(ask()).rejects.toThrow(ASK_UNREACHABLE);
  });

  it('says so when the connection breaks or ends before the answer', async () => {
    post.mockResolvedValue(stream((c) => c.error(new TypeError('network error'))));
    await expect(ask()).rejects.toThrow(ASK_UNREACHABLE);
    post.mockResolvedValue(stream((c) => {
      c.enqueue(event('progress', { text: 'a', done: 'b' }));
      c.close();
    }));
    await expect(ask()).rejects.toThrow(ASK_UNREACHABLE);
  });

  it('gives up on a connection that goes silent', async () => {
    post.mockResolvedValue(stream((c) => c.enqueue(event('progress', { text: 'a', done: 'b' }))));
    const asked = expect(ask()).rejects.toThrow(ASK_SLOW);
    await vi.advanceTimersByTimeAsync(ASK_LIMIT_MS);
    await asked;
  });

  it('never tells of a question that it may have been saved, and gives the API its own word', async () => {
    post.mockResolvedValue({ response: { ok: false, status: 502 }, error: { code: 'app_updating', detail: 'This may have been saved.' } });
    await expect(ask()).rejects.toThrow(ASK_UNREACHABLE);
    post.mockResolvedValue({ response: { ok: false, status: 409 }, error: { code: 'ask_busy', detail: 'Your last question is still being answered.' } });
    await expect(ask()).rejects.toThrow('Your last question is still being answered.');
  });

  it('ends at once and quietly when the person stops it', async () => {
    post.mockReturnValue(new Promise(() => {}));
    const abort = new AbortController();
    const asked = expect(ask(abort.signal)).rejects.toBeInstanceOf(AskStopped);
    abort.abort();
    await asked;
  });
});
