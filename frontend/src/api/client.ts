import type { QueryClient } from '@tanstack/react-query';
import createClient, { type Middleware } from 'openapi-fetch';
import { clientBuildHeader, forceUpdate, updater } from '../app/auto-update';
import { getAccessToken, refreshFailedOffline, refreshSession, SIGN_IN_UNCHECKED, signInPause, signInRefused, signInTaken, subjectOf, tenantHeaders } from '../auth/session';
import { REQUEST_DEADLINE_MS, WRITE_DEADLINE_MS, noteLineMoved, noteRequestAnswered, noteRequestTimedOut, noteServerUnreachable } from '../offline/connectivity';
import { notOurServer } from '../offline/reach';
import { APP_UPDATING, APP_UPDATING_CHECK, APP_UPDATING_MAYBE_SAVED } from './retail-errors';
import { noteAnswered } from './saved-items';
import { markSent, tryWasLost } from './sent-keys';
import { hearServerTime } from './server-time';
import type { components, paths } from './schema';

// The typed API client. `schema.d.ts` is generated from docs/api/openapi.json (the committed
// contract snapshot) by `npm run gen:api`; hand-written request or response types are not
// allowed (ADR-009, chapter 7 section 7.3). CI fails if the generated file is stale.

export type Member = components['schemas']['Member'];
export type MemberListItem = components['schemas']['MemberListItem'];
export type MemberPage = components['schemas']['MemberPage'];
export type Me = components['schemas']['Me'];
export type Branding = components['schemas']['Branding'];
export type TenantSettings = components['schemas']['TenantSettings'];
export type SignInResponse = components['schemas']['SignInResponse'];
export type MfaEnrolment = components['schemas']['MfaEnrolment'];
export type Approval = components['schemas']['Approval'];
export type ApprovalPage = components['schemas']['ApprovalPage'];
export type Problem = { code?: string; detail?: string; errors?: { field: string; message: string }[] };

// Every request carries the in-memory access token (chapter 7 section 7.4.1). In local
// development only, the tenant also travels as X-Tenant because localhost carries no slug.
//
// A 401 outside the sign-in paths means the access token was refused (expired, usually) before the server did anything
// with the request: the authentication filter answers it ahead of every controller and every Idempotency-Key record
// (ADR-014 amendment of issue #1347). So any request, a write as much as a read, is sent once more after one refresh, with
// the same body and the same headers (its Idempotency-Key included), and the person never sees "Your session has ended"
// while their session is alive. Only a refresh the server refuses hands the 401 back, and the screens then show it.
//
// Single flight: every concurrent 401 shares the one rotation `refreshSession` holds in flight, and a 401 that arrives
// after another request already rotated (the token now differs from the one this request went out with) is sent again
// with the new token without rotating once more. Two rotations of the same refresh cookie would look like reuse and
// revoke the whole session (ADR-014).
const AUTH_PATHS = ['/api/v1/auth/', '/api/v1/platform/auth/', '/api/v1/platform/sign-up/'];
const authPath = (request: Request) => AUTH_PATHS.some((p) => request.url.includes(p));
/** The access token each request went out with. */
const sentWith = new WeakMap<Request, string | null>();
/**
 * One copy of a request taken before it is sent, for the one resend the refresh or the deploy gap may need: the first attempt
 * spends the body. One copy only, shared by both (review of #1349: a write body was copied up to three times on a phone); it is
 * dropped as soon as an answer shows no resend is needed, and a resend takes a copy of its own only when it may need one.
 */
const spare = new WeakMap<Request, Request>();
const keyed = (request: Request) => request.headers.has('Idempotency-Key');
const isWrite = (request: Request) => !['GET', 'HEAD'].includes(request.method);
function keepSpare(request: Request): void {
  if (!spare.has(request)) spare.set(request, request.clone());
}
function takeSpare(request: Request): Request | undefined {
  const copy = spare.get(request);
  spare.delete(request);
  return copy;
}
/** The same person: both tokens name one, and it is the same. Two tokens this page cannot read are never the same person. */
const samePerson = (a: string | null, b: string | null) => {
  const who = subjectOf(a);
  return who !== null && who === subjectOf(b);
};
const auth: Middleware = {
  onRequest({ request }) {
    Object.entries(tenantHeaders()).forEach(([k, v]) => request.headers.set(k, v));
    const token = getAccessToken();
    if (token) request.headers.set('Authorization', `Bearer ${token}`);
    sentWith.set(request, token);
    // Taken here, after the token is set, for both resends: a write's after a 401, a keyed request's in a deploy gap.
    if ((isWrite(request) && !authPath(request)) || keyed(request)) keepSpare(request);
    return request;
  },
  async onResponse({ request, response, options }) {
    if (response.ok && request.url.endsWith('/me')) signInTaken();
    if (response.status !== 401 || authPath(request)) return response;
    const copy = takeSpare(request);
    const sent = sentWith.get(request) ?? null;
    if (sent !== null) signInRefused(sent);
    const current = getAccessToken();
    const renewed = current !== null && current !== sent ? true : await refreshSession();
    // The refresh got no real answer (ADR-222): whether the session lives is not known, and the 401 proves nothing was saved, so this
    // reads as not reached, never as "Your session has ended".
    if (!renewed) {
      if (!refreshFailedOffline()) return response;
      return updating(503, signInPause() !== null && !isWrite(request) ? SIGN_IN_READ : wordsFor(request));
    }
    // A write goes again only under the same person's sign-in (issue #852): a refresh in this browser may bring another
    // person's session, and a write that went out with no token, or one this page cannot read, is left to its own screen or
    // the outbox to send.
    if (isWrite(request) && (!copy || !samePerson(sent, getAccessToken()))) return response;
    const retry = copy ?? new Request(request);
    const token = getAccessToken() ?? '';
    retry.headers.set('Authorization', `Bearer ${token}`);
    // The resend meets a deploy the same way the first attempt would (review of #1349): it goes through the deploy-gap rules,
    // so a 502 while the server switches over is worded, never shown raw.
    if (keyed(retry)) keepSpare(retry);
    let answer: Response;
    try {
      answer = await options.fetch(retry);
    } catch (error) {
      const handled = await gapFailure(retry, error, options.fetch);
      if (handled instanceof Response) return uncheckedIfRefused(request, retry, handled);
      throw handled ?? error;
    }
    // The renewed token was refused, or taken. Only this and the profile say it was taken (issue #1539): a server that refuses the
    // profile alone would otherwise be asked without end, each other read counting as proof. A lost answer or a 5xx says neither.
    if (answer.status === 401) signInRefused(token);
    else if (answer.status < 500 && !notOurServer(answer)) signInTaken();
    return uncheckedIfRefused(request, retry, await gapAnswer(retry, answer, options.fetch));
  },
};

/** What a list or a figure says when the sign-in could not be checked. Problem leaves it out while the notice above the page says it. */
export const SIGN_IN_READ = 'Your sign-in could not be checked, so this could not be shown.';
/** The same for something sent, which was refused before it did anything. */
export const SIGN_IN_NOT_SENT = `${SIGN_IN_UNCHECKED} This was not sent. Try again in a minute.`;

/**
 * A request refused once more with the token just given out (issue #1816): the server gives tokens and does not take them, which says
 * nothing of the session, so never "Your session has ended". The status stays 401, which the outbox reads as not taken in.
 */
function uncheckedIfRefused(request: Request, retry: Request, answer: Response): Response {
  if (answer.status !== 401) return answer;
  const unsure = [request, retry].find((r) => maybeSaved.has(r));
  const detail = !isWrite(request) ? SIGN_IN_READ : unsure ? wordsFor(unsure) : SIGN_IN_NOT_SENT;
  const headers = new Headers(answer.headers);
  headers.delete('content-length');
  headers.set('content-type', 'application/problem+json');
  return new Response(JSON.stringify({ code: 'sign_in_unchecked', detail }), { status: 401, headers });
}

/** How long a request with an Idempotency-Key waits before its one retry; tests shorten it. */
export const updatingRetry = { delayMs: 4000 };

// While a deploy switches the server over, three things can come back instead of an answer, and they differ in what
// they prove (ADR-083). Every one is plain words in a problem body every screen already shows, and the form keeps what
// was typed.
//
// 1. A 502, 503 or 504 with `Bms-Not-Delivered: 1`: Caddy could not connect to any api container for 30 seconds
//    (deploy/caddy/upstreams.caddy), so nothing reached the API: "Nothing was saved yet".
// 2. Any other 502, 503 or 504 that is not the API's own problem body: a container took the request and then reset or
//    was stopped (Caddy says EOF), or Cloudflare timed out on the origin. The request may have been saved.
// 3. A dropped connection while the device says it is online: the request may have been saved too.
//
// A request with an Idempotency-Key is safe to send again, so it is, once, after a few seconds: the server replays the
// first result if the first attempt did land. Then only proof of 1 on every attempt says "Nothing was saved yet"; after
// 2 or 3 a keyed write says it may have been saved and that trying again is safe, and a write without a key says it may
// have been saved and to check first (a dropped one keeps the TypeError, which the screens read as an unknown outcome).
// A read or a sign-in saves nothing, so it always says "Nothing was saved yet". Offline, a dropped connection stays the
// TypeError the offline paths expect.
const GAP_STATUSES = [502, 503, 504];
const notDelivered = (response: Response) => GAP_STATUSES.includes(response.status) && response.headers.get('Bms-Not-Delivered') === '1';
// Cloudflare's 52x and 530, and an HTML page where our API answers JSON, are read the same way (ADR-222).
const unsure = (response: Response) => !notDelivered(response) && notOurServer(response);
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;
const savesNothing = (request: Request) =>
  ['GET', 'HEAD'].includes(request.method) || ['/api/v1/auth/staff/login', '/api/v1/platform/auth/login'].includes(new URL(request.url).pathname);
const updating = (status: number, detail: string) =>
  new Response(JSON.stringify({ code: 'app_updating', detail }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });

// A request that ended with no answer at all (offline, or a read the server never answered) is marked, so the offline reading
// of issue #763 (ADR-116) tells it from a TypeError of the app's own code. It stays the same TypeError with the same message.
const DROPPED = Symbol.for('bms.droppedConnection');
/** Marks an error as a connection that dropped with no answer; returns it. */
export function markDropped<E extends Error>(error: E): E {
  (error as E & { [DROPPED]?: boolean })[DROPPED] = true;
  return error;
}
/**
 * Whether a request failed because our API could not be reached, not because of the app's own code or a refusal: the connection
 * dropped, as the API client marks it, or something else answered in its place (ADR-222, the `app_updating` problem of below).
 */
export function droppedConnection(error: unknown): boolean {
  if ((error as { code?: unknown } | null | undefined)?.code === 'app_updating') return true;
  return error instanceof TypeError && (error as TypeError & { [DROPPED]?: boolean })[DROPPED] === true;
}

// A request that is safe to send again whatever became of it: a read, or a write whose Idempotency-Key makes the server answer the
// first result once more. Only then may a screen say "try again" about a connection that dropped (review of #1486).
const REPEATABLE = Symbol.for('bms.repeatable');
/** Marks the error of a request that may be sent again without saving twice; returns it. */
export function markRepeatable<E extends Error>(error: E): E {
  (error as E & { [REPEATABLE]?: boolean })[REPEATABLE] = true;
  return error;
}
/** Whether trying again after this error can save nothing twice; false when that is not known. */
export const repeatable = (error: unknown): boolean => error instanceof Error && (error as Error & { [REPEATABLE]?: boolean })[REPEATABLE] === true;

// Requests one of whose attempts may have reached the API, so whether it was saved is not known.
const maybeSaved = new WeakSet<Request>();
function mayBeSaved(request: Request): void {
  maybeSaved.add(request);
  const key = request.headers.get('Idempotency-Key');
  if (key !== null) tryWasLost(key);
}
/** The words for a request that ended without an answer, from what its attempts prove. */
function wordsFor(request: Request): string {
  if (!maybeSaved.has(request) || savesNothing(request)) return APP_UPDATING;
  return keyed(request) ? APP_UPDATING_MAYBE_SAVED : APP_UPDATING_CHECK;
}
/** Requests already sent once more in a deploy gap. */
const gapResent = new WeakSet<Request>();
async function retryOnce(request: Request, send: typeof fetch): Promise<Response | undefined> {
  // Only a request with an Idempotency-Key is safe to send again in a deploy gap.
  // Once per request: the copy put back below is for the refresh, never for a second deploy-gap resend.
  if (gapResent.has(request)) return undefined;
  const replay = keyed(request) ? takeSpare(request) : undefined;
  if (!replay) return undefined;
  gapResent.add(request);
  // The replay may meet an access token that expired during the wait: its 401 reaches the refresh under this request, which
  // then needs a body of its own to send again (review of #1350), never "Your session has ended" while the session lives.
  spare.set(request, replay.clone());
  await new Promise((resolve) => setTimeout(resolve, updatingRetry.delayMs));
  if (request.signal?.aborted) return undefined;
  try {
    return await send(replay);
  } catch {
    // The retry itself may have landed.
    mayBeSaved(request);
    return undefined;
  }
}
/** A retry's answer: 409 idempotency_in_progress proves the first attempt reached the API and is still running. */
async function settle(retried: Response): Promise<Response> {
  if (retried.status === 409) {
    const code = await retried.clone().json().then((b: { code?: string }) => b.code, () => undefined);
    if (code === 'idempotency_in_progress') return updating(409, APP_UPDATING_MAYBE_SAVED);
  }
  return retried;
}

/** The deploy-gap rules for an answer: a 502, 503 or 504 that is not the API's own is sent again once (keyed) and worded. */
async function gapAnswer(request: Request, response: Response, send: typeof fetch): Promise<Response> {
  if (!notDelivered(response) && !unsure(response)) {
    // A 401 may still be sent again after a refresh, which needs the copy; any other answer needs none.
    if (response.status !== 401) spare.delete(request);
    return response;
  }
  if (unsure(response)) mayBeSaved(request);
  const retried = await retryOnce(request, send);
  if (retried) {
    if (unsure(retried)) mayBeSaved(request);
    else if (!notDelivered(retried)) return settle(retried);
  }
  // An HTML page with a status that says it went well (a captive portal) is no answer either.
  return updating(response.status >= 500 ? response.status : 503, wordsFor(request));
}

/** The deploy-gap rules for a request that got no answer: undefined keeps the error as it is, else what to give instead. */
async function gapFailure(request: Request, error: unknown, send: typeof fetch): Promise<Response | Error | undefined> {
  if ((error as { name?: string } | null)?.name === 'AbortError') return undefined;
  if (error instanceof TypeError && (savesNothing(request) || keyed(request))) markRepeatable(error);
  if (!online()) {
    if (error instanceof TypeError) markDropped(error);
    return undefined;
  }
  if (savesNothing(request)) return markDropped(new TypeError(APP_UPDATING));
  if (!keyed(request) || !spare.has(request)) return undefined;
  mayBeSaved(request);
  const retried = await retryOnce(request, send);
  if (retried) return settle(retried);
  return new TypeError(APP_UPDATING_MAYBE_SAVED);
}

const deployGap: Middleware = {
  onResponse: ({ request, response, options }) => gapAnswer(request, response, options.fetch),
  onError: ({ request, error, options }) => gapFailure(request, error, options.fetch),
};

// The app's build both ways (#576, ADR-088): every request says which app sent it, every answer says which server built it. A
// 426 app_too_old means the server no longer serves this app.
const appBuild: Middleware = {
  onRequest({ request }) {
    const build = clientBuildHeader();
    if (build) request.headers.set('Bms-Client-Build', build);
    return request;
  },
  onResponse({ response }) {
    updater.serverBuild(response.headers.get('Bms-Build'));
    if (response.status === 426) forceUpdate();
    return response;
  },
};

/** The reads that fetch a file rather than figures (ADR-146 decision 1): photos, receipt PDFs, CSVs, screenshots, an export's file. */
export const FILE_READ = /(\/pdf|\.csv|-photo|\/photos\/[^/]+|\/screenshot|\/exports\/[^/]+\/file)$/;

// JUSTIFICATION-A3: issue #1032 needs the client's own fetch replaced so every request carries a deadline; there is
// no smaller existing hook in openapi-fetch's Middleware (onResponse and onError only fire once a call has settled).
/**
 * A deadline on every request (ADR-146): a read keeps REQUEST_DEADLINE_MS, a write (a sale sent, every
 * other write) the longer WRITE_DEADLINE_MS. Past it the request reads exactly as a dropped connection
 * (`markDropped`), which every offline path already expects; the real fetch is never aborted, only abandoned, since
 * its late answer may still be the one that was recorded (ADR-067 decision 14). A request this page's own code
 * aborted (a superseded search) is left as it is. The deadline covers the answer's headers, not its body: a server
 * that sends headers and then stalls the body is not cut off here (ADR-146 "Watch for").
 *
 * Only a read counts toward the offline banner's two-miss rule: a slow write on a link that still answers reads is
 * slow, not offline. Only an answer from our own server (it carries `Bms-Build`, ADR-088) says online again: a captive
 * portal's page or a gateway's 502 while the API itself is out of reach must not undo the offline state.
 */
function withDeadline(real: typeof fetch): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const path = (input instanceof Request ? input.url : String(input)).split('?')[0] ?? '';
    // A file (a photo, a receipt PDF, a CSV) is as slow as an upload on a weak link: it keeps the write's deadline and
    // never counts toward the banner, so one large picture on 2G never fails at 6 seconds nor says offline.
    const read = (method === 'GET' || method === 'HEAD') && !FILE_READ.test(path);
    if (read) noteLineMoved();
    let timer!: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(markDropped(new TypeError('The server did not answer in time.'))), read ? REQUEST_DEADLINE_MS : WRITE_DEADLINE_MS);
    });
    try {
      const response = await Promise.race([real(input, init), deadline]);
      clearTimeout(timer);
      if (!notOurServer(response)) noteLineMoved();
      if (response.headers.has('Bms-Build')) hearServerTime(response.headers.get('Date'));
      if (response.headers.has('Bms-Build')) noteRequestAnswered();
      else if (notOurServer(response)) noteServerUnreachable();
      return response;
    } catch (e) {
      clearTimeout(timer);
      if (read && (e as { name?: string } | null)?.name !== 'AbortError') noteRequestTimedOut();
      throw e;
    }
  };
}

export { APP_UPDATING, APP_UPDATING_CHECK, APP_UPDATING_MAYBE_SAVED };
export const api = createClient<paths>({ baseUrl: '/', fetch: withDeadline((...args) => fetch(...args)) });
api.use(appBuild);
api.use(auth);
api.use(deployGap);

// A save on its way holds back the app's own reload (ADR-088). It is counted around the whole call, retries included, and ends
// however the call ends: a middleware that throws (a failed refresh, the deploy-gap words) would skip the middleware hooks.
// A call that never ends (a phone link that hangs, no answer and no error) stops holding it back after WRITE_HOLD_MS, so one lost
// request cannot keep the tab on the old app for good.
export const WRITE_HOLD_MS = 2 * 60_000;
/** Counts `send` as a save on its way; also for a write sent outside this client, an upload or feedback with a picture (#1429). */
export async function whileSending<T>(send: () => Promise<T>): Promise<T> {
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    updater.writeEnded();
  };
  updater.writeStarted();
  const expiry = setTimeout(release, WRITE_HOLD_MS);
  try {
    return await send();
  } finally {
    clearTimeout(expiry);
    release();
  }
}
for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
  const send = api[method] as (...args: unknown[]) => Promise<unknown>;
  (api as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
    // Outside the resends, as `whileSending` is: the key is marked until the last answer settles it (issue #1571).
    const key = (args[1] as { params?: { header?: Record<string, unknown> } } | undefined)?.params?.header?.['Idempotency-Key'];
    return whileSending(async () => {
      const answer = await (typeof key === 'string' ? markSent(key, () => send(...args)) : send(...args));
      // The items a save changed are read again before the screen that sent it hears of it (issue #1603).
      noteAnswered(String(args[0]), args[1] as Parameters<typeof noteAnswered>[1], answer as Parameters<typeof noteAnswered>[2]);
      return answer;
    });
  };
}

/**
 * What to say of a request refused for its token whose renewal then brought none. Undefined when the server ended the session; else
 * nobody knows that it ended, and `notReached` or the words of the wait are said, never "Your session has ended".
 */
export function notRenewedWords(notReached: string): string | undefined {
  if (signInPause() !== null) return SIGN_IN_NOT_SENT;
  return refreshFailedOffline() ? notReached : undefined;
}

/** The problem body of a failed call, for showing its detail (chapter 7 section 7.7). */
export function problemOf(error: unknown): Problem {
  if (error instanceof Error && [APP_UPDATING, APP_UPDATING_MAYBE_SAVED, APP_UPDATING_CHECK].includes(error.message)) return { code: 'app_updating', detail: error.message };
  return (error ?? {}) as Problem;
}

/** Liveness of the API (GET /healthz). Outside /api/v1, so not part of the typed contract. */
export async function fetchHealth(): Promise<'UP' | 'DOWN'> {
  try {
    const response = await fetch('/healthz');
    if (!response.ok) return 'DOWN';
    const body = (await response.json()) as { status?: string };
    return body.status === 'UP' ? 'UP' : 'DOWN';
  } catch {
    return 'DOWN';
  }
}

export async function fetchMe(): Promise<Me> {
  const { data, error } = await api.GET('/api/v1/me');
  if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load your profile');
  return data;
}

export async function listMembers(
  branchIds: string[] | undefined,
  limit = 50,
  q?: string,
  signal?: AbortSignal,
): Promise<MemberPage> {
  const { data, error } = await api.GET('/api/v1/lending/members', {
    params: { query: { limit, branch_id: branchIds, q: q || undefined } },
    signal,
  });
  if (error || !data) throw new Error('Could not load members');
  return data;
}

/** The pending requests in the branches given, only of `actionTypes` when given (the server filters). */
export async function listPendingApprovals(branchIds: string[] | undefined, actionTypes?: string[]): Promise<ApprovalPage> {
  const { data, error } = await api.GET('/api/v1/approvals', {
    params: { query: { status: ['pending'], branch_id: branchIds, action_type: actionTypes } },
  });
  if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load approvals');
  return data;
}

/** Who finds their own requests on My requests: whoever sends something for approval and may not read the approvals (issue #1850). */
export const showMyRequests = (me: Me): boolean => me.asks_approval === true && !(me.permissions ?? []).includes('core.approvals.read');

type Sent = { approval_id?: unknown; approval_request_id?: unknown };

/**
 * A save that went for approval while /me said the person asks none (a rule switched on during the visit): /me is read again, so My
 * requests shows at once and not only after the next start (issue #1877). Returns the end of it.
 */
export function followApprovalAsks(client: QueryClient): () => void {
  return client.getMutationCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    // A loan, savings or investment action names it approval_request_id, inside `outcome` where the call says whether it was done.
    const data = event.action.data as (Sent & { outcome?: Sent | null }) | null | undefined;
    if (![data?.approval_id, data?.approval_request_id, data?.outcome?.approval_request_id].some((id) => typeof id === 'string')) return;
    if (client.getQueriesData<Me>({ queryKey: ['me'] }).some(([, me]) => me?.asks_approval === true)) return;
    void client.invalidateQueries({ queryKey: ['me'] });
  });
}

/** The person's own requests that wait now, newest first, in the branches they work at; any member of staff may read their own (issue #1850). */
export async function listMyApprovals(): Promise<ApprovalPage> {
  const { data, error } = await api.GET('/api/v1/approvals/mine');
  if (error) throw error;
  return data;
}

/** The person's own requests that were closed without an answer because what they were about changed, with the reason; any member of staff may read their own (issue #1835). */
export async function listClosedApprovals(): Promise<ApprovalPage> {
  const { data, error } = await api.GET('/api/v1/approvals/closed');
  if (error) throw error;
  return data;
}

/** One request with its payload snapshot, which the list leaves out (issue #289). */
export async function getApproval(approvalId: string): Promise<Approval> {
  const { data, error } = await api.GET('/api/v1/approvals/{approval_id}', { params: { path: { approval_id: approvalId } } });
  if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load the request');
  return data;
}

export async function fetchSettings(): Promise<TenantSettings> {
  const { data, error } = await api.GET('/api/v1/settings');
  if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load the settings');
  return data;
}
