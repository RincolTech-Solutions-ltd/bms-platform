import { useId, useState, type ChangeEvent, type FocusEvent, type ReactNode } from 'react';
import { businessToday, daysBefore } from '../../api/business-day';
import { icons } from '../../components/icons';
import { useBusinessToday } from './useBusinessToday';

// The one date field (issues #988, #989 and #1507, docs/ui-rules.md rule 22): every day a person types is chosen here, and every From
// and To pair is DateRangeFields, so no screen draws a raw <input type="date"> (the design guard holds it). In a form it is one row,
// "Date" at the left and "Today" at the right, on a phone and on a laptop. The day is always in words (dayWords, showDate), never in
// the browser's own order of day and month, and Today is the shop's day. The date input lies over the whole row unseen, so one tap
// anywhere on it opens the calendar. The look is .date-field in kit.css.
// Issue #1249: a native date input is never focused by code, since iOS opens its calendar over the screen at once and hides the
// label. `face` is the days sheet's own look: the label above a 48px box with the day in words. An `error` shows under the field,
// given by the screen on leave or send, never on each change.
// Desktop Chrome and Edge open the calendar only from its own icon, which is unseen here, so a click with a mouse or trackpad opens
// it by showPicker (openPicker). A touch tap is left to the browser, which opens it already. While a day is half typed the browser
// reports an empty value with badInput set; that is not passed on, so the row keeps its day, and the input is left as it is, so the
// parts already typed stay. Left half typed, it goes back to the day the row says. The words follow the day past midnight.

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

/** A day as a person says it: Today, Yesterday or Tomorrow by the shop's own day, else the date in words. */
export function dayWords(day: string, today: string = businessToday()): string {
  if (day === '') return 'No day chosen';
  if (day === today) return 'Today';
  if (day === daysBefore(today, 1)) return 'Yesterday';
  if (day === daysBefore(today, -1)) return 'Tomorrow';
  return showDate(day);
}

export interface DateFieldProps {
  id?: string;
  label: ReactNode;
  /** yyyy-mm-dd, or empty. */
  value: string;
  onChange: (value: string, e: ChangeEvent<HTMLInputElement>) => void;
  min?: string;
  max?: string;
  /** Marks the field needed for a screen reader; the label carries the visible star. */
  required?: boolean;
  name?: string;
  form?: string;
  /** Draws the label above a box, as From and To stand in the days sheet (issue #1249); a form's date is one row (issue #1507). */
  face?: boolean;
  /** The day cannot be changed now: it reads as a plain line. */
  readOnly?: boolean;
  disabled?: boolean;
  /** One quiet line under the row. */
  hint?: ReactNode;
  /** Marks the day wrong while its words wait, as `Field` does; an `error` marks it too. */
  invalid?: boolean;
  /** Plain words under the field when the day cannot be used, set by the screen on leave or send. */
  error?: string | null;
  onBlur?: (e: FocusEvent<HTMLInputElement>) => void;
}

export function DateField({ id, label, value, onChange, min, max, required = false, name, form, face = false, readOnly = false, disabled = false, hint, invalid = false, error, onBlur }: DateFieldProps) {
  const own = useId();
  const fieldId = id ?? own;
  const fixed = readOnly || disabled;
  const today = useBusinessToday();
  // The day in force while another is half typed. React would write it back over the parts typed so far, so the input is empty to it.
  const [halfTypedOver, setHalfTypedOver] = useState<string | null>(null);
  const halfTyped = halfTypedOver === value;
  const described = [hint ? `${fieldId}-hint` : '', error ? `${fieldId}-error` : ''].filter(Boolean).join(' ');
  const box = (
    <div className="date-face">
      <span className="date-face-text" aria-hidden="true">{face && value !== '' ? showDate(value) : dayWords(value, today)}</span>
      {!face && !fixed && icons.chevron}
      <input
        id={fieldId}
        type="date"
        name={name}
        form={form}
        value={halfTyped ? '' : value}
        min={min || undefined}
        max={max || undefined}
        readOnly={readOnly}
        disabled={disabled}
        aria-required={required || undefined}
        aria-invalid={invalid || error ? true : undefined}
        aria-describedby={described || undefined}
        onChange={(e) => {
          if (e.target.value === '' && e.target.validity.badInput) {
            setHalfTypedOver(value);
            return;
          }
          setHalfTypedOver(null);
          onChange(e.target.value, e);
        }}
        // The last part cleared: the browser says nothing, as the value was empty already, so the row is told here.
        onKeyUp={(e) => {
          const input = e.currentTarget;
          if (!halfTyped || input.value !== '' || input.validity.badInput) return;
          setHalfTypedOver(null);
          if (value !== '') onChange('', { ...e, target: input, currentTarget: input } as unknown as ChangeEvent<HTMLInputElement>);
        }}
        onClick={fixed ? undefined : (e) => openPicker(e.currentTarget)}
        onBlur={(e) => {
          if (e.currentTarget.validity.badInput) e.currentTarget.value = value;
          setHalfTypedOver(null);
          onBlur?.(e);
        }}
      />
    </div>
  );
  return (
    <div className={`date-field${face ? '' : ' date-field-day'}${fixed ? ' date-field-fixed' : ''}`}>
      {face ? (
        <>
          <div className="date-field-head"><label htmlFor={fieldId}>{label}</label></div>
          {box}
        </>
      ) : (
        <div className="date-field-row">
          <label htmlFor={fieldId}>{label}</label>
          {box}
        </div>
      )}
      {hint && <p className="field-hint" id={`${fieldId}-hint`}>{hint}</p>}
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
      <DateField id={`${base}-from`} label={fromLabel} value={from} min={fromMin} max={(linked && to) || fromMax} required={required} onChange={onFrom} face={face} error={fromError} onBlur={onLeave && (() => onLeave())} />
      <DateField id={`${base}-to`} label={toLabel} value={to} min={(linked && from) || toMin} max={toMax} required={required} onChange={onTo} face={face} error={toError} onBlur={onLeave && (() => onLeave())} />
    </div>
  );
}
