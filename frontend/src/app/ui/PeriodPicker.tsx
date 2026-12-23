import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { businessToday, daysBefore } from '../../api/retail';
import { Segmented } from './Segmented';
import { DaysSheet } from './DaysSheet';
import { showDate } from './DateField';

export { showDate };

// The one period picker of a list or report (issue #526, docs/ui-rules.md rule 11): a Segmented of Today, This week, This month
// and Custom, and under it the days in force in words ("17 Oct to 24 Oct 2026"). Custom opens the kit's Sheet with the two
// dates; the days apply once Show these days is pressed. A screen keeps its own default window (the last 30 days, say): it shows
// as Custom, and a tap on its days opens the sheet to change them. Dates are always shown by showDate, the one date formatter.
// The sheet is the one days chooser, DaysSheet (issue #988), which the shop Home's RangePicker opens too: From above To, each the
// full width; the periods stand 8px apart (issue #971, kit.css). Issue #1159 (ADR-169 decision 6, rule 50): the four periods are
// one row with short words (Today, Week, Month, Custom; "This week" and "This month" for a screen reader), and the days line under
// them carries the report's small icon buttons at its right end (Totals, Group by), so the figures start near the top.

export type Period = 'today' | 'week' | 'month' | 'custom';

const PERIODS: readonly { value: Period; label: string; ariaLabel?: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Week', ariaLabel: 'This week' },
  { value: 'month', label: 'Month', ariaLabel: 'This month' },
  { value: 'custom', label: 'Custom' },
];

/** The days in words: "24 Oct 2026", "17 Oct to 24 Oct 2026", both years when they differ, or "Every day up to 24 Oct 2026"
    for an open start (a list that shows every year until days are chosen). */
export function showRange(from: string, to: string): string {
  if (from === '') return to === '' ? 'Every day' : `Every day up to ${showDate(to)}`;
  if (from === to) return showDate(to);
  const start = from.slice(0, 4) === to.slice(0, 4) ? showDate(from).replace(/ \d{4}$/, '') : showDate(from);
  return `${start} to ${showDate(to)}`;
}

/** The days of a preset, both ends counted: today; Monday to today; the 1st of the month to today. */
export function presetRange(period: Exclude<Period, 'custom'>, today: string): { from: string; to: string } {
  if (period === 'today') return { from: today, to: today };
  if (period === 'week') {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    return { from: daysBefore(today, (weekday + 6) % 7), to: today };
  }
  return { from: `${today.slice(0, 8)}01`, to: today };
}

/** The preset a range is, or custom. */
export function periodOf(from: string, to: string, today: string): Period {
  for (const period of ['today', 'week', 'month'] as const) {
    const range = presetRange(period, today);
    if (range.from === from && range.to === to) return period;
  }
  return 'custom';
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
 * Where a report's small icon buttons go (issue #1159): the right end of the period picker's days line. The page (Gate) holds
 * the place; the picker fills it with its own element; a control drawn further down the page (Group by, inside the drill-down)
 * is put there through a portal by ReportTool, or drawn where it stands when the page has no picker.
 */
const ToolsContext = createContext<{ slot: HTMLElement | null; setSlot: (el: HTMLElement | null) => void } | null>(null);

export function ReportToolsPlace({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <ToolsContext.Provider value={{ slot, setSlot }}>{children}</ToolsContext.Provider>;
}

/** Where a phone's list header (ListHeader, issue #1395) keeps those icon buttons: at the right end of its chips. */
export function ReportToolsSlot() {
  const place = useContext(ToolsContext);
  return <span className="report-tools" ref={place?.setSlot} />;
}

/** A small icon control of a report: in the period picker's days line when the page has one, else in a row of its own here. */
export function ReportTool({ children }: { children: ReactNode }) {
  const slot = useContext(ToolsContext)?.slot;
  return slot ? createPortal(children, slot) : <div className="report-tools report-tools-alone">{children}</div>;
}

export function PeriodPicker({ from, to, onChange, label = 'Days to show', maxDays, openStart = false, tour, tools, toolsPlace = true, named }: {
  from: string;
  to: string;
  /** `name`: the choice the days were taken by ("This month"); none for days picked by hand. */
  onChange: (range: { from: string; to: string }, name?: string) => void;
  /** The choice in force, where the page keeps it by name: on a Monday This week is not Today. */
  named?: string;
  /** Names the choice for a screen reader. */
  label?: string;
  maxDays?: number;
  /** The list may show every day (an empty first day), as All sales does to start with; the sheet offers Show every day. */
  openStart?: boolean;
  tour?: string;
  /** The report's own icon buttons (Totals), at the right end of the days line. */
  tools?: ReactNode;
  /** False where the picker is out of sight (inside All sales' closed Filters): the page's icons then stand in their own row. */
  toolsPlace?: boolean;
}) {
  const today = businessToday();
  const place = useContext(ToolsContext);
  // The preset last tapped wins while it still covers the days, so This week stays lit on a Monday, when it equals Today.
  const [picked, setPicked] = useState<Exclude<Period, 'custom'> | null>(null);
  const preset = picked ?? PERIODS.find((p) => p.ariaLabel === named || (p.value === 'today' && p.label === named))?.value;
  const pickedRange = preset && preset !== 'custom' ? presetRange(preset, today) : null;
  const period = preset && pickedRange?.from === from && pickedRange.to === to ? preset : periodOf(from, to, today);
  const [open, setOpen] = useState(false);
  const openSheet = () => setOpen(true);

  return (
    <div className="period-picker" data-tour={tour}>
      <Segmented<Period>
        label={label}
        options={PERIODS}
        value={period}
        clearable
        onChange={(next) => {
          // A press of the chosen option hands back null: on Custom it opens the days again, on a preset it does nothing.
          if (next === null) {
            if (period === 'custom') openSheet();
          } else if (next === 'custom') openSheet();
          else {
            setPicked(next);
            const name = PERIODS.find((p) => p.value === next);
            onChange(presetRange(next, today), name?.ariaLabel ?? name?.label);
          }
        }}
      />
      <div className="period-foot">
        {period === 'custom' ? (
          <button type="button" className="btn-ghost btn-sm period-days" onClick={openSheet} aria-label={`${showRange(from, to)}. Change the days`}>
            {showRange(from, to)}
          </button>
        ) : (
          <p className="period-days">{showRange(from, to)}</p>
        )}
        <div className="report-tools" ref={toolsPlace ? place?.setSlot : undefined}>{tools}</div>
      </div>
      <DaysSheet
        open={open}
        onClose={() => setOpen(false)}
        from={from}
        to={to}
        today={today}
        problem={(f, t) => customProblem(f, t, today, maxDays, openStart)}
        onShow={(range, name) => {
          setOpen(false);
          setPicked(null);
          onChange(range, name);
        }}
        extraActions={
          openStart && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onChange({ from: '', to: today });
              }}
            >
              Show every day
            </button>
          )
        }
      />
    </div>
  );
}
