import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';

// The one "pick one" control (#520, docs/ui-rules.md rule 11): a choice of 2 to 5 options drawn as one tray with the chosen
// option raised, replacing the rows of separate pressed buttons (.cluster.filters). It is a Radix ToggleGroup of one choice,
// styled by our own tokens: a named group that is one Tab stop, the arrow keys moving between the options. A press of the
// chosen option asks for nothing unless the screen lets the choice be cleared (`clearable`), when it hands back null. The look
// is .segmented in src/app/ui/kit.css.
//
// Issue #1502 made it the choice of the daily screens: an option may carry a second line (`note`, a price under a unit), be out of
// reach (`disabled`), and the options may share the row in equal parts (`equal`, the four ways to pay). `heading` draws the
// group's name above it.
//
// The arrow keys only move, as many screens open a report or change the address on a choice, and passing over an option must not.
// `arrowsChoose` makes them choose too, as they do in a list of radios; HowPaid sets it, since there a choice only fills the form.

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** The option's full name for a screen reader when the label shown is a short form of it ("Week" for "This week"). */
  ariaLabel?: string;
  /** The second line under the label: the price of this unit. */
  note?: ReactNode;
  /** Cannot be chosen now; the screen says why beside the control. */
  disabled?: boolean;
  /** Takes a row of its own under the others: an answer too long to share one (issue #1507). */
  wide?: boolean;
}

type SegmentedProps<T extends string> = {
  id?: string;
  /** Names the group for a screen reader ("Show", "View"); only one drawn as a heading may be more than words. */
  label: ReactNode;
  options: readonly SegmentedOption<T>[];
  /** The chosen option, or null while none is. */
  value: T | null;
  tour?: string;
  /** Draws `label` above the options too. */
  heading?: boolean;
  /** The options share the width in equal parts, on one row while there is room. An option with a `note` always does. */
  equal?: boolean;
  /** An arrow key chooses the option it lands on, as native radios do. Only where a choice does nothing but fill the form. */
  arrowsChoose?: boolean;
  invalid?: boolean;
  /** Marks the group needed for a screen reader; the label carries the visible star. */
  required?: boolean;
  /** Nothing right is chosen yet: Save takes the person here (`focusFirstMissing`). */
  needed?: boolean;
  describedBy?: string;
  /** The person left the group, not only one option for the next. */
  onBlur?: () => void;
} & (
  | { clearable?: false; onChange: (value: T) => void }
  /** A press of the chosen option clears the choice. */
  | { clearable: true; onChange: (value: T | null) => void }
);

const MOVES = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];

export function Segmented<T extends string>(props: SegmentedProps<T>) {
  const { label, options, value, tour, heading = false } = props;
  const id = useId();
  const latest = useRef(props);
  useEffect(() => { latest.current = props; });
  // Radix moves the focus a moment after the key, past the options that cannot be chosen; the option it lands on is then chosen.
  const chooseLanded = (e: KeyboardEvent<HTMLElement>) => {
    if (!MOVES.includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const box = e.currentTarget;
    const from = document.activeElement;
    setTimeout(() => {
      const landed = document.activeElement;
      if (landed === null || landed === from) return;
      const now = latest.current;
      const option = now.options[[...box.querySelectorAll('[role="radio"]')].indexOf(landed)];
      if (option && option.value !== now.value) now.onChange(option.value);
    });
  };
  const noted = options.some((o) => o.note !== undefined);
  // Radix names "no choice" by the empty string; an option whose value is '' (All items) is told apart by a prefix.
  const key = (v: T) => `o:${v}`;
  const group = (
    <ToggleGroup.Root
      type="single"
      className={`segmented${noted || props.equal ? ' segmented-equal' : ''}${noted ? ' segmented-noted' : ''}`}
      id={props.id}
      {...(heading ? { 'aria-labelledby': id } : { 'aria-label': String(label), 'data-tour': tour })}
      aria-invalid={props.invalid || undefined}
      aria-required={props.required || undefined}
      aria-describedby={props.describedBy}
      data-needed={props.needed || undefined}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) props.onBlur?.(); }}
      onKeyDown={props.arrowsChoose ? chooseLanded : undefined}
      loop
      value={value === null ? '' : key(value)}
      onValueChange={(next) => {
        if (next) props.onChange(next.slice(2) as T);
        else if (props.clearable) props.onChange(null);
      }}
    >
      {options.map((o) => (
        <ToggleGroup.Item key={o.value} type="button" value={key(o.value)} className={o.wide ? 'segmented-wide' : undefined} aria-label={o.ariaLabel} disabled={o.disabled}>
          {noted ? (
            <>
              <span>{o.label}</span>
              {o.note !== undefined && <>{' '}<span className="segmented-note"><Amounts>{o.note}</Amounts></span></>}
            </>
          ) : o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
  if (!heading) return group;
  return (
    <div className="field field-choice" data-tour={tour}>
      <span className="field-label" id={id}>{label}</span>
      {group}
    </div>
  );
}
