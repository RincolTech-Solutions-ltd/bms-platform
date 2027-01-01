import { createContext, createElement, useContext, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react';

// One note about the internet on a page (issue #1864, ADR-260 decision 8). A page may hold several notes that each open by saying the phone is
// offline (a form's own note, a part not on the phone, the Saved at line): the first one keeps those words, the later ones leave them out and say
// only the rest of their sentence. Every such note goes through Reach (not-the-internet.ts), so a new one follows the rule by itself.

/** The opening words that say the phone is offline, and what a later note says instead. */
const OPENERS: readonly [RegExp, (...m: string[]) => string][] = [
  [/^(?:You are offline|BMS cannot be reached)\.\s+(\S)/, (_, c) => c ?? ''],
  [/^(?:There is no internet, and|No internet, so|BMS cannot be reached, so) (\w)/, (_, c) => (c ?? '').toUpperCase()],
  [/^(Saved at [^,]+), you are offline\./, (_, at) => `${at ?? ''}.`],
];
export const opensOffline = (words: string): boolean => OPENERS.some(([of]) => of.test(words));
export const withoutOpener = (words: string): string => OPENERS.reduce((said, [of, by]) => said.replace(of, by), words);

/** The notes on one page that open by saying it is offline, in the order they came. */
export interface NoticeScope {
  /** `lead`: a note that stands first on its page whenever it is there (the Saved at line), though it may come after the others. */
  add(id: string, lead?: boolean): () => void;
  first(): string | undefined;
  subscribe(listener: () => void): () => void;
}

export function noticeScope(): NoticeScope {
  let ids: readonly string[] = [];
  const listeners = new Set<() => void>();
  const tell = (next: readonly string[]) => {
    ids = next;
    listeners.forEach((l) => l());
  };
  return {
    add: (id, lead = false) => {
      tell(lead ? [id, ...ids] : [...ids, id]);
      return () => tell(ids.filter((i) => i !== id));
    },
    first: () => ids[0],
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

/** Set around the page (PageNotices); with none, every note says all its words. */
export const NoticeScopeContext = createContext<NoticeScope | null>(null);

/** Around the page of the staff area, under the offline banner: the banner stays the app's own notice and is not counted. */
export function PageNotices({ children }: { children: ReactNode }) {
  const [scope] = useState(noticeScope);
  return createElement(NoticeScopeContext.Provider, { value: scope }, children);
}
const NO_SCOPE = () => () => undefined;

/** Whether this note, one that says the phone is offline when `says`, comes after an earlier such note of the page. */
function useLater(says: boolean, lead = false): boolean {
  const scope = useContext(NoticeScopeContext);
  const id = useId();
  const counts = scope !== null && says;
  useEffect(() => (counts && scope ? scope.add(id, lead) : undefined), [counts, scope, id, lead]);
  const first = useSyncExternalStore(scope?.subscribe ?? NO_SCOPE, () => scope?.first(), () => undefined);
  return counts && first !== undefined && first !== id;
}

/** The words of a note, without its opening words when an earlier note of the page has already said that it is offline. */
export function useOneNotice(words: string, lead = false): string {
  return useLater(opensOffline(words), lead) ? withoutOpener(words) : words;
}

/** The opening words of a note drawn apart ("You are offline." in bold), or nothing after an earlier note of the page. */
export function useOneOpener(words: string): string {
  return useLater(true) ? '' : words;
}
