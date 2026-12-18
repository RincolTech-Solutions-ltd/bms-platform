import type { Grain, IncomePeriod } from '../../../api/lending-performance';

// The pure parts of How my lending is doing (issue #1256, ADR-199): the levels of the income drill, the range each opened
// period covers, the words of a period, and the best and lowest period said in words. The drill is the shared one (drill-ui.tsx,
// ADR-159): a path in the address, `/year:2026/month:2026-12/week:2026-11-30~2026-12-06/day:2026-12-04`, each part's label
// the crumb.

export const CHAIN = ['year', 'month', 'week', 'day'] as const;
export type Level = (typeof CHAIN)[number];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const parts = (iso: string) => iso.split('-').map(Number) as [number, number, number];

/** "4 Dec 2026". */
export function shortDate(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${d} ${SHORT[m - 1]} ${y}`;
}

/** "1 Nov to 18 Nov 2026", "4 Dec 2026", "30 Dec 2025 to 2 Jan 2026". */
export function shortRange(from: string, to: string): string {
  if (from === to) return shortDate(from);
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  return fy === ty ? `${fd} ${SHORT[fm - 1]} to ${td} ${SHORT[tm - 1]} ${ty}` : `${shortDate(from)} to ${shortDate(to)}`;
}

/** The key of a period at its level: the year, the month, the week's clipped days, or the day. */
export function keyOf(level: Level, p: Pick<IncomePeriod, 'start' | 'end'>): string {
  if (level === 'year') return p.start.slice(0, 4);
  if (level === 'month') return p.start.slice(0, 7);
  if (level === 'week') return `${p.start}~${p.end}`;
  return p.start;
}

/** The first and last day a key covers, or undefined for a key that is not one of its level's. */
export function rangeOf(level: Level, key: string): { from: string; to: string } | undefined {
  if (level === 'year' && /^\d{4}$/.test(key)) return { from: `${key}-01-01`, to: `${key}-12-31` };
  if (level === 'month' && /^\d{4}-(0[1-9]|1[0-2])$/.test(key)) {
    const [y, m] = key.split('-').map(Number) as [number, number];
    return { from: `${key}-01`, to: `${key}-${pad(lastDay(y, m))}` };
  }
  if (level === 'week' && /^\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}$/.test(key)) {
    const [from, to] = key.split('~') as [string, string];
    return from <= to ? { from, to } : undefined;
  }
  if (level === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(key)) return { from: key, to: key };
  return undefined;
}

/** The words of a period at its level: "2026", "December 2026", "Week from 30 Nov", "Fri 4 Dec". */
export function titleOf(level: Level, p: Pick<IncomePeriod, 'start' | 'end'>): string {
  const [y, m, d] = parts(p.start);
  if (level === 'year') return String(y);
  if (level === 'month') return `${MONTHS[m - 1]} ${y}`;
  if (level === 'week') return `Week from ${d} ${SHORT[m - 1]}`;
  return `${WEEKDAYS[new Date(`${p.start}T00:00:00Z`).getUTCDay()]} ${d} ${SHORT[m - 1]}`;
}

/** A label short enough to sit under a bar: "2026", "Dec", "30 Nov", "Fri 4". */
export function barLabel(level: Level, p: Pick<IncomePeriod, 'start'>): string {
  const [y, m, d] = parts(p.start);
  if (level === 'year') return String(y);
  if (level === 'month') return SHORT[m - 1] ?? '';
  if (level === 'week') return `${d} ${SHORT[m - 1]}`;
  return `${WEEKDAYS[new Date(`${p.start}T00:00:00Z`).getUTCDay()]} ${d}`;
}

/** The level whose rows a path of `depth` opened periods shows: years at the top, nothing under a day. */
export function rowsLevel(depth: number): Level | undefined {
  return CHAIN[depth];
}

/** The grain the server groups a level's rows by. */
export const grainOf = (level: Level): Grain => level;

/** The figure a bar and a row show: the income, gross or net. */
export type Basis = 'gross' | 'net';
export const incomeOf = (p: Pick<IncomePeriod, 'gross_minor' | 'net_minor'>, basis: Basis) => (basis === 'net' ? p.net_minor : p.gross_minor);

/**
 * The best and the lowest period of a level in words, so the chart is never read by bar height or colour alone: "Best: March
 * 2026, UGX 1,200,000. Lowest: July 2026, UGX 300,000." Nothing for fewer than two periods or when every one is the same.
 */
export function bestAndLowest(level: Level, rows: IncomePeriod[], basis: Basis, money: (minor: number) => string): string {
  if (rows.length < 2) return '';
  let best = rows[0] as IncomePeriod;
  let low = rows[0] as IncomePeriod;
  for (const r of rows) {
    if (incomeOf(r, basis) > incomeOf(best, basis)) best = r;
    if (incomeOf(r, basis) < incomeOf(low, basis)) low = r;
  }
  if (incomeOf(best, basis) === incomeOf(low, basis)) return '';
  return `Best: ${titleOf(level, best)}, ${money(incomeOf(best, basis))}. Lowest: ${titleOf(level, low)}, ${money(incomeOf(low, basis))}.`;
}

/** What tapping a bar opens, for a screen reader: "Tap a bar to see its months". */
export function pickWords(level: Level): string | undefined {
  const next = CHAIN[CHAIN.indexOf(level) + 1];
  if (!next) return 'Tap a bar to see that day';
  return `Tap a bar to see its ${next === 'day' ? 'days' : `${next}s`}`;
}
