import { useState, type ReactNode } from 'react';
import { DateRangeFields } from './DateField';
import { Sheet } from './Sheet';

// The one days chooser (issue #988): the kit Sheet "Choose the days" with From above To and Show these days. The PeriodPicker of
// lists and reports and the RangePicker of the shop Home both open it, so a fix to it reaches every screen. The days are a draft
// until Show these days; `problem` says in plain words why they cannot be used (customProblem in PeriodPicker.tsx), and the
// sheet stays open with it.

export function DaysSheet({ open, onClose, from, to, today, problem, onShow, extraActions }: {
  open: boolean;
  onClose: () => void;
  /** The days in force, put in the fields each time the sheet opens. */
  from: string;
  to: string;
  /** No day after it may be chosen. */
  today: string;
  problem: (from: string, to: string) => string | null;
  onShow: (range: { from: string; to: string }) => void;
  /** Buttons before Show these days, which stays last (rule 12). */
  extraActions?: ReactNode;
}) {
  const [draft, setDraft] = useState({ from, to });
  const [said, setSaid] = useState<string | null>(null);
  // The days in force are put in the fields as the sheet opens, in the same render, so a draft or a reason from the last time
  // never shows for a frame (issue #988 review); a draft is never reset under the person while it is open.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft({ from, to });
      setSaid(null);
    }
  }
  const show = () => {
    const p = problem(draft.from, draft.to);
    setSaid(p);
    if (!p) onShow(draft);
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
      <DateRangeFields
        from={draft.from}
        to={draft.to}
        fromMax={today}
        toMax={today}
        linked
        onFrom={(v) => setDraft((d) => ({ ...d, from: v }))}
        onTo={(v) => setDraft((d) => ({ ...d, to: v }))}
      />
      {said && <p role="alert" className="rt-flag">{said}</p>}
    </Sheet>
  );
}
