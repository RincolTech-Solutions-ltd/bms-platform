import { createElement, Fragment, useEffect, useRef, useSyncExternalStore } from 'react';
import { useOneNotice, useOneOpener } from './one-notice';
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
export const useCutOffWords = (): string => useOneOpener(useNotTheInternet() ? 'BMS cannot be reached.' : 'You are offline.');

/** The end of such a note: when what is kept on the phone goes. */
export const useSentWhenWords = (): string => (useNotTheInternet() ? 'sent when BMS answers again.' : 'sent when the phone is back online.');

/** {@link notTheInternet} for a screen, which asks the worker as it opens. */
export function useNotTheInternet(): boolean {
  useEffect(() => void lookAtWorker(), []);
  return useSyncExternalStore(subscribe, notTheInternet, () => false);
}

/** What a sentence says of the internet, and what it says instead. The order counts: the longer words stand before what is a part of them. */
const INSTEAD: readonly [RegExp, string][] = [
  [/\byou are offline\b/gi, 'BMS cannot be reached'],
  [/\bWith no internet\b/g, 'While BMS cannot be reached'],
  [/\b(No network|There is no connection|There is no internet)\b/g, 'BMS cannot be reached'],
  [/\b(the phone is|it is|you are) back online\b/g, 'BMS answers again'],
  [/\b(when|once) (?:you are (?:online|connected)|the internet is back|there is internet)\b/g, '$1 BMS answers again'],
  [/\bonce the phone is online\b/g, 'once BMS answers again'],
  [/\bwhile the phone is online\b/g, 'while BMS answers'],
  [/\bthe internet dropped( before the answer came)?/gi, 'BMS did not answer'],
  [/\bConnect(?: to the internet)?, then /g, 'When BMS answers again, '],
  [/\bConnect to the internet to /g, 'Wait until it answers to '],
];

/**
 * A sentence written for a dead line, as it is said now (issue #1766): the same while the line is dead, and with a dead worker without a word about
 * how the internet is. So each sentence is written once, and the screens put it through here, {@link Reach} or {@link useReachWords}. That
 * something needs the internet is true in both and stays.
 */
export const reachWords = (words: string, cut = notTheInternet()): string => (cut ? INSTEAD.reduce((said, [of, by]) => said.replace(of, by), words) : words);

/** {@link reachWords} for a screen, said anew when it changes. */
export function useReachWords(): (words: string) => string {
  const cut = useNotTheInternet();
  return (words) => reachWords(words, cut);
}

/** A sentence through {@link reachWords}, as the one note of the page about the internet or a later one (useOneNotice). */
export const Reach = ({ children, lead = false }: { children: string; /** The note stands first on its page (the Saved at line). */ lead?: boolean }) =>
  createElement(Fragment, null, useReachWords()(useOneNotice(children, lead)));

/** What a note says once the server answers again (`back`), in the words it had before: a worker that is back speaks before that is known. */
export function useBackWords(back: boolean): string {
  const cut = useNotTheInternet();
  // Not a state set while it draws: React then no longer hears of the next change of `cut`.
  const last = useRef({ back, unreached: cut });
  const unreached = back ? last.current.unreached : cut || (last.current.unreached && !last.current.back);
  useEffect(() => void (last.current = { back, unreached }));
  return unreached ? 'BMS answers again.' : 'The internet is back.';
}
