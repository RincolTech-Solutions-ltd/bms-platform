import { api, problemOf } from './client';

// Ask your business (issue #1393, ADR-220): a lender's question in plain words, answered by the server in sentences it wrote from
// the records. The answer comes as events on the request itself: `progress` while records are read, then one `answer`. These are
// the shapes the server always sends (lending/advisor/internal/AskApi.java).

export type AskScreen = 'loan' | 'member' | 'members' | 'loans' | 'late' | 'insights' | 'performance' | 'investments' | 'reports' | 'help';

export interface AskLink {
  screen: AskScreen;
  /** The loan or the member; null for a screen of its own */
  id?: string | null;
  /** For the late loans: the branch and the loan officer the line was about */
  branch_id?: string | null;
  officer_id?: string | null;
}

export interface AskRow {
  text: string;
  link?: AskLink | null;
  /** The borrower to call; absent for a person who may not see the number */
  call?: { name: string; phone: string } | null;
}

/** Two or three periods or branches side by side; a loss has a minus before it. */
export interface AskTable {
  currency: string;
  /** What each column is of, said once */
  heads: string[];
  rows: { label: string; amounts: string[] }[];
}

export interface AskLine extends Omit<AskRow, 'call'> {
  table?: AskTable | null;
  rows: AskRow[];
  /** Words the person may copy and send */
  copy?: string | null;
  /** The rows are people to call */
  call?: boolean;
}

export interface AskOption {
  id: string;
  name: string;
  detail: string;
}

export interface AskAnswer {
  kind: 'answered' | 'cannot' | 'plain' | 'choose' | 'language' | 'not_allowed' | 'refused' | 'failed';
  reason?: string | null;
  /** Null when nothing was asked of the assistant, so there is nothing to mark as wrong */
  question_id?: string | null;
  conversation_id?: string | null;
  before?: string | null;
  /** The amount the answer is about: "UGX 910,000 late" */
  figure?: string | null;
  lines: AskLine[];
  after?: string | null;
  /** The screen that goes with `before` or `after` */
  link?: AskLink | null;
  step?: AskRow | null;
  notes: string[];
  /** A name that fits several: the person picks one and the question goes again */
  choice?: { word: string; options: AskOption[] } | null;
  /** Questions that go on from this answer */
  next?: string[];
  /** What the first line counted: a branch, all of them, or what this person may see */
  covers?: string | null;
  left: number;
}

export interface AskStatus {
  on: boolean;
  /** off, daily_limit, unavailable or not_allowed; null when a question may be asked */
  reason?: string | null;
  text?: string | null;
  /** Offered to the business, and its administrator has not accepted the notice yet; `reason` is off meanwhile, so no box is drawn */
  notice?: boolean;
  left: number;
  /** Questions the business has asked today; absent on an answer kept from before */
  used?: number;
  examples: string[];
  covers?: string | null;
}

export interface AskQuestion {
  question: string;
  conversation_id?: string;
  chosen?: { word: string; id: string };
  branch_id?: string;
}

/** One step of the work: what goes on now, or a lookup that has just been finished, told once. */
export interface AskWork {
  text?: string | null;
  done?: string | null;
}

export const ASK_OFFLINE = 'You are offline. Your question is still here: ask again when you are connected.';
export const ASK_UNREACHABLE = 'Could not reach BMS. Your question is still here: check your connection and ask again.';
export const ASK_SLOW = 'This took too long, so we stopped. Your question is still here: ask again.';

/** A little over the 45 seconds the server gives a question: past it nothing more is coming. */
export const ASK_LIMIT_MS = 55_000;

/** The person pressed Stop or left the page: nothing went wrong. */
export class AskStopped extends Error {}

/** The events of a stream that are whole, and what is left of it. */
export function readEvents(buffer: string): { events: { name: string; data: string }[]; rest: string } {
  const parts = buffer.replaceAll('\r\n', '\n').split('\n\n');
  const rest = parts.pop() ?? '';
  const events = parts.map((part) => {
    const lines = part.split('\n');
    return {
      name: lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? 'message',
      data: lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'),
    };
  });
  return { events, rest };
}

/** What the API itself said, or the plain sentence: a gateway's page or "this may have been saved" says nothing about a question. */
function refusedWith(error: unknown, status: number): Error {
  const problem = problemOf(error);
  return new Error(status < 500 && problem.code && problem.code !== 'app_updating' && problem.detail ? problem.detail : ASK_UNREACHABLE);
}

export const askBusiness = {
  async status(branchId?: string): Promise<AskStatus> {
    const result = await api.GET('/api/v1/lending/advisor/ask', { params: { query: { branch_id: branchId } } });
    if (result.data === undefined || !result.response.ok) throw refusedWith(result.error, result.response.status);
    return result.data as AskStatus;
  },

  /**
   * Aborting `signal` closes the request, and the server stops looking things up. Whatever goes wrong on the way, a connection that
   * fails, breaks or goes silent, ends in one plain sentence and never in the browser's own words.
   */
  async ask(body: AskQuestion, onWork: (work: AskWork) => void, signal?: AbortSignal): Promise<AskAnswer> {
    const inner = new AbortController();
    let why: Error | null = null;
    let stop: (reason: Error) => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = (reason) => {
        why = why ?? reason;
        reject(why);
        inner.abort();
      };
    });
    stopped.catch(() => {});
    const leave = () => stop(new AskStopped());
    if (signal?.aborted) leave();
    signal?.addEventListener('abort', leave);
    const timer = setTimeout(() => stop(new Error(ASK_SLOW)), ASK_LIMIT_MS);
    try {
      const result = await Promise.race([
        api.POST('/api/v1/lending/advisor/ask', {
          body: body as never,
          headers: { Accept: 'text/event-stream, application/json, application/problem+json' },
          parseAs: 'stream',
          signal: inner.signal,
        }),
        stopped,
      ]);
      if (!result.response.ok || !result.data) throw refusedWith(result.error, result.response.status);
      return await Promise.race([answerIn(result.data as unknown as ReadableStream<Uint8Array>, onWork), stopped]);
    } catch (error) {
      if (why) throw why;
      // Only our own sentences go on: "Failed to fetch" and "network error" are the browser's.
      if (error instanceof TypeError || (error as { name?: string } | null)?.name === 'AbortError' || error instanceof SyntaxError) throw new Error(ASK_UNREACHABLE);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  },

  /** True when the server kept the mark. Sent to its end also when the app is closed meanwhile. */
  async wrong(questionId: string): Promise<boolean> {
    const result = await api.POST('/api/v1/lending/advisor/ask/{questionId}/wrong', { params: { path: { questionId } }, keepalive: true });
    if (!result.response.ok) throw new Error('Could not send that. Try again in a moment.');
    return (result.data as { noted?: boolean } | undefined)?.noted === true;
  },
};

async function answerIn(stream: ReadableStream<Uint8Array>, onWork: (work: AskWork) => void): Promise<AskAnswer> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const { events, rest } = readEvents(done ? `${buffer}\n\n` : buffer);
    buffer = rest;
    for (const event of events) {
      if (event.name === 'progress') onWork(JSON.parse(event.data) as AskWork);
      if (event.name === 'answer') return JSON.parse(event.data) as AskAnswer;
    }
    // The connection ended before the answer did.
    if (done) throw new Error(ASK_UNREACHABLE);
  }
}
