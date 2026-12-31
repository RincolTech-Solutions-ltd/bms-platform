import type { QueryClient } from '@tanstack/react-query';
import { getAccessToken, onSignInPause, signInPause } from '../auth/session';

/**
 * Once the server takes the sign-in again, whatever failed to load meanwhile is read again by itself (issue #1816), never left on its
 * own error until its own Try again. What loaded well is left alone, and nothing is read for a person who signed out. Returns its stop.
 */
export const readAgainOnceSignedIn = (queryClient: QueryClient): (() => void) =>
  onSignInPause(() => {
    if (signInPause() !== null || getAccessToken() === null) return;
    void queryClient.invalidateQueries({ predicate: (q) => q.state.status === 'error' }, { cancelRefetch: false });
  });
