import { useState, type ReactNode } from 'react';
import { businessToday, daysBefore, lastDays } from '../../api/retail';
import { icons } from '../../components/icons';
import { useOlderPeriod } from '../../offline/older-period';
import { DateField, dayWords, showDate } from './DateField';
import { DaysSheet, type QuickChoice } from './DaysSheet';
import { BesideTitle, ReportToolsSlot, customProblem, presetRange, showRange } from './PeriodPicker';
import { PickRows } from './PickMenu';
import { Sheet } from './Sheet';

// What stands beside a page's title (issues #1410 and #1507, docs/ui-rules.md rule 59; the title itself is PageTitle, PageFrame.tsx):
// the days as one button that says them in words, on a phone and on a laptop, and on a phone the Filter button of ListHeader for every
// other choice. The main figure stands right under it. A part of a page with days of its own has the same button under its heading.

/** The days a report is asked for most, both ends counted, none after `today`, one tap each. */
export function reportChoices(today: string): QuickChoice[] {
  const lastOfLastMonth = daysBefore(`${today.slice(0, 8)}01`, 1);
  return [
    { label: 'Today', from: today, to: today },
    { label: 'Yesterday', from: daysBefore(today, 1), to: daysBefore(today, 1) },
    { label: 'This week', ...presetRange('week', today) },
    { label: 'Last 7 days', ...lastDays(7, today) },
    { label: 'This month', ...presetRange('month', today) },
    { label: 'Last 30 days', ...lastDays(30, today) },
    { label: 'Last month', from: `${lastOfLastMonth.slice(0, 8)}01`, to: lastOfLastMonth },
    { label: 'This year', from: `${today.slice(0, 4)}-01-01`, to: today },
  ];
}

/** Days as short as they stay clear, in the head and in the line under a figure: "2 to 5 Dec", "28 Nov to 23 Dec", with the year when it is not this one. */
export function shortRange(from: string, to: string, today: string): string {
  const year = today.slice(0, 4);
  if (from === '' || from.slice(0, 4) !== year || to.slice(0, 4) !== year) return showRange(from, to);
  const day = (d: string) => showDate(d).replace(/ \d{4}$/, '');
  if (from === to) return day(to);
  return `${from.slice(0, 7) === to.slice(0, 7) ? day(from).replace(/ .*$/, '') : day(from)} to ${day(to)}`;
}

/**
 * The days really shown, in the words of the choice they are: "Last 7 days", else the days themselves; `Covers` beside the figure says them
 * in full. Two choices can be the same days (This week and Today on a Monday): `picked`, the one a person tapped, is said while it is them.
 */
export function periodName(from: string, to: string, today: string, picked?: string): string {
  if (from === '' && (to === '' || to === today)) return 'Every day';
  const same = reportChoices(today).filter((c) => c.from === from && c.to === to);
  return (same.find((c) => c.label === picked) ?? same[0])?.label ?? shortRange(from, to, today);
}

function Chosen({ words, label, tour, onClick }: { words: string; label: string; tour?: string; onClick: () => void }) {
  return (
    <button type="button" className="btn-ghost rh-days" aria-haspopup="dialog" aria-label={`${label}: ${words}`} data-tour={tour} onClick={onClick}>
      <span>{words}</span>
      {icons.chevron}
    </button>
  );
}

interface DaysProps {
  from: string;
  to: string;
  /** `name`: the choice the days were taken by ("This month"); none for days picked by hand. */
  onChange: (range: { from: string; to: string }, name?: string) => void;
  /** The choice in force, where the page keeps it by name. */
  named?: string;
  maxDays?: number;
  /** The report may show every day (an empty first day), as All sales does to start with. */
  openStart?: boolean;
  label?: string;
  tour?: string;
  /** Days after today may be typed too, as on a supplier statement: a bill can carry a later date. */
  openEnd?: boolean;
  /** Choices only this page has (Last 90 days on Insights), after the ones every page has. */
  extra?: readonly QuickChoice[];
}

/** The days as one button: a tap on a choice shows it and closes, and More choices has the two dates of any other days. */
export function PeriodButton(days: DaysProps) {
  const { button, sheets } = usePeriodButton(days);
  return <>{button}{sheets}</>;
}

/**
 * The days button in two parts, for a page whose button moves when its report arrives (Credit control, Stock health): the page draws
 * `button` where it stands now and `sheets` in one place that never changes, so an open sheet and the days typed in it stay.
 */
export function usePeriodButton({ from, to, onChange, maxDays, openStart = false, openEnd = false, label = 'Days', tour, named, extra = [] }: DaysProps): { button: ReactNode; sheets: ReactNode } {
  const today = businessToday();
  const [open, setOpen] = useState<'choices' | 'dates' | null>(null);
  // Two choices can be the same days (This month and Today on the 1st): the one taken is the one said, while it covers the days.
  const [taken, setTaken] = useState<string>();
  const choices = [...(openStart ? [{ label: 'Every day', from: '', to: today }] : []), ...reportChoices(today), ...extra];
  // Back can bring other days than the ones taken last: then the page's own name for them is said (Last 12 months on Insights).
  const covers = (name: string | undefined) => choices.find((c) => c.label === name && c.from === from && c.to === to)?.label;
  const now = covers(taken) ?? covers(named) ?? periodName(from, to, today);
  // Offline, a choice not kept on the phone shows the older days kept instead, and says so (issue #1864, ADR-261 decision 7).
  const choice = choices.some((c) => c.label === now && c.from !== '') ? now : undefined;
  const picked = useOlderPeriod(from, to, choice, onChange, (name) => choices.find((c) => c.label === name));
  const show = (range: { from: string; to: string }, name?: string) => {
    setOpen(null);
    setTaken(name);
    picked();
    onChange({ from: range.from, to: range.to }, name);
  };
  const button = <Chosen words={now} label={label} tour={tour} onClick={() => setOpen('choices')} />;
  const sheets = (
    <>
      <Sheet open={open === 'choices'} onClose={() => setOpen(null)} title={label}>
        <PickRows picks={choices.map((c) => ({ value: c.label, label: c.label }))} value={now} onPick={(chosen) => show(choices.find((c) => c.label === chosen) ?? { from, to }, chosen)} />
        <MoreChoices hint="Any other days" onClick={() => setOpen('dates')} />
      </Sheet>
      <DaysSheet open={open === 'dates'} onClose={() => setOpen(null)} from={from} to={to} today={today} openEnd={openEnd} problem={(f, t) => customProblem(f, t, openEnd ? '9999-12-31' : today, maxDays, openStart)} onShow={show} />
    </>
  );
  return { button, sheets };
}

/** The days button of a list further down the page, put beside the page's title, with the place of the list's icon buttons after it. */
export function PageDays({ tools, bare = false, ...days }: DaysProps & { /** The page's own icon button (Totals). */ tools?: ReactNode; /** Every day by its levels (issue #1861): the years and months are the choice, so the button is left out. */ bare?: boolean }) {
  return <BesideTitle>{!bare && <PeriodButton {...days} />}<ReportToolsSlot>{tools}</ReportToolsSlot></BesideTitle>;
}

/** The quiet last line of the one-tap choices, as Group by has it (group-pick.tsx). */
function MoreChoices({ hint, onClick }: { hint: string; onClick: () => void }) {
  return (
    <button type="button" className="pick-row pick-more" onClick={onClick}>
      <span><span>More choices</span> <span className="hint">{hint}</span></span>
    </button>
  );
}

/** The one day of a report that shows one, as a button: Today, Yesterday or, behind More choices, any other day. */
export function DayButton({ id, day, onChange, tour }: { id: string; day: string; onChange: (day: string) => void; tour?: string }) {
  const today = businessToday();
  const yesterday = daysBefore(today, 1);
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState<string | null>(null);
  const show = (d: string) => {
    setOpen(false);
    onChange(d);
  };
  return (
    <>
      <Chosen words={dayWords(day, today)} label="Day" tour={tour} onClick={() => { setOther(null); setOpen(true); }} />
      <Sheet
        open={open} onClose={() => setOpen(false)} title="Day"
        actions={other !== null && <button type="button" className="btn-primary" disabled={other === '' || other > today} onClick={() => show(other)}>Show this day</button>}
      >
        {other === null ? (
          <>
            <PickRows picks={[today, yesterday].map((d) => ({ value: d, label: dayWords(d, today) }))} value={day} onPick={show} />
            <MoreChoices hint="Any other day" onClick={() => setOther(day)} />
          </>
        ) : <DateField id={id} label="Another day" value={other} max={today} face onChange={setOther} />}
      </Sheet>
    </>
  );
}

/** One line for the parts of a report with nothing in them, in place of a heading and an empty box for each. */
export function NothingIn({ parts }: { parts: (string | false)[] }) {
  const names = parts.filter((p): p is string => p !== false);
  if (names.length === 0) return null;
  return <p className="hint" data-testid="nothing-in">Nothing here for: {names.join(', ')}.</p>;
}
