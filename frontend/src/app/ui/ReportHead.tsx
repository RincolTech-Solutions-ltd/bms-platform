import { useState, type ReactNode } from 'react';
import { businessToday, daysBefore } from '../../api/retail';
import { icons } from '../../components/icons';
import { useIsPhone } from '../../components/side-menu';
import { DateField, showDate } from './DateField';
import { DaysSheet, type QuickChoice } from './DaysSheet';
import { ReportToolsSlot, customProblem, presetRange, showRange } from './PeriodPicker';
import { Sheet } from './Sheet';

// The head of a report on a phone (issue #1410, docs/ui-rules.md rule 57), under the staff area's one-row top bar: the report's name,
// the days as one button that says them in words, and the Filter button of ListHeader for every other choice. The main figure stands
// right under it. A laptop keeps the period picker and the choices as they are.

/** The days a report is asked for most, both ends counted, none after `today`; Choose the days offers them, one tap each. */
export function reportChoices(today: string): QuickChoice[] {
  const lastOfLastMonth = daysBefore(`${today.slice(0, 8)}01`, 1);
  return [
    { label: 'Today', from: today, to: today },
    { label: 'Yesterday', from: daysBefore(today, 1), to: daysBefore(today, 1) },
    { label: 'This week', ...presetRange('week', today) },
    { label: 'Last 7 days', from: daysBefore(today, 6), to: today },
    { label: 'This month', ...presetRange('month', today) },
    { label: 'Last 30 days', from: daysBefore(today, 29), to: today },
    { label: 'Last month', from: `${lastOfLastMonth.slice(0, 8)}01`, to: lastOfLastMonth },
    { label: 'This year', from: `${today.slice(0, 4)}-01-01`, to: today },
  ];
}

/** Days picked by hand, as short as they stay clear in the head: "2 to 5 Dec", "28 Nov to 23 Dec", with the year when it is not this one. */
function shortRange(from: string, to: string, today: string): string {
  const year = today.slice(0, 4);
  if (from === '' || from.slice(0, 4) !== year || to.slice(0, 4) !== year) return showRange(from, to);
  const day = (d: string) => showDate(d).replace(/ \d{4}$/, '');
  if (from === to) return day(to);
  return `${from.slice(0, 7) === to.slice(0, 7) ? day(from).replace(/ .*$/, '') : day(from)} to ${day(to)}`;
}

/** The days really shown, in the words of the choice they are: "Last 7 days", else the days themselves; `Covers` beside the figure says them in full. */
export function periodName(from: string, to: string, today: string): string {
  if (from === '' && (to === '' || to === today)) return 'Every day';
  return reportChoices(today).find((c) => c.from === from && c.to === to)?.label ?? shortRange(from, to, today);
}

/** The title and what is chosen, in one row; a long title or long days take a second line, never a cut word. */
export function ReportHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rh">
      <h1>{title}</h1>
      <div className="rh-controls">{children}</div>
    </div>
  );
}

function Chosen({ words, label, tour, onClick }: { words: string; label: string; tour?: string; onClick: () => void }) {
  return (
    <button type="button" className="btn-ghost rh-days" aria-haspopup="dialog" aria-label={`${label}: ${words}`} data-tour={tour} onClick={onClick}>
      <span>{words}</span>
      {icons.chevron}
    </button>
  );
}

/** The days as one button: it opens the one days chooser, where a usual choice is taken at once and other days with Show these days. */
export function PeriodButton({ from, to, onChange, maxDays, openStart = false, label = 'Days', tour }: {
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
  maxDays?: number;
  /** The report may show every day (an empty first day), as All sales does to start with. */
  openStart?: boolean;
  label?: string;
  tour?: string;
}) {
  const today = businessToday();
  const [open, setOpen] = useState(false);
  const show = (range: { from: string; to: string }) => {
    setOpen(false);
    onChange({ from: range.from, to: range.to });
  };
  return (
    <>
      <Chosen words={periodName(from, to, today)} label={label} tour={tour} onClick={() => setOpen(true)} />
      <DaysSheet
        open={open} onClose={() => setOpen(false)} from={from} to={to} today={today}
        problem={(f, t) => customProblem(f, t, today, maxDays, openStart)}
        choices={reportChoices(today)} atOnce onShow={show}
        extraActions={openStart && <button type="button" onClick={() => show({ from: '', to: today })}>Show every day</button>}
      />
    </>
  );
}

/** The one day of a report that shows one, as a button: Today, Yesterday or another day. */
export function DayButton({ id, day, onChange, tour }: { id: string; day: string; onChange: (day: string) => void; tour?: string }) {
  const today = businessToday();
  const yesterday = daysBefore(today, 1);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(day);
  const words = (d: string) => (d === today ? 'Today' : d === yesterday ? 'Yesterday' : showDate(d));
  const show = (d: string) => {
    setOpen(false);
    onChange(d);
  };
  return (
    <>
      <Chosen words={words(day)} label="Day" tour={tour} onClick={() => { setDraft(day); setOpen(true); }} />
      <Sheet
        open={open} onClose={() => setOpen(false)} title="Choose the day"
        actions={<button type="button" className="btn-primary" disabled={draft === '' || draft > today} onClick={() => show(draft)}>Show this day</button>}
      >
        <div className="days-quick" role="group" aria-label="Quick choices">
          {[today, yesterday].map((d) => <button key={d} type="button" aria-pressed={d === day} onClick={() => show(d)}>{words(d)}</button>)}
        </div>
        <DateField id={id} label="Another day" value={draft} max={today} face onChange={setDraft} />
      </Sheet>
    </>
  );
}

/** Where the report's small icons (Export, Group by) stand on a phone: at the right, after the main figure. */
export function ReportTools() {
  // On a laptop the period picker's days line keeps them.
  if (!useIsPhone()) return null;
  return <div className="rh-tools"><ReportToolsSlot /></div>;
}

/** One line for the parts of a report with nothing in them, in place of a heading and an empty box for each. */
export function NothingIn({ parts }: { parts: (string | false)[] }) {
  const names = parts.filter((p): p is string => p !== false);
  if (names.length === 0) return null;
  return <p className="hint" data-testid="nothing-in">Nothing here for: {names.join(', ')}.</p>;
}
