import type { ReactNode } from 'react';
import { Segmented } from './Segmented';

// The one payment choice (issue #1507, ADR-231, docs/ui-rules.md rule 11): "How is it paid?" with the ways in one row, one tap each,
// as Sell asks it, wherever money comes in or goes out. A screen gives its own ways (a purchase has On credit, lending its two mobile
// money companies) and, where the question is another one (money paid back), its own words; never a select or a list of radios. A long
// way shows by its short name and keeps the full one for a screen reader, which must hold the short one, so a person who says what
// they read is understood. The arrow keys choose, as they do in a list of radios.

export const HOW_PAID = 'How is it paid?';

export type MoneyWay = 'cash' | 'mobile_money' | 'bank';

/** The three ways a shop takes or gives money at once. */
export const MONEY_WAYS: readonly { value: MoneyWay; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'bank', label: 'Bank' },
];

export interface PaidWay<T extends string> {
  value: T;
  /** The full name. */
  label: string;
  /** What the row shows when the full name is long ("Credit" for "Credit (pay later)"). */
  short?: string;
  disabled?: boolean;
  /** Takes a row of its own under the others. */
  wide?: boolean;
}

export function HowPaid<T extends string>({ id, label = HOW_PAID, ways, value, onChange, tour, required, invalid, needed, describedBy, onBlur }: {
  id?: string;
  label?: ReactNode;
  ways: readonly PaidWay<T>[];
  /** The way chosen, or '' while none is. */
  value: T | '';
  onChange: (value: T) => void;
  tour?: string;
  /** Draws the red star of a needed field, and says it to a screen reader. */
  required?: boolean;
  invalid?: boolean;
  /** Nothing right is chosen yet: Save takes the person here (`focusFirstMissing`). */
  needed?: boolean;
  describedBy?: string;
  onBlur?: () => void;
}) {
  return (
    <Segmented<T>
      id={id}
      label={required ? <>{label}<span className="field-star" aria-hidden="true"> *</span></> : label}
      heading
      equal
      arrowsChoose
      required={required}
      tour={tour}
      value={value === '' ? null : value}
      onChange={onChange}
      options={ways.map((w) => ({ value: w.value, label: w.short ?? w.label, ariaLabel: w.label, disabled: w.disabled, wide: w.wide }))}
      invalid={invalid}
      needed={needed}
      describedBy={describedBy}
      onBlur={onBlur}
    />
  );
}
