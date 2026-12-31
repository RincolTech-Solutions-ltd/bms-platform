import type { Query, QueryClient } from '@tanstack/react-query';
import { getAccessToken, onSignInPause, signInPause } from '../auth/session';

/** What was read again by itself, with how many answers it had had by then: it is not asked so again until it has loaded well since. */
const readOnce = new WeakMap<object, number>();

/** Whether this failed read is one of those read again by themselves once the wait is over: on the page, and not already tried so. */
export const readsItselfAgain = (query: Query): boolean =>
  query.state.status === 'error' && query.isActive() && !query.isDisabled() && readOnce.get(query) !== query.state.dataUpdateCount;

/**
 * Once the wait is over and the server takes the sign-in, whatever failed to load is read again by itself (issue #1816), never left on
 * its own error until its own Try again. Once only: a server that takes the profile and refuses the lists would otherwise be asked for
 * every one of them each minute. What loaded well is left alone, and nothing is read for a person who signed out. Returns its stop.
 */
export const readAgainOnceSignedIn = (queryClient: QueryClient): (() => void) =>
  onSignInPause(() => {
    if (signInPause() !== null || getAccessToken() === null) return;
    const failed = new Set(queryClient.getQueryCache().findAll({ predicate: readsItselfAgain }));
    for (const q of failed) readOnce.set(q, q.state.dataUpdateCount);
    void queryClient.refetchQueries({ predicate: (q) => failed.has(q) }, { cancelRefetch: false });
  });
