import type { Query, QueryClient } from '@tanstack/react-query';

// Which came first: a read of what is owed, or the sending of a payment kept on this phone (ADR-152 decision 7, issue #1551). Counted in
// steps of this app and never by the phone's clock, which a person may put back. What counts is when a read STARTED: one that left
// before a payment was recorded may be answered after it, and does not know of it.

let steps = 0;
export const nextStep = (): number => (steps += 1);

const startedAt = new WeakMap<Query, number>();
const landedAt = new WeakMap<Query, number>();
const stepOf = new WeakMap<object, number>();

/** The step at which the read that brought `data` started; undefined for a copy put back from the phone. */
export const readStep = (data: unknown): number | undefined => (typeof data === 'object' && data !== null ? stepOf.get(data) : undefined);

/** What was read, and when its answer came. */
export interface Read { data?: unknown; dataUpdatedAt: number }
/**
 * Whether `a` left for the server after `b`, so it is the newer one, though a long list of several pages may be answered last (issue #1391). A
 * read of this start of the app is newer than a copy put back from the phone; of two such copies the time is all there is.
 */
export function newerRead(a: Read, b: Read): boolean {
  const [x, y] = [readStep(a.data), readStep(b.data)];
  if (x !== undefined && y !== undefined) return x > y;
  return x === undefined && y === undefined ? a.dataUpdatedAt > b.dataUpdatedAt : x !== undefined;
}

/** Notes when each read starts. One that lands after `lastSent()` but started before it is asked for again, once. Returns how to stop. */
export function followReads(client: QueryClient, lastSent: () => number): () => void {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryKey[0] !== 'retail') return;
    const { query, action } = event;
    // Show more adds to the pages already read, so the list is as old as its first page.
    if (action.type === 'fetch') startedAt.set(query, action.meta?.fetchMore ? landedAt.get(query) ?? 0 : nextStep());
    if (action.type !== 'success') return;
    const step = action.manual ? landedAt.get(query) : startedAt.get(query) ?? 0;
    if (step === undefined) return;
    landedAt.set(query, step);
    const data: unknown = query.state.data;
    if (typeof data === 'object' && data !== null) stepOf.set(data, step);
    if (!action.manual && step < lastSent()) void Promise.resolve().then(() => client.invalidateQueries({ queryKey: query.queryKey, exact: true }));
  });
}

/** Reads again everything of the shop that is on screen, now that a payment was sent. */
export function readAgain(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ['retail'] });
  // A read that was on its way is started over without saying so.
  for (const query of client.getQueryCache().findAll({ queryKey: ['retail'], type: 'active' })) {
    if (query.state.data !== undefined && query.state.fetchStatus === 'fetching') startedAt.set(query, nextStep());
  }
}
