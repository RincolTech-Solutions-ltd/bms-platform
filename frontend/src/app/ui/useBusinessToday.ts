import { useSyncExternalStore } from 'react';
import { businessToday } from '../../api/business-day';

// The shop's own day, drawn again when the day changes (issue #1507, ADR-231 decision 6): a form left open past midnight must not go
// on calling yesterday "Today", nor send another day than the one it shows. Every part that listens shares one timer, set for the
// next full minute, since a day begins on a full minute in every time zone. A phone asleep at midnight is told when it is looked at.

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function tell() {
  for (const listener of [...listeners]) listener();
}

function wait() {
  timer = setTimeout(() => {
    wait();
    tell();
  }, 60_000 - (Date.now() % 60_000));
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    wait();
    document.addEventListener('visibilitychange', tell);
    window.addEventListener('focus', tell);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', tell);
    window.removeEventListener('focus', tell);
  };
}

/**
 * Today by the shop's own clock (`businessToday`), or by the clock of `zone`, current for as long as the page is open. A form or an
 * action reads it itself, never from the list or page that draws it, which may have been drawn yesterday.
 */
export function useBusinessToday(zone?: string): string {
  const day = () => businessToday(new Date(), zone);
  return useSyncExternalStore(subscribe, day, day);
}
