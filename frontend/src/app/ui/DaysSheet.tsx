import { useState, type ReactNode } from 'react';
import { daysBefore } from '../../api/retail';
import { DateRangeFields } from './DateField';
import { Sheet } from './Sheet';

// The one days chooser (issue #988): the kit Sheet "Choose the days" with From above To and Show these days. The PeriodPicker of
// lists and reports and the RangePicker of the shop Home both open it, so a fix to it reaches every screen. The days are a draft
// until Show these days; `problem` says in plain words why they cannot be used (customProblem in PeriodPicker.tsx), and the
// sheet stays open with it.
// Issue #1249 (seen on an iPhone on Business evaluation): opening the sheet focused From, so iOS opened its calendar over the
// sheet at once and hid the labels, and the person could not tell which day they were choosing. Now the quick choices come
// first (Today, Yesterday, Last 7 days, This month, Last month, This year; one tap fills both days), so the sheet's first focus
// is Today, never a date field (Sheet also skips a date field when it picks the first focus). From and To show their day in
// words under their labels and open the calendar only when tapped. A day that cannot be used is said under its field when the
// field is left or Show these days is pressed, never on each change. Only the first quick choice that matches the days shows as
// pressed, so on the 1st of a month Today is pressed and This month is not (issue #1249 review).

export type QuickChoice = { label: string; from: string; to: string };

/** The quick choices of the days sheet, both ends counted, none after `today`. */
export function quickChoices(today: string): QuickChoice[] {
  const yesterday = daysBefore(today, 1);
  const lastOfLastMonth = daysBefore(`${today.slice(0, 8)}01`, 1);
  return [
    { label: 'Today', from: today, to: today },
    { label: 'Yesterday', from: yesterday, to: yesterday },
    { label: 'Last 7 days', from: daysBefore(today, 6), to: today },
    { label: 'This month', from: `${today.slice(0, 8)}01`, to: today },
    { label: 'Last month', from: `${lastOfLastMonth.slice(0, 8)}01`, to: lastOfLastMonth },
    { label: 'This year', from: `${today.slice(0, 4)}-01-01`, to: today },
  ];
}

type Errors = { from: string | null; to: string | null };
const NONE: Errors = { from: null, to: null };

export function DaysSheet({ open, onClose, from, to, today, problem, onShow, extraActions, choices, atOnce = false }: {
  open: boolean;
  onClose: () => void;
  /** The days in force, put in the fields each time the sheet opens; an empty day starts as today. */
  from: string;
  to: string;
  /** No day after it may be chosen. */
  today: string;
  problem: (from: string, to: string) => string | null;
  onShow: (range: { from: string; to: string }) => void;
  /** Buttons before Show these days, which stays last (rule 12). */
  extraActions?: ReactNode;
  /** The quick choices, quickChoices unless given. */
  choices?: QuickChoice[];
  /** A quick choice is taken at once, with no Show these days after it (the one button of a report's head, issue #1410). */
  atOnce?: boolean;
}) {
  const start = () => ({ from: from || today, to: to || today });
  const [draft, setDraft] = useState(start);
  const [errors, setErrors] = useState<Errors>(NONE);
  // The days in force are put in the fields as the sheet opens, in the same render, so a draft or a reason from the last time
  // never shows for a frame (issue #988 review); a draft is never reset under the person while it is open.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(start());
      setErrors(NONE);
    }
  }
  // Why the days cannot be used, under the field it is about: From after To under From, an empty From under From, the rest
  // (a day after today, too many days, an empty To) under To.
  const check = (d: { from: string; to: string }): Errors => {
    if (d.from && d.to && d.from > d.to) return { from: 'From must not be after To.', to: null };
    const p = problem(d.from, d.to);
    if (!p) return NONE;
    return d.from === '' ? { from: p, to: null } : { from: null, to: p };
  };
  // A change never says a new problem; it only clears the words once the days are right.
  const change = (next: { from: string; to: string }) => {
    setDraft(next);
    if ((errors.from || errors.to) && !check(next).from && !check(next).to) setErrors(NONE);
  };
  const show = () => {
    const found = check(draft);
    setErrors(found);
    if (!found.from && !found.to) onShow(draft);
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Choose the days"
      actions={
        <>
          {extraActions}
          <button type="button" className="btn-primary" onClick={show}>
            Show these days
          </button>
        </>
      }
    >
      <div className="days-quick" role="group" aria-label="Quick choices">
        {(choices ?? quickChoices(today)).map((c, i, all) => (
          <button
            key={c.label}
            type="button"
            aria-pressed={i === all.findIndex((q) => q.from === draft.from && q.to === draft.to)}
            onClick={() => {
              if (atOnce) {
                onShow({ from: c.from, to: c.to });
                return;
              }
              setDraft({ from: c.from, to: c.to });
              setErrors(NONE);
            }}
          >
            {c.label}
          </button>
        ))}
      </div>
      <DateRangeFields
        from={draft.from}
        to={draft.to}
        fromMax={today}
        toMax={today}
        linked
        face
        fromError={errors.from}
        toError={errors.to}
        onLeave={() => setErrors(check(draft))}
        onFrom={(v) => change({ ...draft, from: v })}
        onTo={(v) => change({ ...draft, to: v })}
      />
    </Sheet>
  );
}
