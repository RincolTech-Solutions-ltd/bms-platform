import { useId, type ReactNode } from 'react';

// The one date field (issue #988, docs/ui-rules.md rule 22): every day a person types is chosen here, and every From and To pair
// is DateRangeFields, so no screen draws a raw <input type="date"> (the design guard holds it). The look is .date-field in
// kit.css: a block the full width of its column, 48px tall, with the native look dropped in every browser, because iOS draws
// a date input at its own width and an empty one collapses and slides under its neighbour. An empty field says so beside its
// label, since iOS shows nothing inside an empty plain date input.

export function DateField({ id, label, value, onChange, min, max, required = false, name, form }: {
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
}) {
  const own = useId();
  const fieldId = id ?? own;
  return (
    <div className="date-field">
      <div className="date-field-head">
        <label htmlFor={fieldId}>{label}</label>
        {value === '' && <span className="date-field-empty" aria-hidden="true">No day chosen</span>}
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

/** A From and a To, From above To, each the full width, 8px apart, at every width: the days of a range typed on a screen. */
export function DateRangeFields({ id, from, to, onFrom, onTo, min, max, fromLabel = 'From', toLabel = 'To', required = false, tour }: {
  id?: string;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  /** The first day either may be, and the last, usually today. */
  min?: string;
  max?: string;
  fromLabel?: ReactNode;
  toLabel?: ReactNode;
  required?: boolean;
  tour?: string;
}) {
  const own = useId();
  const base = id ?? own;
  return (
    <div className="date-range-fields" data-tour={tour}>
      <DateField id={`${base}-from`} label={fromLabel} value={from} min={min} max={to || max} required={required} onChange={onFrom} />
      <DateField id={`${base}-to`} label={toLabel} value={to} min={from || min} max={max} required={required} onChange={onTo} />
    </div>
  );
}
