import { type Query, type QueryCache, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { businessZone } from '../api/retail';
import { useDeviceOnline } from '../app/refresh-button';
import { showDate, showRange } from '../app/ui/PeriodPicker';
import { useOlderPeriodShown, type OlderPeriod } from './older-period';
import { icons } from '../components/icons';
import { useOffline, useOnline } from './offline-context';
import { KEEP_DAYS, isSavedCopy, keptForReading, keptFrom } from './read-cache';
import { droppedConnection } from '../api/client';
import { Reach } from './not-the-internet';

// The reports opened offline (issue #976, ADR-133): All sales, Sales analysis, Daily profit and Cash summary show the copy last
// loaded on this phone for the same period and shop, under one plain line that says when it was saved and that the phone is
// offline. Saved figures are never shown as live ones: the line stays while the screen holds a copy put back from the phone,
// online too, until the server has answered again. With no copy, the screen says so instead of loading for ever. A sale opened
// from saved All sales carries the same line and offers nothing to change.

/** Whether the phone has no network or cannot reach the server, the same check as the offline banner. */
export function useReportOffline(): boolean {
  const device = useDeviceOnline();
  const reachable = useOnline();
  return !(device && reachable);
}

/** The reads of each report, by the second part of their query key, so its line speaks of that report only (review of #977). */
export const REPORT_READS = {
  sales: ['sales', 'sale'], // All sales: its groups, the sales of a day and a sale opened from it
  profit: ['profit'],
  analysis: ['sales-analysis'],
  cash: ['cash-daily'],
  // Every other report and list (issue #1864): one line under the title, drawn by Gate.
  other: [
    'cash-expenses', 'cash-expensesReport', 'cash-savings', 'cash-bankings', 'cash-withdrawals', 'cash-advances', 'cash-repayments', // the steps of the cash lists
    'expenses', 'expenses-report', 'savings', 'savings-report', 'bankings', 'banking-report', 'withdrawals', 'advances', 'repayments', 'advance', 'advances-report', 'cash-why', 'evening-report', 'controls',
    'evaluation', 'valuation', 'margins', 'stock', 'stock-by-location', 'stock-health', 'in-flight', 'transfers', 'transfer', 'reorder', 'usage', 'usage-history', 'restocks',
    'sales', 'credit-control', 'customer-ageing', 'accounts', 'returns', 'orders', 'supplier-payables', 'supplier-statement', 'supplier-bills', 'supplier-payments', 'supplier-credits', 'goods-receipts', 'landed-costs',
  ],
} as const;
export type SavedReport = keyof typeof REPORT_READS;

/** Reads under the same key that put no figure on the page (issue #1810): whether there are sizes and colours, and whether there is a first sale. */
const NO_FIGURES: readonly unknown[] = ['variant-level', 'first-sale'];

/** What the report on screen shows: when its oldest figures were loaded (0 while none), whether any is a copy put back from the
 *  phone, and whether reading it again has failed. One scan of the cache per change, as one string so React compares it. */
function useShownCopy(cache: QueryCache, report: SavedReport): { savedAt: number; restored: boolean; failed: boolean } {
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache]);
  const snapshot = useSyncExternalStore(subscribe, () => {
    const parts: readonly string[] = REPORT_READS[report];
    const shown = cache.findAll({ type: 'active' }).filter((q: Query) => q.queryKey[0] === 'retail' && parts.includes(String(q.queryKey[1])) && !q.queryKey.some((k) => NO_FIGURES.includes(k)) && keptForReading(q.queryKey) && q.state.data !== undefined);
    const savedAt = shown.length === 0 ? 0 : Math.min(...shown.map((q) => q.state.dataUpdatedAt));
    const restored = shown.filter(isSavedCopy);
    return `${savedAt}|${restored.length > 0}|${restored.some((q) => q.state.status === 'error')}`;
  }, () => '0|false|false');
  const [at, restored, failed] = snapshot.split('|');
  return { savedAt: Number(at), restored: restored === 'true', failed: failed === 'true' };
}

/** "28 Nov 2026 14:05" in the business's time zone, through the one date formatter. */
export function savedTime(at: number, zone: string = businessZone()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${showDate(`${part('year')}-${part('month')}-${part('day')}`)} ${part('hour')}:${part('minute')}`;
}

/** The words of the line: offline, or online while a copy from the phone is still on screen (and whether reading it again failed). */
export function savedWords(at: number, offline: boolean, zone?: string, failed = false, list = false, older: OlderPeriod | null = null): string {
  const when = savedTime(at, zone);
  // Older days shown in place of a choice not kept (ADR-261 decision 7): their own days, so they are never taken for the choice.
  if (offline && older) return `Saved at ${when}, you are offline. This shows ${showRange(older.from, older.to)} as it was then, not ${older.choice.toLowerCase()}, which is not on this phone.`;
  if (offline && list) return `Saved at ${when}, you are offline. These are the figures this phone saw last.`;
  if (offline) return `Saved at ${when}, you are offline. You can read this but not change anything.`;
  return failed ? `Saved at ${when}. The latest figures could not be loaded, so these may be old.` : `Saved at ${when}. Getting the latest figures.`;
}

/** The line at the top of a report showing saved figures; nothing while the figures on screen are live. */
export function SavedReportNotice({ report }: { report: SavedReport }) {
  const offline = useReportOffline();
  const { savedAt, restored, failed } = useShownCopy(useQueryClient().getQueryCache(), report);
  const older = useOlderPeriodShown();
  if (savedAt === 0 || (!offline && !restored)) return null;
  return (
    <p role="status" className="saved-report" data-testid="saved-report">
      {icons.info}
      <span><Reach lead>{savedWords(savedAt, offline, undefined, failed, report === 'other', older)}</Reach></span>
    </p>
  );
}

/**
 * What a report says offline when this phone has no saved copy of it for this period and shop. Every wording is true: copies
 * are kept only for a person with offline support (who sells or records a daily form, ADR-116 decision 3), only for sales of
 * the last 30 days (a chosen period that starts earlier is never kept, ADR-133 decision 2), and a sale only while recent or
 * owing; nobody is promised a copy that will never be kept (reviews of #977).
 */
export function NothingSaved({ what = 'report', from }: { what?: 'report' | 'sale'; /** The first day of a chosen period of sales. */ from?: string }) {
  const keeps = useOffline() !== null;
  const old = from !== undefined && from !== '' && from < keptFrom(Date.now());
  return (
    <p role="status" className="saved-report" data-testid="nothing-saved">
      {icons.info}
      <span><Reach>{nothingSavedWords(what, keeps, old)}</Reach></span>
    </p>
  );
}

/** While a read has no answer of its own yet: loading, or, with no internet, that it opens later. Nothing once it has one, or has failed. */
export function ReadWaiting({ read, what = 'report' }: { read: { isPending: boolean; fetchStatus: string }; what?: 'report' | 'list' }) {
  if (!read.isPending || read.fetchStatus === 'idle') return null;
  if (read.fetchStatus !== 'paused') return <p className="loading">Loading</p>;
  return <p className="empty-state" role="status"><Reach>{what === 'list' ? NOT_HERE : nothingSavedWords('report', false)}</Reach></p>;
}

/** What a list says with no internet when its answer is not on this phone. */
export const NOT_HERE = 'This list is not on this phone. It shows when you are online.';

export function nothingSavedWords(what: 'report' | 'sale', keeps: boolean, old = false): string {
  if (!keeps) return `You are offline. This ${what} opens when you are back online.`;
  if (old) return `You are offline. Sales older than ${KEEP_DAYS} days are not saved on this phone, so these open when you are back online.`;
  if (what === 'sale') return `You are offline and this sale is not saved on this phone. A sale opens offline after you have seen it with internet, if it is from the last ${KEEP_DAYS} days or still owes money.`;
  return 'You are offline and this report is not saved on this phone yet. Open it once with internet and it will be here next time.';
}

/**
 * The error a report shows under its figures: none for a read the network dropped while it still has figures (a saved copy,
 * or figures loaded before), since the Saved at line already says the phone is offline or the figures may be old; any
 * answer the server sent stays (third review of #977).
 */
export function shownError(query: { data?: unknown; error?: unknown }): unknown {
  return query.data !== undefined && droppedConnection(query.error) ? null : query.error;
}

/**
 * Whether the screen should say {@link NothingSaved} for this read instead of loading or an error: offline, wanted, and no
 * figures at all. A read that failed because the network dropped counts too (the phone is online but the server cannot be
 * reached, so React Query still ran it); an answer the server sent never does.
 */
export function nothingSaved(query: { data?: unknown; isError?: boolean; error?: unknown }, offline: boolean, wanted = true): boolean {
  return offline && wanted && query.data === undefined && (!query.isError || droppedConnection(query.error));
}
