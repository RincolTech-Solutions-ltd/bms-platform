import { useId, useState } from 'react';
import { icons } from '../../components/icons';
import { PickRows } from './PickMenu';
import { Segmented } from './Segmented';
import { Sheet } from './Sheet';

// One choice from a list the shop makes itself (issue #1502): while there are few they are all in sight as a Segmented, one tap each;
// with more, one button says what is chosen and opens them in a sheet. The look of the button is .pick-one in src/app/ui/daily.css.

export interface PickOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function PickOne<T extends string>({ label, options, value, onChange, inSight = 3, tour, testId }: {
  /** Drawn above the choice. */
  label: string;
  options: readonly PickOption<T>[];
  /** Null when what was chosen is no longer among the options. */
  value: T | null;
  onChange: (value: T) => void;
  /** The most options drawn side by side. */
  inSight?: number;
  tour?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (options.length <= inSight) {
    return <div data-testid={testId}><Segmented<T> label={label} heading equal options={options} value={value} onChange={onChange} tour={tour} /></div>;
  }
  const now = options.find((o) => o.value === value)?.label ?? 'Choose';
  return (
    <div className="field" data-tour={tour} data-testid={testId}>
      <span className="field-label" id={id}>{label}</span>
      <button type="button" className="pick-one" aria-haspopup="dialog" aria-label={`${label}: ${now}`} onClick={() => setOpen(true)}>
        <span>{now}</span>
        {icons.chevron}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        <PickRows picks={options} value={value ?? undefined} onPick={(next) => { setOpen(false); onChange(next); }} />
      </Sheet>
    </div>
  );
}
