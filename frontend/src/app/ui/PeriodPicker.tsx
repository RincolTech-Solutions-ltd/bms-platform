import { createContext, useCallback, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { daysBefore } from '../../api/retail';
import { showDate } from './DateField';
import { PageTitle } from './PageFrame';

export { showDate };

// The words and sums of the days a page shows, and the places at the top of a page where its days button and its small icon buttons
// go. The days themselves are asked for by one part, the days button (PeriodButton, ReportHead.tsx; issues #1410 and #1507, ADR-230):
// the bar of Today, Week, Month and Custom that this file is named after is gone. Dates are always shown by showDate.

/** The days in words: "24 Oct 2026", "17 Oct to 24 Oct 2026", both years when they differ, or "Every day up to 24 Oct 2026"
    for an open start (a list that shows every year until days are chosen). */
export function showRange(from: string, to: string): string {
  if (from === '') return to === '' ? 'Every day' : `Every day up to ${showDate(to)}`;
  if (from === to) return showDate(to);
  const start = from.slice(0, 4) === to.slice(0, 4) ? showDate(from).replace(/ \d{4}$/, '') : showDate(from);
  return `${start} to ${showDate(to)}`;
}

/** The days of This week (Monday to today) and This month (the 1st to today), both ends counted. */
export function presetRange(period: 'week' | 'month', today: string): { from: string; to: string } {
  if (period === 'week') {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    return { from: daysBefore(today, (weekday + 6) % 7), to: today };
  }
  return { from: `${today.slice(0, 8)}01`, to: today };
}

/**
 * Plain words when two typed days cannot be used, else null. Both ends count; `maxDays` is the server's limit when it has one;
 * `openStart` lets the first day stay empty (every day up to the last).
 */
export function customProblem(from: string, to: string, today: string, maxDays?: number, openStart = false): string | null {
  if (openStart && from === '' && to !== '') return to > today ? 'Choose days up to today.' : null;
  if (!from || !to) return 'Choose both days.';
  if (from > to) return 'The first day must not be after the last.';
  if (to > today) return 'Choose days up to today.';
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (maxDays !== undefined && days >= maxDays) return `Choose at most ${maxDays} days.`;
  return null;
}

/**
 * The places at the top of a page that a part further down fills: beside the title, for the days (PageDays, ReportHead.tsx) and the
 * report's small icon buttons (Export, Group by; issue #1159). The page (Gate) holds them. An icon button drawn inside the
 * drill-down reaches its place through a portal (ReportTool), or stands in a row of its own when the page has no place for it.
 */
interface Places { slot: HTMLElement | null; setSlot: (el: HTMLElement | null) => void; head: HTMLElement | null; setHead: (el: HTMLElement | null) => void; wanted: boolean; want: () => () => void }
const PlacesContext = createContext<Places | null>(null);

export function ReportToolsPlace({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [head, setHead] = useState<HTMLElement | null>(null);
  const [asking, setAsking] = useState(0);
  const want = useCallback(() => {
    setAsking((n) => n + 1);
    return () => setAsking((n) => n - 1);
  }, []);
  return <PlacesContext.Provider value={{ slot, setSlot, head, setHead, wanted: asking > 0, want }}>{children}</PlacesContext.Provider>;
}

/** The page's title with what stands beside it: the days of a list drawn further down the page, when it has some, then `children`. */
export function PlacedTitle({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const places = useContext(PlacesContext);
  return (
    <PageTitle title={title}>
      {(children || places?.wanted) && <>{places?.wanted && <span className="page-title-days" ref={places.setHead} />}{children}</>}
    </PageTitle>
  );
}

/** Puts `children` beside the page's title; in a row where it stands when the page has no such place. */
export function BesideTitle({ children }: { children: ReactNode }) {
  const places = useContext(PlacesContext);
  const want = places?.want;
  useLayoutEffect(() => want?.(), [want]);
  return places?.head ? createPortal(children, places.head) : <div className="rh-row">{children}</div>;
}

/** Where the small icon buttons stand: beside the title on a page, at the right end of the chips of a phone's list header (ListHeader). */
export function ReportToolsSlot({ children }: { /** The page's own icon button (Totals), before the others. */ children?: ReactNode }) {
  const places = useContext(PlacesContext);
  return <span className="report-tools" ref={places?.setSlot}>{children}</span>;
}

/** A small icon control of a report: in the page's place for them, else in a row of its own here. */
export function ReportTool({ children }: { children: ReactNode }) {
  const slot = useContext(PlacesContext)?.slot;
  return slot ? createPortal(children, slot) : <div className="report-tools report-tools-alone">{children}</div>;
}
