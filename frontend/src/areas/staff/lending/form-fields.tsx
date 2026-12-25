import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { ActionBar } from '../../../app/ui/ActionBar';
import type { FieldMessages } from '../../../api/lending-forms';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyChoice, type ChoiceAdd } from '../../../app/ui/EmptyChoice';
import { HelpTip } from '../../../app/ui/HelpTip';
import { useSavePress } from '../../../app/ui/save-press';
import { DateField } from '../../../app/ui/DateField';
import type { HelpTipKey } from '../../../app/help-tips';

// Accessible form pieces shared by the member and collateral forms (issue #280): a label above every
// input, a hint and an error tied to the input with aria-describedby, aria-invalid on a refused input,
// and focus moved to the first refused input on a failed save. Errors show once a person has left the
// input or tried to save; a refusal from the server shows at once, on its input, and goes when that
// input is edited.

export interface FormErrors {
  /** The message for a field, when it should show. */
  error(name: string): string | undefined;
  /** The person left the field. */
  touch(name: string): void;
  /** The person edited the field: a server refusal on it goes. */
  edited(name: string): void;
  /** Save was pressed: shows every error and moves focus to the first one (in `order`). True when there is none. */
  attempt(order: readonly string[]): boolean;
  /** The server refused: shows its field messages and moves focus to the first (in `order`). */
  refuse(fields: FieldMessages, order: readonly string[]): void;
  /** What was sent is being asked again, or was right: what the server said before goes, on every box. */
  accept(): void;
  /** How many entries are marked wrong right now. */
  count(order: readonly string[]): number;
  idOf(name: string): string;
  /** A new, empty form under the same hook: nothing left, nothing tried, nothing refused. */
  reset(): void;
  /** Spread on the <form>: what leaving a box would say waits for a press of Save to end, so the press is never lost. */
  press: ReturnType<typeof useSavePress>['form'];
}

/** `problems` are the client's checks of the whole draft; `prefix` makes the input ids unique on the page. */
export function useFormErrors(problems: FieldMessages, prefix: string): FormErrors {
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [attempted, setAttempted] = useState(false);
  const [server, setServer] = useState<FieldMessages>({});
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const save = useSavePress();
  const idOf = useCallback((name: string) => `${prefix}-${name.replace(/_/g, '-')}`, [prefix]);

  useEffect(() => {
    const box = focus && typeof document !== 'undefined' ? document.getElementById(focus.id) : null;
    // Clear of the bars above and below, as focusFirstMissing does.
    box?.scrollIntoView?.({ block: 'center' });
    box?.focus();
  }, [focus]);

  const first = (all: FieldMessages, order: readonly string[]) => order.find((n) => all[n]) ?? Object.keys(all)[0];
  return {
    idOf,
    error: (name) => server[name] ?? (attempted || touched.has(name) ? problems[name] : undefined),
    press: save.form,
    touch: (name) => save.leave(() => setTouched((t) => (t.has(name) ? t : new Set(t).add(name)))),
    reset: () => {
      setTouched(new Set());
      setAttempted(false);
      setServer({});
    },
    edited: (name) =>
      setServer((s) => {
        if (!(name in s)) return s;
        const { [name]: _gone, ...rest } = s;
        return rest;
      }),
    attempt: (order) => {
      setAttempted(true);
      const name = first(problems, order);
      if (name === undefined) return true;
      setFocus((f) => ({ id: idOf(name), n: (f?.n ?? 0) + 1 }));
      return false;
    },
    refuse: (fields, order) => {
      setServer(fields);
      const name = first(fields, order);
      if (name !== undefined) setFocus((f) => ({ id: idOf(name), n: (f?.n ?? 0) + 1 }));
    },
    accept: () => setServer({}),
    // Only the entries marked on the screen: an empty new form, not yet tried, says nothing is wrong (walkthrough slice 3, #1197).
    count: (order) => order.filter((n) => server[n] || ((attempted || touched.has(n)) && problems[n])).length,
  };
}

interface CommonProps {
  name: string;
  label: string;
  form: FormErrors;
  hint?: ReactNode;
  required?: boolean;
  disabled?: boolean;
}

function describedBy(form: FormErrors, name: string, hint: ReactNode, error: string | undefined): string | undefined {
  const id = form.idOf(name);
  const ids = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return ids || undefined;
}

function Messages({ id, hint, error }: { id: string; hint?: ReactNode; error?: string }) {
  return (
    <>
      {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
      {error && <p id={`${id}-error`} className="field-error" role="alert">{error}</p>}
    </>
  );
}

export function TextField({ name, label, form, hint, required, disabled, value, onChange, type = 'text', inputMode, autoComplete = 'off', maxLength, max, rows }: CommonProps & {
  value: string;
  onChange: (value: string) => void;
  /** `day` draws the one date row (DateField, issue #1507). */
  type?: 'text' | 'tel' | 'day' | 'textarea';
  inputMode?: 'text' | 'tel' | 'numeric' | 'decimal';
  autoComplete?: string;
  maxLength?: number;
  max?: string;
  rows?: number;
}) {
  const id = form.idOf(name);
  const error = form.error(name);
  const shared = {
    id,
    value,
    disabled,
    'aria-required': required || undefined,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy(form, name, hint, error),
    onBlur: () => form.touch(name),
  };
  const change = (v: string) => {
    form.edited(name);
    onChange(v);
  };
  if (type === 'day') {
    return (
      <div className="mf-field">
        <DateField id={id} label={<>{label}{required ? <span className="field-star" aria-hidden="true"> *</span> : null}</>} required={required} disabled={disabled} value={value} max={max}
          hint={hint} error={error} onBlur={shared.onBlur} onChange={change} />
      </div>
    );
  }
  return (
    <div className="mf-field">
      <label htmlFor={id}>{label}{required ? <span className="field-star" aria-hidden="true"> *</span> : null}</label>
      {type === 'textarea' ? (
        <textarea {...shared} rows={rows ?? 3} maxLength={maxLength} onChange={(e) => change(e.target.value)} />
      ) : (
        <input {...shared} type={type === 'tel' ? 'tel' : type} inputMode={inputMode} autoComplete={autoComplete} maxLength={maxLength} max={max} onChange={(e) => change(e.target.value)} />
      )}
      <Messages id={id} hint={hint} error={error} />
    </div>
  );
}

export function SelectField({ name, label, form, hint, required, disabled, value, onChange, options, blankLabel, empty }: CommonProps & {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  /** An empty first choice ("Choose a branch"). */
  blankLabel?: string;
  /** What the field says when a list read from the server is empty (issue #619): the line, who to ask, and the way to add one. */
  empty?: { text: string; ask: string; add?: ChoiceAdd<unknown> | null; load?: { isError: boolean; refetch: () => unknown } };
}) {
  const id = form.idOf(name);
  const error = form.error(name);
  if (empty && (options.length === 0 || empty.load?.isError)) return <EmptyChoice id={id} label={label} required={required} load={empty.load} text={empty.text} ask={empty.ask} add={empty.add} />;
  return (
    <div className="mf-field">
      <label htmlFor={id}>{label}{required ? <span className="field-star" aria-hidden="true"> *</span> : null}</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(form, name, hint, error)}
        onBlur={() => form.touch(name)}
        onChange={(e) => { form.edited(name); onChange(e.target.value); }}
      >
        {blankLabel !== undefined && <option value="">{blankLabel}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <Messages id={id} hint={hint} error={error} />
    </div>
  );
}

/** A group of related inputs under a heading (a fieldset and legend, so a screen reader announces the group). */
export function Group({ title, children, tourId, tip }: { title: string; children: ReactNode; tourId?: string; tip?: HelpTipKey }) {
  // With a help tip the group is named by its title alone, not with the tip's button (issue #707).
  const titleId = useId();
  return (
    <fieldset className="mf-group" data-tour={tourId} aria-labelledby={tip ? titleId : undefined}>
      <legend><span id={titleId}>{title}</span>{tip && <> <HelpTip tip={tip} /></>}</legend>
      {children}
    </fieldset>
  );
}

/**
 * The save bar: sticks to the bottom of the screen on a phone so the main action is always under the thumb, says in words
 * what is stopping it, and keeps Cancel next to it. Without `cancel`, on a phone's form whose way out is the arrow in the bar above
 * (issue #1407), it is the one bar of every form: one button the full width.
 */
export function SaveBar({ label, busy, blocked, unblock, cancel, tourId }: { label: string; busy: boolean; blocked?: string; /** A button that may end what blocks it, beside the words that say what it is. */ unblock?: ReactNode; cancel?: ReactNode; tourId?: string }) {
  const note = blocked && <div className="mf-savebar-note"><span role="status">{blocked}</span>{unblock}</div>;
  const save = (
    <BusyButton busy={busy} type="submit" className="rt-primary" disabled={!!blocked} aria-disabled={busy || !!blocked}>
      {label}
    </BusyButton>
  );
  if (!cancel) return <ActionBar className="mf-actionbar" tour={tourId}>{note}{save}</ActionBar>;
  return (
    <div className="mf-savebar" data-tour={tourId}>
      {note}
      <div className="mf-savebar-row">
        {cancel}
        {save}
      </div>
    </div>
  );
}
