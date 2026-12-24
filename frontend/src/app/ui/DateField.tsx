import { useId, type ReactNode } from 'react';
import { icons } from '../../components/icons';

// The one date field (issue #988, docs/ui-rules.md rule 22): every day a person types is chosen here, and every From and To pair
// is DateRangeFields, so no screen draws a raw <input type="date"> (the design guard holds it). The look is .date-field in
// kit.css: a block the full width of its column, 48px tall, with the native look dropped in every browser, because iOS draws
// a date input at its own width and an empty one collapses and slides under its neighbour. An empty field says so beside its
// label, since iOS shows nothing inside an empty plain date input.
// Issue #1249 (rule 22): a native date input is never focused by code, since iOS opens its calendar over the screen at once and
// hides the label (the person cannot tell From from To). `face` draws the day in words ("1 Dec 2026", showDate) on a 48px box
// under the label, with the date input laid over it unseen, so the calendar opens only when the person taps the field. An
// `error` shows under the field, given by the screen on leave or send, never on each change.
// Issue #1249 review: desktop Chrome and Edge open the calendar only from its own icon, which is unseen on the face, so a click
// with a mouse or trackpad opens it by showPicker (openPicker). A touch tap is left to the browser, which opens it already. While
// a day is half typed the browser reports an empty value with badInput set; that is not passed on, so the box keeps its day.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The one date formatter: "6 Oct 2026" from "2026-10-06", with no hyphen for a narrow row to break at and no timezone shift. */
export function showDate(iso: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}` : (iso ?? '');
}

/** Opens the calendar of a date input clicked with a mouse or trackpad; a browser without showPicker, or one that refuses it, is left as is. */
export function openPicker(input: HTMLInputElement) {
  if (typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: fine)').matches) return;
  try {
    input.showPicker?.();
  } catch {
    // Refused (no user activation, or not allowed in this frame): the field still takes typing.
  }
}

export function DateField({ id, label, value, onChange, min, max, required = false, name, form, face: boxed = false, row, error, onBlur }: {
  id?: string;
  label: ReactNode;
  /** yyyy-mm-dd, or empty. */
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  /** Marks the field needed for a screen reader; the label carries the visible star. */
  required?: boolean;
  name?: string;
  form?: string;
  /** The day in words on the box, the native input laid over it unseen (issue #1249). */
  face?: boolean;
  /** A phone form's day folded to one row (issue #1407): the label, then these words ("Today"), the native input over the whole row. */
  row?: string;
  /** Plain words under the field when the day cannot be used, set by the screen on leave or send. */
  error?: string | null;
  onBlur?: () => void;
}) {
  const own = useId();
  const fieldId = id ?? own;
  const face = boxed || row !== undefined;
  const input = (
    <input
      id={fieldId}
      type="date"
      name={name}
      form={form}
      value={value}
      min={min || undefined}
      max={max || undefined}
      aria-required={required || undefined}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${fieldId}-error` : undefined}
      onChange={(e) => {
        if (face && e.target.value === '' && e.target.validity.badInput) return;
        onChange(e.target.value);
      }}
      onClick={face ? (e) => openPicker(e.currentTarget) : undefined}
      onBlur={onBlur}
    />
  );
  return (
    <div className={`date-field${face ? ' date-field-face' : ''}${row !== undefined ? ' date-field-row' : ''}`}>
      <div className="date-field-head">
        <label htmlFor={fieldId}>{label}</label>
        {value === '' && !face && <span className="date-field-empty" aria-hidden="true">No day chosen</span>}
      </div>
      {face ? (
        <div className="date-face">
          <span className="date-face-text" aria-hidden="true">{row ?? (value === '' ? 'No day chosen' : showDate(value))}</span>
          {row !== undefined && icons.chevron}
          {input}
        </div>
      ) : (
        input
      )}
      {error && (
        <span className="field-error date-field-error" id={`${fieldId}-error`} role="alert">
          {icons.error}
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * A From and a To, From above To, each the full width, 8px apart, at every width: the days of a range typed on a screen. Each
 * field keeps the limits its screen gives it (`fromMin`, `fromMax`, `toMin`, `toMax`) and nothing more; `linked` also keeps
 * From at or before To and To at or after From, as the days sheet and insights have always done (issue #988 review).
 */
export function DateRangeFields({ id, from, to, onFrom, onTo, fromMin, fromMax, toMin, toMax, linked = false, fromLabel = 'From', toLabel = 'To', required = false, tour, face = false, fromError, toError, onLeave }: {
  id?: string;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  fromMin?: string;
  fromMax?: string;
  toMin?: string;
  toMax?: string;
  /** From may not pass To, nor To come before From. */
  linked?: boolean;
  fromLabel?: ReactNode;
  toLabel?: ReactNode;
  required?: boolean;
  tour?: string;
  /** Each day in words on its box, the calendar opening only on a tap (issue #1249). */
  face?: boolean;
  fromError?: string | null;
  toError?: string | null;
  /** Either field was left: the screen checks the days then, never on each change. */
  onLeave?: () => void;
}) {
  const own = useId();
  const base = id ?? own;
  return (
    <div className="date-range-fields" data-tour={tour}>
      <DateField id={`${base}-from`} label={fromLabel} value={from} min={fromMin} max={(linked && to) || fromMax} required={required} onChange={onFrom} face={face} error={fromError} onBlur={onLeave} />
      <DateField id={`${base}-to`} label={toLabel} value={to} min={(linked && from) || toMin} max={toMax} required={required} onChange={onTo} face={face} error={toError} onBlur={onLeave} />
    </div>
  );
}
