import { ALL_KEY, pathFollowsChain, type DrillOpen } from './drill-path';
import { LEVEL_PLURALS, isTimeLevel, outsideDays, pathKey, shutGroup, type ChainLevel, type Picked } from './sales-chain-state';
import { periodTitle } from './sales-grouped-state';

// The levels a dated list draws for the days chosen (issue #1837, ADR-168 as amended). On the 1st of a month "Last 7 days" opened on today
// alone, the other six days three taps away behind All, the year and the month. So few days are the days themselves, newest first,
// across the turn of a month or a year: the day stands where the first of the year, the month and the day stood. One day chosen has no
// step of time at all, its records are what was asked for. Longer periods keep the levels. The order a person saved in Group by is never
// changed by this, only what is drawn of it.

/** Up to a month: as many days as the server sends at once, so the list of them is always whole. */
export const FEW_DAYS = 31;

export type Span = 'one' | 'few' | 'long';

/** How long the chosen days are; with no first or no last day they are every day, so long. */
export function spanOf({ from, to }: Picked): Span {
  if (!from || !to || from > to) return 'long';
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  return days === 1 ? 'one' : days <= FEW_DAYS ? 'few' : 'long';
}

/** Whether a range is closed and at most 31 days long: only then are its sale lines read whole before they show. */
export const withinAMonth = (from: string | undefined, to: string | undefined): boolean => spanOf({ from, to }) !== 'long';

const isTime = (level: string) => isTimeLevel(level as ChainLevel);

/** The levels drawn of an order for days this long. */
export function levelsFor<L extends string>(chain: readonly L[], span: Span): L[] {
  const first = chain.findIndex(isTime);
  if (span === 'long' || first < 0) return [...chain];
  return chain.flatMap((level, i) => (i === first && span === 'few' ? ['day' as L] : isTime(level) ? [] : [level]));
}

/**
 * "Wed 30 Dec": the day alone, never "Today", as the address and the phone keep a crumb past midnight. Its year is only said where the days
 * beside it are of several years and more than a month, as few days name each day once: so the name keeps its one line beside any amount.
 */
export function dayTitle(day: string, { from, to }: Picked): string {
  const [weekday = '', date = '', month = '', year = ''] = periodTitle('day', day).split(' ');
  const oneYear = spanOf({ from, to }) !== 'long' || (from !== undefined && from.slice(0, 4) === to?.slice(0, 4));
  return `${weekday.slice(0, 3)} ${date} ${month.slice(0, 3)}${oneYear ? '' : ` ${year}`}`;
}

const SPANS: readonly Span[] = ['long', 'few', 'one'];

/** Whether a path is a place in this order, for days of any length: a remembered place outlives a change of the days. */
export const pathInOrder = <L extends string>(open: DrillOpen, chain: readonly L[]): boolean => SPANS.some((span) => pathFollowsChain(open, levelsFor(chain, span)));

const plural = (level: string) => (({ ...LEVEL_PLURALS, supplier: 'suppliers', person: 'people' }) as Record<string, string>)[level] ?? 'of them';

/**
 * A path as the levels drawn for these days name it. A link, a remembered place or a step of the history may have been written for longer
 * or shorter days: its year and month are left out where the days stand themselves, and come back from its day where they do not, so what
 * was opened stays opened. An opened period with none of the days is closed first (issue #1758). A path of another order is left alone.
 */
export function fitPath<L extends string>(path: DrillOpen, chain: readonly L[], days: Picked): DrillOpen {
  const outside = outsideDays(path, days);
  const open = outside === undefined ? path : shutGroup(path, outside);
  const levels = levelsFor(chain, spanOf(days));
  if (open.size === 0 || pathFollowsChain(open, levels) || !pathInOrder(open, chain)) return open;
  const chosen = new Map<string, { key: string; label: string }>();
  for (const [path_, label] of open) {
    const step = path_.slice(path_.lastIndexOf('/') + 1);
    chosen.set(step.slice(0, step.indexOf(':')), { key: step.slice(step.indexOf(':') + 1), label });
  }
  const day = chosen.get('day')?.key;
  if (day && day !== ALL_KEY) {
    if (!chosen.has('year')) chosen.set('year', { key: day.slice(0, 4), label: day.slice(0, 4) });
    if (!chosen.has('month')) chosen.set('month', { key: day.slice(0, 7), label: periodTitle('month', day.slice(0, 7)) });
  }
  const deepest = levels.reduce((last, level, i) => (chosen.has(level) && chosen.get(level)?.key !== ALL_KEY ? i : last), -1);
  const next = new Map<string, string>();
  let parent = '';
  for (const [i, level] of levels.entries()) {
    // A level the other days did not have, over one that was opened: all of it, so nothing opened is narrowed or lost.
    const at = chosen.get(level) ?? (i < deepest ? { key: ALL_KEY, label: `All ${plural(level)}` } : undefined);
    if (!at) break;
    parent = pathKey(parent, level, at.key);
    next.set(parent, at.label);
  }
  return next;
}
