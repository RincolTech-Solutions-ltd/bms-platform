import { useRouter } from '@tanstack/react-router';
import { useEffect, useSyncExternalStore } from 'react';
import { useOptionalStaff } from './context';
import { coversWords, placesWord, type FiguresCover, type Records } from './covers-words';

/** The page's own address, or undefined outside a router (a view drawn by itself). */
export const usePath = (): string | undefined => useRouter({ warn: false })?.state.location.pathname;

/**
 * What a total covers, beside it (issue #1401, docs/ui-rules.md rule 54): the shops, then the days, "Test Shop One, as of today".
 * `of` is the `covers` of the answer the figure came in: the server counted it, so the server says it. `place` is for a figure that is
 * of one place by itself, one shop of a list. Neither is guessed: an answer that says nothing leaves the days alone.
 */
export function Covers({ of, days, place, records }: { of?: FiguresCover | null; days?: string; place?: string; records?: Records }) {
  const words = [place ?? coversWords(of, placesWord(useOptionalStaff()?.me), records), days].filter(Boolean).join(', ');
  return words ? <span className="covers">{words}</span> : null;
}

// What the answer of the page on screen covers, for the picker above it: a page that always counts every shop has no choice to show.
let said: { path: string | undefined; words: string; /** The page counts every shop for now, though it follows the choice otherwise. */ every?: boolean } | null = null;
const listeners = new Set<() => void>();
function say(next: typeof said) {
  said = next;
  for (const listener of listeners) listener();
}

/** A page whose shops are not chosen at the top says what its answer covers, so the picker's place says the same (issue #1401). */
export function useSaysCovers(of: FiguresCover | null | undefined): void {
  const path = usePath();
  const words = coversWords(of, placesWord(useOptionalStaff()?.me));
  useEffect(() => {
    if (!words) return;
    const mine = { path, words };
    say(mine);
    return () => {
      if (said === mine) say(null);
    };
  }, [path, words]);
}

/** Says at the picker's place that the page on screen counts every shop now (`words`), whichever is chosen there; null while it follows the choice. */
export function useCountsEveryShop(words: string | null): void {
  const path = usePath();
  useEffect(() => {
    if (!words) return;
    const mine = { path, words, every: true };
    say(mine);
    return () => {
      if (said === mine) say(null);
    };
  }, [path, words]);
}

const useNow = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => said,
    () => null,
  );

/** What the page at `path` said its answer covers, or null while it has not. */
export function useSaid(path: string | undefined): string | null {
  const now = useNow();
  return now && now.path === path ? now.words : null;
}

/** The words of a page that counts every shop for now (useCountsEveryShop), or null: then nothing is to be chosen at the top. */
export function useEveryShop(path: string | undefined): string | null {
  const now = useNow();
  return now?.every && now.path === path ? now.words : null;
}
