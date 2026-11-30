import { type Query, type QueryCache, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { businessZone } from '../api/retail';
import { useDeviceOnline } from '../app/refresh-button';
import { showDate } from '../app/ui/PeriodPicker';
import { icons } from '../components/icons';
import { useOnline } from './offline-context';
import { isSavedCopy, keptForReading } from './read-cache';

// The reports opened offline (issue #976, ADR-132): All sales, Sales analysis, Daily profit and Cash summary show the copy last
// loaded on this phone for the same period and shop, under one plain line that says when it was saved and that the phone is
// offline. Saved figures are never shown as live ones: the line stays while the screen holds a copy put back from the phone,
// online too, until the server has answered again. With no copy, the screen says so instead of loading for ever.

/** Whether the phone has no network or cannot reach the server, the same check as the offline banner. */
export function useReportOffline(): boolean {
  const device = useDeviceOnline();
  const reachable = useOnline();
  return !(device && reachable);
}

/** The reads of the four reports (the sales lists and groups of All sales among them), so the line speaks of the report only. */
const REPORT_READS = new Set(['sales', 'profit', 'sales-analysis', 'cash-daily']);

const shownKept = (cache: QueryCache): Query[] =>
  cache.findAll({ type: 'active' }).filter((q) => q.queryKey[0] === 'retail' && REPORT_READS.has(String(q.queryKey[1])) && keptForReading(q.queryKey) && q.state.data !== undefined);

/** When the oldest figures of the report on screen were loaded (0 while none), and whether any of them is a copy put back from the phone. */
function useShownCopy(cache: QueryCache): { savedAt: number; restored: boolean } {
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache]);
  const savedAt = useSyncExternalStore(subscribe, () => {
    const loads = shownKept(cache).map((q) => q.state.dataUpdatedAt);
    return loads.length === 0 ? 0 : Math.min(...loads);
  }, () => 0);
  const restored = useSyncExternalStore(subscribe, () => shownKept(cache).some(isSavedCopy), () => false);
  return { savedAt, restored };
}

/** "28 Nov 2026 14:05" in the business's time zone, through the one date formatter. */
export function savedTime(at: number, zone: string = businessZone()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${showDate(`${part('year')}-${part('month')}-${part('day')}`)} ${part('hour')}:${part('minute')}`;
}

/** The words of the line: offline, or online while a copy from the phone is still on screen. */
export function savedWords(at: number, offline: boolean, zone?: string): string {
  const when = savedTime(at, zone);
  return offline ? `Saved at ${when}, you are offline. You can read this report but not change anything.` : `Saved at ${when}. Getting the latest figures.`;
}

/** The line at the top of a report showing saved figures; nothing while the figures on screen are live. */
export function SavedReportNotice() {
  const offline = useReportOffline();
  const { savedAt, restored } = useShownCopy(useQueryClient().getQueryCache());
  if (savedAt === 0 || (!offline && !restored)) return null;
  return (
    <p role="status" className="saved-report" data-testid="saved-report">
      {icons.info}
      <span>{savedWords(savedAt, offline)}</span>
    </p>
  );
}

/** What a report says offline when this phone has no saved copy of it for this period and shop. */
export function NothingSaved() {
  return (
    <p role="status" className="saved-report" data-testid="nothing-saved">
      {icons.info}
      <span>You are offline and this report is not saved on this phone yet. Open it once with internet and it will be here next time.</span>
    </p>
  );
}

/** Whether the screen should say {@link NothingSaved} for this read: offline, wanted, and no figures at all. */
export function nothingSaved(query: { data?: unknown; isPending: boolean }, offline: boolean, wanted = true): boolean {
  return offline && wanted && query.isPending && query.data === undefined;
}
