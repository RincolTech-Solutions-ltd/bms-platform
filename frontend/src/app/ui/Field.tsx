import { useEffect, useId, useRef, useState, type FocusEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { DateField } from './DateField';
import { icons } from '../../components/icons';

// The one form field (#520, docs/ui-rules.md rule 10): the label above, a hint under it, and the error in place of the hint.
// The error shows only once the person has left the field (or the form was sent, `showError`), never while they type, and
// stays until it is fixed. What it says is what was wrong when the field was last left or the form last sent: typing again in
// a field already flagged never swaps the words on each key ("A shop name has at least 3 letters." flashed under "M", "Ma"
// while "Mango Tree Shop" was typed after a refused Save, issue #1153); the line goes as soon as the value is right, and a
// value that goes wrong again while being typed is said at the next leave or send. The field is described by the hint and the error and marked invalid while the error shows. Pass
// the input's own props (inputMode, autoComplete, value, onChange) as to an <input>, or draw another control with `control`,
// which is handed the id and the aria props to put on it. The error line carries the error icon.
//
// Required fields (owner rule, 24 Oct 2026): a `required` field shows a red asterisk after its label (hidden from a screen
// reader, which hears aria-required instead), and a form with any of them starts with <FieldsNeededNote />. A form where most
// fields are needed marks the few others `optional` instead ("(optional)"), never both on one form. The send button stays
// enabled: on a press the form calls focusFirstMissing, which scrolls to the first missing or wrong field and focuses it, and
// passes showError. The browser's own required bubble is not used. The look is .field in src/app/ui/kit.css.

/** The line a form with any required field starts with. */
export function FieldsNeededNote() {
  return (
    <p className="fields-needed">
      Fields marked <span className="field-star">*</span> are needed.
    </p>
  );
}

/** Scrolls to the first required field left empty, or the first marked wrong, inside `root`, and focuses it; false when none. */
export function focusFirstMissing(root: ParentNode): boolean {
  // An empty list a field needs (EmptyChoice, issue #619) marks its way to add one `data-needed`: it is always missing.
  const fields = [...root.querySelectorAll<HTMLInputElement>('[aria-required="true"], [aria-invalid="true"], [data-needed]')];
  const first = fields.find((f) => f.hasAttribute('data-needed') || f.getAttribute('aria-invalid') === 'true' || ('value' in f && String(f.value).trim() === ''));
  if (!first) return false;
  first.scrollIntoView?.({ block: 'center' });
  first.focus();
  return true;
}

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid': boolean;
  'aria-required'?: boolean;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

export type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & {
  label: ReactNode;
  hint?: ReactNode;
  /** What is wrong with the value now, or nothing; shown once the field has been left. */
  error?: string | null;
  /** Shows the error at once, as after a press of Save. */
  showError?: boolean;
  id?: string;
  control?: (props: FieldControlProps) => ReactNode;
  /** A date: the one date row (DateField, issue #1507), with this field's own rules for when its error is said. */
  day?: boolean;
  /** Marks the field "(optional)", on a form where most fields are needed. */
  optional?: boolean;
  /** A HelpTip after the label (issue #709), outside the label so it never joins the field's name. */
  tip?: ReactNode;
};

export function Field({ label, hint, error, showError = false, id, control, onBlur, className, required = false, optional = false, tip, day = false, ...input }: FieldProps) {
  const own = useId();
  const fieldId = id ?? own;
  const [left, setLeft] = useState(false);
  // The words last said: the error when the field was left or the form sent; cleared once the value is right.
  const [said, setSaid] = useState<string | null>(showError ? (error ?? null) : null);
  const errorNow = useRef(error ?? null);
  errorNow.current = error ?? null;
  const flagged = useRef(left || showError);
  flagged.current = left || showError;
  const box = useRef<HTMLDivElement>(null);
  // The person is typing in the field: set by each change inside it, cleared when it is left or the form sent.
  const typing = useRef(false);
  // Worked out during the render, never in an effect, so the render that turns showError on (a Save) already marks the field
  // invalid, describes it by its error and draws it (review of #1208): a right value clears the line at once; a new error that
  // does not come from typing here (a server's refusal, another field's change) is said at once on a field already flagged; and
  // showError turning on says the error as it is then.
  const now = error ?? null;
  const [seen, setSeen] = useState({ error: now, showError });
  if (seen.error !== now || seen.showError !== showError) {
    setSeen({ error: now, showError });
    if (now === null) setSaid(null);
    else if (showError && !seen.showError) setSaid(now);
    else if ((left || showError) && !typing.current) setSaid(now);
  }
  // Each send of the form says the field's error as it is now, for a field already flagged (a second Save after a fix that is
  // still not right).
  useEffect(() => {
    const form = box.current?.closest('form');
    if (!form) return;
    const sent = () => {
      typing.current = false;
      if (flagged.current) setSaid(errorNow.current);
    };
    form.addEventListener('submit', sent, true);
    return () => form.removeEventListener('submit', sent, true);
  }, []);
  // Only a change in the field's own control counts as typing in it, never one in a list or search the control draws.
  const typed = (e: { target: EventTarget }) => {
    if (e.target instanceof HTMLElement && e.target.id === fieldId) typing.current = true;
  };
  const shown = error && (left || showError) ? said : null;
  const describedBy = shown ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined;
  const props: FieldControlProps = {
    id: fieldId,
    'aria-describedby': describedBy,
    // Follows the error itself on a field already flagged, not only the words shown (review of #1208): a value that goes wrong
    // again while being typed is marked at once, so a press of Save finds it (focusFirstMissing reads aria-invalid during the
    // click, before the render the press causes), while its words still wait for the leave or the send.
    'aria-invalid': Boolean(error) && (left || showError),
    'aria-required': required || undefined,
    onBlur: (e) => {
      setLeft(true);
      typing.current = false;
      setSaid(errorNow.current);
      onBlur?.(e as FocusEvent<HTMLInputElement>);
    },
  };
  const labelled = (
    <label htmlFor={fieldId}>
      {label}
      {required && (
        <span className="field-star" aria-hidden="true">
          {' '}*
        </span>
      )}
      {optional && <span className="field-optional"> (optional)</span>}
    </label>
  );
  if (day) {
    return (
      <div ref={box} className={className ? `field ${className}` : 'field'} onChange={typed} onInput={typed}>
        <DateField
          id={fieldId} label={<>{label}{required && <span className="field-star" aria-hidden="true"> *</span>}{optional && <span className="field-optional"> (optional)</span>}</>}
          value={String(input.value ?? '')} min={input.min as string | undefined} max={input.max as string | undefined} required={required} disabled={input.disabled} readOnly={input.readOnly}
          hint={shown ? undefined : hint} invalid={props['aria-invalid'] === true} error={shown} onBlur={props.onBlur} onChange={(_, e) => input.onChange?.(e)}
        />
      </div>
    );
  }
  return (
    <div ref={box} className={className ? `field ${className}` : 'field'} onChange={typed} onInput={typed}>
      {tip ? <div className="help-tip-heading">{labelled}{tip}</div> : labelled}
      {control ? control(props) : <input {...input} {...props} />}
      {shown ? (
        <span className="field-error" id={`${fieldId}-error`}>
          {icons.error}
          {shown}
        </span>
      ) : (
        hint && (
          <span className="field-hint" id={`${fieldId}-hint`}>
            {hint}
          </span>
        )
      )}
    </div>
  );
}
