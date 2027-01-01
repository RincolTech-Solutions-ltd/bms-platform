import { useSyncExternalStore } from 'react';
import { businessToday } from '../../api/business-day';
import { learnServerTime, onServerTime, serverTimeInDoubt } from '../../api/server-time';

// The shop's own day, drawn again when the day changes (issue #1507, ADR-231 decision 6): a form left open past midnight must not go
// on calling yesterday "Today", nor send another day than the one it shows. Every part that listens shares one timer, set for the
// next full minute, since a day begins on a full minute in every time zone. A phone asleep at midnight is told when it is looked at.

// So does one whose phone has the wrong date, when the server's time is heard (issue #1842).

const listeners = new Set<() => void>();
let stopHearing: (() => void) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function tell() {
  for (const listener of [...listeners]) listener();
}

/** Looked at again. After a sleep nobody knows how late it is, so the server is asked: the phone's date may be the wrong one. */
function back() {
  tell();
  if (document.visibilityState === 'visible' && serverTimeInDoubt()) void learnServerTime();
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
    stopHearing = onServerTime(tell);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    stopHearing?.();
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
  };
}

/** What `read` says of the time, drawn again when the minute, the day or the server's time changes. */
export const useByClock = <T extends string | boolean>(read: () => T): T => useSyncExternalStore(subscribe, read, read);

/**
 * Today by the shop's own clock (`businessToday`), or by the clock of `zone`, current for as long as the page is open. A form or an
 * action reads it itself, never from the list or page that draws it, which may have been drawn yesterday.
 */
export function useBusinessToday(zone?: string): string {
  return useByClock(() => businessToday(undefined, zone));
}
