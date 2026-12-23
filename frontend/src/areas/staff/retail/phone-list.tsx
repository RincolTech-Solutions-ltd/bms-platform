import { useEffect, useRef } from 'react';
import { waiting } from '../../../offline/outbox';
import { useOnline, useOutbox } from '../../../offline/offline-context';

// What the lists under ListHeader share on a phone (issues #1395 and #1402, ADR-216).

/** The line over the headings while the top bar is away: the shop on screen, and what the bar would say is wrong. */
export function ShopNow({ name }: { name: string }) {
  const online = useOnline();
  const outbox = useOutbox();
  const waits = waiting(outbox.items, outbox.formHeld).length;
  return <>{[name, !online && 'Offline', waits > 0 && `${waits} waiting to sync`].filter(Boolean).join(' · ')}</>;
}

/** A list changed by a filter is read from its top, never from the middle the last one was left at. */
export const toTop = () => window.scrollTo(0, 0);

/** On a phone the search stays in reach far down the list; what it finds is read from the top. */
export function useTopOnSearch(term: string, phone: boolean): void {
  const sought = useRef(term);
  useEffect(() => {
    if (sought.current === term) return;
    sought.current = term;
    if (phone) toTop();
  }, [term, phone]);
}

/** Offline, on a list this phone never loaded. */
export const NOT_ON_PHONE = 'This list is not on this phone yet. It shows when you are online.';
