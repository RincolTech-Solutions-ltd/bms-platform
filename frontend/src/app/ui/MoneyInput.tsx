import { useState, type ChangeEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { formatMinor } from '../../components/money';
import { Field } from './Field';

// The one amount field (#520, #1021, docs/ui-rules.md rules 8 and 11): Uganda shillings in whole numbers, the numeric
// keypad on a phone, and the thousands separators drawn as the person types (3 -> 30 -> 300 -> 3,000 -> 30,000), with the
// cursor kept after the same digit once the separators move. A pasted "30000", "30,000" or "UGX 30,000" all give 30,000,
// what follows a point (cents) dropped, never run into the whole number; a typed "." is rejected outright instead (a
// keystroke is only ever a digit), since a browser inserts one character at a time into the already-grouped text, where
// stripping a "." after the fact would let what follows it run on as more whole shillings. `MoneyAmountInput` is the bare input, shared by
// every money field in the app: `MoneyInput` wraps it with `Field` and the UGX badge for a labelled field of its own; a
// screen with its own label and layout (the Sell screen's line price, Buy stock's cost and price) drops `MoneyAmountInput`
// straight into its markup instead, so the one grouping and caret logic is never written twice. The look is .money-input in
// src/app/ui/kit.css, and .money-amount-input (base.css) keeps the bare input's figures tabular wherever it is dropped in.

// 15 digits stays a safe integer.
const MAX_DIGITS = 15;

/** The digits typed, grouped in thousands ("1250000" becomes "1,250,000"); empty stays empty. */
export function grouped(digits: string): string {
  return digits === '' ? '' : formatMinor(Number(digits), 'UGX').replace(/^UGX /, '');
}

/**
 * What a person typed or pasted, down to the plain digits it means: "30000", "30,000" and "UGX 30,000" all give "30000".
 * Whatever follows a point (cents) is dropped, never run into the whole number, and a leading zero before another digit
 * goes. Capped at MAX_DIGITS so a run-away paste stays a safe integer.
 */
export function moneyDigits(raw: string): string {
  const whole = raw.split('.')[0] ?? '';
  return whole.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, MAX_DIGITS);
}

/** Where `digitsBefore` digits of `groupedText` end: the index right after the same digit, whatever separators sit before it. */
function caretAfter(groupedText: string, digitsBefore: number): number {
  let at = 0;
  for (let seen = 0; at < groupedText.length && seen < digitsBefore; at++) if (/\d/.test(groupedText[at] ?? '')) seen++;
  return at;
}

/**
 * The caret `MoneyAmountInput` puts back after a change (#1021): `raw` is the input's value right after the browser's own
 * edit, `caret` where it left the cursor in that same `raw`. Finds how many digits of `raw` sit at or before the caret,
 * then where that many digits end in the freshly grouped text, so typing or deleting in the middle keeps the cursor after
 * the same digit instead of jumping to the end.
 */
export function nextCaret(raw: string, caret: number): number {
  const whole = raw.split('.')[0] ?? '';
  const at = Math.min(caret, whole.length);
  const digitsBefore = Math.min(moneyDigits(raw).length, moneyDigits(whole.slice(0, at)).length);
  return caretAfter(grouped(moneyDigits(raw)), digitsBefore);
}

/**
 * The bare grouped amount input (#1021) shared by every money field in the app: `value` is the plain digit string the
 * caller stores (empty for none), and `onChange` hands back the same, whatever was typed or pasted. Groups live, keeps the
 * cursor after the same digit once the separators move, opens the numeric keypad, and drops in anywhere a screen already
 * has its own label (pass the rest of an `<input>`'s props, such as `id`, `aria-invalid` and `readOnly`, straight through).
 */
export function MoneyAmountInput({ value, onChange, className, onKeyDown, ...rest }: {
  value: string;
  onChange: (digits: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const [text, setText] = useState(grouped(moneyDigits(value)));
  const shown = moneyDigits(text) === moneyDigits(value) ? text : grouped(moneyDigits(value));

  // A keystroke is only ever a digit (#1021): a browser inserts a typed key into the already-grouped text one
  // character at a time, so a "." it let through would vanish into moneyDigits on this change and let the digits
  // typed after it run on as more whole shillings (125.00 silently becoming 125,000 then 1,250,000). Rejecting it
  // here, before it ever reaches the value, means a typed "." simply does nothing, the same as a typed letter.
  // Backspace, the arrows, Tab, Enter and a shortcut (Ctrl or Cmd held) are never touched; a paste still normalises
  // through moneyDigits below, which may rightly see a point ("12,500.00" pasted keeps the 12,500 before it).
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key.length === 1 && !/^\d$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault();
    onKeyDown?.(e);
  };

  const change = (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const digits = moneyDigits(input.value);
    const at = nextCaret(input.value, input.selectionStart ?? input.value.length);
    setText(grouped(digits));
    onChange(digits);
    requestAnimationFrame(() => {
      if (document.activeElement === input) input.setSelectionRange(at, at);
    });
  };

  return (
    <input
      {...rest}
      className={className ? `money-amount-input ${className}` : 'money-amount-input'}
      inputMode="numeric"
      autoComplete="off"
      enterKeyHint="done"
      value={shown}
      onKeyDown={keyDown}
      onChange={change}
    />
  );
}

export function MoneyInput({ label, valueMinor, onChange, hint, error, showError, required, id, tour }: {
  label: string;
  valueMinor: number | null;
  onChange: (minor: number | null) => void;
  hint?: ReactNode;
  error?: string | null;
  showError?: boolean;
  required?: boolean;
  id?: string;
  tour?: string;
}) {
  return (
    <Field
      label={
        <>
          {label}
          <span className="visually-hidden"> in UGX</span>
        </>
      }
      required={required}
      hint={hint}
      error={error}
      showError={showError}
      id={id}
      className="money-field"
      control={(props) => (
        <span className="money-input" data-tour={tour}>
          <span className="money-input-currency" aria-hidden="true">
            UGX
          </span>
          <MoneyAmountInput
            {...props}
            value={valueMinor === null ? '' : String(valueMinor)}
            onChange={(digits) => onChange(digits === '' ? null : Number(digits))}
          />
        </span>
      )}
    />
  );
}
