import { useQueryClient, type Query } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useSyncExternalStore } from 'react';
import { Reach } from './not-the-internet';
import { keptForReading, neverKept } from './read-cache';

// What stands in place of every Loading while there is no internet (issue #1864, ADR-261). A wait with no end is never called loading.

/** The page is one that the phone keeps, and nothing of it is kept yet. */
export const NOTHING_YET = 'There is no internet, and this is not saved on this phone yet. Open it once with internet and it is here next time.';
/** The page is not one that the phone keeps. */
export const NEEDS_INTERNET = 'There is no internet, and this is not kept on this phone. It opens when you are back online.';
/** The other parts of the same page. */
export const NOT_HERE_EITHER = 'Not on this phone yet.';

// The parts on screen that say it, in the order of the page: the first one says the whole sentence.
let parts: readonly string[] = [];
const listeners = new Set<() => void>();
const say = (next: readonly string[]) => {
  parts = next;
  listeners.forEach((l) => l());
};
const follow = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

const waitsForKept = (q: Query) => q.state.data === undefined && keptForReading(q.queryKey) && !neverKept(q.queryKey, Date.now());

/** `keeps`: this person's figures are kept on the phone (ADR-116 decision 3), so a promise of next time is true. */
export function NothingHere({ keeps }: { keeps: boolean }) {
  const id = useId();
  const cache = useQueryClient().getQueryCache();
  useEffect(() => {
    say([...parts, id]);
    return () => say(parts.filter((p) => p !== id));
  }, [id]);
  const first = useSyncExternalStore(follow, () => parts[0], () => undefined);
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache]);
  const kept = useSyncExternalStore(subscribe, () => keeps && cache.findAll({ type: 'active', predicate: waitsForKept }).length > 0, () => false);
  return <p className="empty-state" role="status" data-testid="nothing-here"><Reach>{first !== undefined && first !== id ? NOT_HERE_EITHER : kept ? NOTHING_YET : NEEDS_INTERNET}</Reach></p>;
}
