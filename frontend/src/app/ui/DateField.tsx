import { useId, type ReactNode } from 'react';

// The one date field (issue #988, docs/ui-rules.md rule 22): every day a person types is chosen here, and every From and To pair
// is DateRangeFields, so no screen draws a raw <input type="date"> (the design guard holds it). The look is .date-field in
// kit.css: a block the full width of its column, 48px tall, with the native look dropped in every browser, because iOS draws
// a date input at its own width and an empty one collapses and slides under its neighbour. An empty field says so beside its
// label, since iOS shows nothing inside an empty plain date input.

export function DateField({ id, label, value, onChange, min, max, required = false, name, form, emptyNote = 'No day chosen' }: {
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
  /** What an empty field says beside its label: what empty means where it is allowed ("No end"), or null for nothing. */
  emptyNote?: string | null;
}) {
  const own = useId();
  const fieldId = id ?? own;
  return (
    <div className="date-field">
      <div className="date-field-head">
        <label htmlFor={fieldId}>{label}</label>
        {value === '' && emptyNote && <span className="date-field-empty" aria-hidden="true">{emptyNote}</span>}
      </div>
      <input
        id={fieldId}
        type="date"
        name={name}
        form={form}
        value={value}
        min={min || undefined}
        max={max || undefined}
        aria-required={required || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * A From and a To, From above To, each the full width, 8px apart, at every width: the days of a range typed on a screen. Each
 * field keeps the limits its screen gives it (`fromMin`, `fromMax`, `toMin`, `toMax`) and nothing more; `linked` also keeps
 * From at or before To and To at or after From, as the days sheet and insights have always done (issue #988 review).
 */
export function DateRangeFields({ id, from, to, onFrom, onTo, fromMin, fromMax, toMin, toMax, linked = false, fromLabel = 'From', toLabel = 'To', required = false, tour, fromEmptyNote, toEmptyNote }: {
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
  fromEmptyNote?: string | null;
  toEmptyNote?: string | null;
}) {
  const own = useId();
  const base = id ?? own;
  // Linked, From's last day is the earlier of its own and To, and To's first day the later of its own and From (yyyy-mm-dd
  // compares as text), so a screen's own limit is never dropped.
  const earlier = (a?: string, b?: string) => (a && b ? (a < b ? a : b) : a || b || undefined);
  const later = (a?: string, b?: string) => (a && b ? (a > b ? a : b) : a || b || undefined);
  return (
    <div className="date-range-fields" data-tour={tour}>
      <DateField id={`${base}-from`} label={fromLabel} value={from} min={fromMin} max={linked ? earlier(fromMax, to) : fromMax} required={required} emptyNote={fromEmptyNote} onChange={onFrom} />
      <DateField id={`${base}-to`} label={toLabel} value={to} min={linked ? later(toMin, from) : toMin} max={toMax} required={required} emptyNote={toEmptyNote} onChange={onTo} />
    </div>
  );
}
