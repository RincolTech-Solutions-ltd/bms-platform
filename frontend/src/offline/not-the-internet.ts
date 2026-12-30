import { useEffect, useSyncExternalStore } from 'react';
import { lookAtWorker, onWorkerSilent, workerIsSilent } from './readiness';

// Which words a person gets when the server is not reached (issue #1760). With a dead worker (issue #1747) every request waits for it, so the
// app cannot know how the internet is and must not blame it. Only words: what is kept on the phone goes by `useOnline`, as before.

/** True when the worker does not answer and the phone itself does not say that it has no network. */
export const notTheInternet = (): boolean => workerIsSilent() && (typeof navigator === 'undefined' || navigator.onLine !== false);

function subscribe(changed: () => void): () => void {
  const stop = onWorkerSilent(changed);
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    stop();
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}

/** The first words of a note on a form or on Sell while the server is not reached. */
export const useCutOffWords = (): string => (useNotTheInternet() ? 'BMS cannot be reached.' : 'You are offline.');

/** The end of such a note: when what is kept on the phone goes. */
export const useSentWhenWords = (): string => (useNotTheInternet() ? 'sent when BMS answers again.' : 'sent when the phone is back online.');

/** {@link notTheInternet} for a screen, which asks the worker as it opens. */
export function useNotTheInternet(): boolean {
  useEffect(() => void lookAtWorker(), []);
  return useSyncExternalStore(subscribe, notTheInternet, () => false);
}
